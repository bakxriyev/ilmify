import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService } from '../../common/sql-service';
import { BotManagerService } from './bot-manager.service';
import { BotRuntimeService } from './bot-runtime.service';

const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fullName = (a: any, b: any) => [a, b].filter(Boolean).join(' ').trim();

/** The admin panel's side of the center's Telegram bot: connecting it, the chats, and group links. */
@Injectable()
export class TelegramAdminService extends SqlService {
  constructor(
    @InjectConnection() db: Sequelize,
    private readonly bots: BotManagerService,
    private readonly runtime: BotRuntimeService,
  ) {
    super(db);
  }

  private async bot(centerId: number) {
    return this.one(`SELECT * FROM telegram_bots WHERE center_id = :c ORDER BY id LIMIT 1`, { c: centerId });
  }

  /** What the panel shows: never the token itself, only its tail. */
  async status(centerId: number) {
    const b = await this.bot(centerId);
    const token = String(b?.bot_token || '');
    let webhook: any = null;
    let tokenOk: boolean | null = null;
    if (token) {
      try {
        const info = await BotManagerService.call(token, 'getWebhookInfo');
        tokenOk = true;
        webhook = {
          url: info.url ? info.url.replace(/\/hook\/\d+$/, '/hook/…') : '',
          set: !!info.url,
          pending: Number(info.pending_update_count) || 0,
          last_error: info.last_error_message || null,
          last_error_at: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
        };
      } catch (e: any) {
        tokenOk = /unauthorized|not found/i.test(String(e?.message)) ? false : null;
      }
    }
    const counts = await this.one(
      `SELECT
         (SELECT COUNT(DISTINCT chat_id) FROM telegram_chats WHERE center_id = :c AND student_id IS NOT NULL) AS students,
         (SELECT COUNT(DISTINCT chat_id) FROM telegram_chats WHERE center_id = :c AND parent_id IS NOT NULL) AS parents,
         (SELECT COUNT(DISTINCT chat_id) FROM telegram_chats WHERE center_id = :c AND COALESCE(chat_type, 'private') = 'private') AS chats,
         (SELECT COUNT(*) FROM telegram_class_links WHERE center_id = :c AND kind = 'class' AND group_id IS NOT NULL) AS classes,
         (SELECT COUNT(DISTINCT chat_id) FROM telegram_family_links WHERE center_id = :c) AS families,
         (SELECT COALESCE(SUM(unread), 0) FROM telegram_chats WHERE center_id = :c) AS unread`,
      { c: centerId },
    );
    return {
      configured: !!token,
      active: !!b?.is_active && !!token,
      token_ok: tokenOk,
      token_hint: token ? `…${token.slice(-4)}` : null,
      username: b?.bot_username || null,
      name: b?.bot_name || null,
      link: b?.bot_username ? `https://t.me/${b.bot_username}` : null,
      web_app_url: this.runtime.webUrl(centerId),
      // Locally Telegram cannot reach the server, so no webhook is set there.
      server_mode: process.env.TELEGRAM_WEBHOOK_BASE ? 'webhook' : this.runtime.polling() ? 'polling' : 'local',
      webhook,
      last_update_at: b?.last_update_at || null,
      last_error: b?.last_error || null,
      counts: Object.fromEntries(Object.entries(counts || {}).map(([k, v]) => [k, Number(v) || 0])),
    };
  }

  /** Saves the token (checked with Telegram first) and switches the bot on or off. */
  async save(centerId: number, body: any) {
    const given = typeof body?.bot_token === 'string' ? body.bot_token.trim() : undefined;
    let b = await this.bot(centerId);
    if (!b) b = await this.one(`INSERT INTO telegram_bots (center_id, bot_token, is_active, created_at, updated_at) VALUES (:c, '', false, NOW(), NOW()) RETURNING *`, { c: centerId });

    if (given !== undefined && given !== '' && given !== b.bot_token) {
      if (!/^\d{5,}:[\w-]{30,}$/.test(given)) throw new BadRequestException('Token formati notoʻgʻri. BotFather bergan tokenni toʻliq qoʻying.');
      try {
        await BotManagerService.call(given, 'getMe');
      } catch {
        throw new BadRequestException('Telegram bu tokenni tanimadi. BotFather’dan tokenni qayta nusxalang.');
      }
      // Another center using the same bot would split its chats in two.
      const dup = await this.one(`SELECT center_id FROM telegram_bots WHERE bot_token = :t AND center_id <> :c`, { t: given, c: centerId });
      if (dup) throw new BadRequestException('Bu bot boshqa markazga ulangan');
      if (b.bot_token && b.is_active) await this.runtime.disconnect(centerId, String(b.bot_token));
      await this.exec(`UPDATE telegram_bots SET bot_token = :t, is_active = true, updated_at = NOW() WHERE id = :id`, { t: given, id: b.id });
      b = await this.bot(centerId);
    }

    const active = body?.is_active === undefined ? !!b.is_active : body.is_active === true || body.is_active === 'true';
    if (!b.bot_token) throw new BadRequestException('Avval bot tokenini kiriting');
    await this.exec(`UPDATE telegram_bots SET is_active = :a, updated_at = NOW() WHERE id = :id`, { a: active, id: b.id });
    if (active) {
      try {
        await this.runtime.connect(centerId, String(b.bot_token));
      } catch (e: any) {
        await this.exec(`UPDATE telegram_bots SET last_error = :e WHERE id = :id`, { e: String(e?.message || e).slice(0, 500), id: b.id });
        throw new BadRequestException(`Botni ulab boʻlmadi: ${e?.message || e}`);
      }
    } else {
      await this.runtime.disconnect(centerId, String(b.bot_token));
    }
    return this.status(centerId);
  }

  /** Every chat of the bot, newest first, with who is signed in and the last message. */
  async chats(centerId: number, search?: string, type?: string) {
    const s = String(search || '').trim().toLowerCase();
    const rows = await this.q(
      `SELECT c.chat_id::text AS chat_id, COALESCE(c.chat_type, 'private') AS chat_type, c.title, c.first_name, c.last_name, c.username,
              c.unread, c.is_active, c.student_id, c.parent_id, c.created_at,
              s.first_name AS s_first, s.last_name AS s_last, s.phone_number AS s_phone, s.photo AS s_photo,
              p.first_name AS p_first, p.last_name AS p_last, p.phone_number AS p_phone,
              m.text AS last_text, m.message_type AS last_type, m.from_bot AS last_from_bot, m.created_at AS last_at,
              cl.kind AS class_kind, g.name AS class_group,
              (SELECT COUNT(*) FROM telegram_family_links f WHERE f.center_id = :c AND f.chat_id = c.chat_id) AS family_kids
         FROM (SELECT DISTINCT ON (chat_id) * FROM telegram_chats WHERE center_id = :c ORDER BY chat_id, id) c
         LEFT JOIN students s ON s.id = c.student_id
         LEFT JOIN parents p ON p.id = c.parent_id
         LEFT JOIN LATERAL (SELECT text, message_type, from_bot, created_at FROM telegram_messages
                             WHERE center_id = :c AND chat_id = c.chat_id ORDER BY created_at DESC, id DESC LIMIT 1) m ON true
         LEFT JOIN telegram_class_links cl ON cl.center_id = :c AND cl.chat_id = c.chat_id
         LEFT JOIN groups g ON g.id = cl.group_id
        WHERE (:t = '' OR COALESCE(c.chat_type, 'private') = :t)
          AND (:s = '' OR LOWER(CONCAT_WS(' ', c.title, c.first_name, c.last_name, c.username, s.first_name, s.last_name, s.phone_number, p.first_name, p.last_name, p.phone_number)) LIKE :like)
        ORDER BY COALESCE(m.created_at, c.last_message_at, c.created_at) DESC NULLS LAST
        LIMIT 300`,
      { c: centerId, t: type === 'private' || type === 'group' ? type : '', s, like: `%${s}%` },
    );
    return rows.map((r) => {
      const group = r.chat_type !== 'private';
      const linked = r.student_id ? 'student' : r.parent_id ? 'parent' : null;
      return {
        chat_id: r.chat_id,
        type: group ? 'group' : 'private',
        title: group ? r.title || 'Guruh' : fullName(r.first_name, r.last_name) || (r.username ? `@${r.username}` : `Chat ${r.chat_id}`),
        username: r.username || null,
        linked,
        person: linked === 'student' ? { id: Number(r.student_id), name: fullName(r.s_first, r.s_last), phone: r.s_phone, photo: r.s_photo || null } : linked === 'parent' ? { id: Number(r.parent_id), name: fullName(r.p_first, r.p_last), phone: r.p_phone, photo: null } : null,
        group_kind: group ? (r.class_kind === 'class' ? 'class' : Number(r.family_kids) > 0 || r.class_kind === 'family' ? 'family' : 'pending') : null,
        class_group: r.class_group || null,
        unread: Number(r.unread) || 0,
        active: r.is_active !== false,
        last: r.last_at ? { text: r.last_text || '', type: r.last_type || 'text', from_bot: !!r.last_from_bot, at: r.last_at } : null,
      };
    });
  }

  private async chatOf(centerId: number, chatId: string) {
    if (!/^-?\d+$/.test(chatId)) throw new BadRequestException('Chat notoʻgʻri');
    const c = await this.one(`SELECT * FROM telegram_chats WHERE center_id = :c AND chat_id = :id ORDER BY id LIMIT 1`, { c: centerId, id: chatId });
    if (!c) throw new NotFoundException('Chat topilmadi');
    return c;
  }

  async messages(centerId: number, chatId: string, before?: string) {
    await this.chatOf(centerId, chatId);
    const rows = await this.q(
      `SELECT id, from_bot, text, message_type, file_name, (file_id IS NOT NULL) AS has_file, sender_name, created_at
         FROM telegram_messages WHERE center_id = :c AND chat_id = :id ${before && /^\d+$/.test(before) ? 'AND id < :before' : ''}
        ORDER BY id DESC LIMIT 60`,
      { c: centerId, id: chatId, before: Number(before) || 0 },
    );
    return rows.reverse().map((m) => ({
      id: Number(m.id),
      from_bot: !!m.from_bot,
      text: m.text || '',
      type: m.message_type || 'text',
      file_name: m.file_name || null,
      has_file: !!m.has_file,
      sender: m.sender_name || null,
      at: m.created_at,
    }));
  }

  async send(centerId: number, chatId: string, body: any, req: any) {
    const c = await this.chatOf(centerId, chatId);
    const text = String(body?.text || '').trim();
    if (!text) throw new BadRequestException('Xabar boʻsh');
    if (text.length > 4000) throw new BadRequestException('Xabar juda uzun (4000 belgigacha)');
    const u = req?.user || {};
    const sender = String(u.full_name || u.name || fullName(u.first_name, u.last_name) || 'Administrator').slice(0, 120);
    const r = await this.bots.send(centerId, Number(c.chat_id), esc(text), undefined, sender);
    if (!r) throw new BadRequestException('Telegram xabarni qabul qilmadi (foydalanuvchi botni bloklagan boʻlishi mumkin)');
    await this.exec(`UPDATE telegram_chats SET unread = 0 WHERE center_id = :c AND chat_id = :id`, { c: centerId, id: chatId });
    const m = await this.one(
      `SELECT id, from_bot, text, message_type, sender_name, created_at FROM telegram_messages WHERE center_id = :c AND chat_id = :id AND from_bot = true ORDER BY id DESC LIMIT 1`,
      { c: centerId, id: chatId },
    );
    return { id: Number(m?.id), from_bot: true, text: m?.text || text, type: 'text', file_name: null, has_file: false, sender, at: m?.created_at || new Date() };
  }

  async read(centerId: number, chatId: string) {
    await this.exec(`UPDATE telegram_chats SET unread = 0 WHERE center_id = :c AND chat_id = :id`, { c: centerId, id: chatId });
    return { ok: true };
  }

  async file(centerId: number, id: number) {
    const m = await this.one(`SELECT file_id FROM telegram_messages WHERE id = :id AND center_id = :c`, { id, c: centerId });
    if (!m?.file_id) throw new NotFoundException('Fayl topilmadi');
    try {
      return await this.bots.downloadFile(centerId, String(m.file_id));
    } catch (e: any) {
      throw new NotFoundException(e?.message || 'Fayl topilmadi');
    }
  }

  /** Telegram groups the bot is in, and the learning groups they can be tied to. */
  async classes(centerId: number) {
    const links = await this.q(
      `SELECT cl.chat_id::text AS chat_id, cl.title, cl.kind, cl.group_id, g.name AS group_name, cl.created_at,
              (SELECT COUNT(*) FROM telegram_family_links f WHERE f.center_id = :c AND f.chat_id = cl.chat_id) AS family_kids
         FROM telegram_class_links cl LEFT JOIN groups g ON g.id = cl.group_id
        WHERE cl.center_id = :c ORDER BY cl.created_at DESC`,
      { c: centerId },
    );
    const groups = await this.q(`SELECT id, name FROM groups WHERE center_id = :c ORDER BY name`, { c: centerId });
    return {
      links: links.map((l) => ({
        chat_id: l.chat_id,
        title: l.title || 'Guruh',
        kind: l.kind === 'class' ? 'class' : Number(l.family_kids) > 0 || l.kind === 'family' ? 'family' : 'pending',
        group_id: l.group_id ? Number(l.group_id) : null,
        group_name: l.group_name || null,
        family_kids: Number(l.family_kids) || 0,
        since: l.created_at,
      })),
      groups: groups.map((g) => ({ id: Number(g.id), name: g.name })),
    };
  }

  async linkClass(centerId: number, chatId: string, body: any) {
    const link = await this.one(`SELECT * FROM telegram_class_links WHERE center_id = :c AND chat_id = :id`, { c: centerId, id: chatId });
    if (!link) throw new NotFoundException('Bu Telegram guruh topilmadi');
    const gid = body?.group_id === null || body?.group_id === '' || body?.group_id === undefined ? null : Number(body.group_id);
    let g: any = null;
    if (gid) {
      g = await this.one(`SELECT id, name FROM groups WHERE id = :g AND center_id = :c`, { g: gid, c: centerId });
      if (!g) throw new NotFoundException('Oʻquv guruhi topilmadi');
    }
    await this.exec(`UPDATE telegram_class_links SET group_id = :g, kind = :k WHERE id = :id`, { g: gid, k: gid ? 'class' : 'pending', id: link.id });
    if (g) {
      await this.bots.sendToChat(
        centerId,
        Number(chatId),
        `✅ Bu guruh <b>${esc(g.name)}</b> oʻquv guruhiga ulandi.\n\nEndi har darsdan keyin davomat va toʻlovlar haqida shu yerga yozib turaman.`,
      );
    }
    return this.classes(centerId);
  }

  async sendMock(centerId: number, bookingId: number) {
    const b = await this.one(`SELECT center_id, student_id, submitted_at FROM mock_bookings WHERE id = :id`, { id: bookingId });
    if (!b || Number(b.center_id) !== centerId) throw new NotFoundException('Natija topilmadi');
    if (!b.submitted_at) throw new BadRequestException('Imtihon hali topshirilmagan');
    const n = await this.runtime.mockPublished(bookingId);
    if (!n) throw new BadRequestException('Bu oʻquvchi yoki ota-onasi botga ulanmagan');
    return { sent: n };
  }

  async mockPdf(centerId: number, bookingId: number) {
    const b = await this.one(`SELECT center_id, submitted_at FROM mock_bookings WHERE id = :id`, { id: bookingId });
    if (!b || Number(b.center_id) !== centerId) throw new NotFoundException('Natija topilmadi');
    const p = await this.runtime.mockPdf(bookingId);
    if (!p) throw new NotFoundException('Natija topilmadi');
    return p;
  }

  async receiptPdf(centerId: number, paymentId: number) {
    const r = await this.runtime.receiptPdf(paymentId);
    if (!r || r.center_id !== centerId) throw new NotFoundException('Toʻlov topilmadi');
    return r;
  }

  async ownTemplate(centerId: number, id: number) {
    const t = await this.one(`SELECT center_id FROM telegram_templates WHERE id = :id`, { id });
    if (!t) throw new NotFoundException('Shablon topilmadi');
    if (Number(t.center_id) !== centerId) throw new ForbiddenException('Boshqa markazning shabloni');
  }
}
