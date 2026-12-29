import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService } from '../../common/sql-service';
import { BotManagerService } from './bot-manager.service';
import { BotRuntimeService } from './bot-runtime.service';

const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fullName = (a: any, b: any) => [a, b].filter(Boolean).join(' ').trim();

/** Placeholders that carry the recipient's own sign-in details. */
const CREDENTIALS = /\{(login|parol)\}/i;
/** The account a chat is signed in to; login and password must come from the same one. */
const ACCOUNT = (col: string) => `CASE WHEN tc.student_id IS NOT NULL THEN s.${col} WHEN tc.teacher_id IS NOT NULL THEN t.${col} WHEN tc.parent_id IS NOT NULL THEN p.${col} END`;
/** A hashed password cannot be read back, so it cannot be sent. */
const sendable = (r: any) => !!r?.login && !!r?.password && !/^\$2[aby]\$/.test(String(r.password));
const webLink = () => (process.env.STUDENT_WEB_URL || 'https://www.ilmify-edu.uz').replace(/\/+$/, '');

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
         (SELECT COUNT(DISTINCT chat_id) FROM telegram_chats WHERE center_id = :c AND teacher_id IS NOT NULL) AS teachers,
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
      if (await this.one(`SELECT 1 AS x FROM hr_bots WHERE bot_token = :t`, { t: given })) throw new BadRequestException('Bu token HR botniki. Oʻquvchilar boti uchun alohida bot kerak.');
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
              c.unread, c.support_unread, c.is_active, c.student_id, c.parent_id, c.teacher_id, c.created_at,
              t.first_name AS t_first, t.last_name AS t_last, t.phone_number AS t_phone,
              s.first_name AS s_first, s.last_name AS s_last, s.phone_number AS s_phone, s.photo AS s_photo,
              p.first_name AS p_first, p.last_name AS p_last, p.phone_number AS p_phone,
              m.text AS last_text, m.message_type AS last_type, m.from_bot AS last_from_bot, m.created_at AS last_at,
              cl.kind AS class_kind, g.name AS class_group,
              (SELECT COUNT(*) FROM telegram_family_links f WHERE f.center_id = :c AND f.chat_id = c.chat_id) AS family_kids
         FROM (SELECT DISTINCT ON (chat_id) * FROM telegram_chats WHERE center_id = :c ORDER BY chat_id, id) c
         LEFT JOIN students s ON s.id = c.student_id
         LEFT JOIN parents p ON p.id = c.parent_id
         LEFT JOIN teachers t ON t.id = c.teacher_id
         LEFT JOIN LATERAL (SELECT text, message_type, from_bot, created_at FROM telegram_messages
                             WHERE center_id = :c AND chat_id = c.chat_id ORDER BY created_at DESC, id DESC LIMIT 1) m ON true
         LEFT JOIN telegram_class_links cl ON cl.center_id = :c AND cl.chat_id = c.chat_id
         LEFT JOIN groups g ON g.id = cl.group_id
        WHERE (:t = '' OR COALESCE(c.chat_type, 'private') = :t)
          AND (:s = '' OR LOWER(CONCAT_WS(' ', c.title, c.first_name, c.last_name, c.username, s.first_name, s.last_name, s.phone_number, p.first_name, p.last_name, p.phone_number, p.phone_number2, t.first_name, t.last_name, t.phone_number)) LIKE :like)
        ORDER BY COALESCE(m.created_at, c.last_message_at, c.created_at) DESC NULLS LAST
        LIMIT 5000`,
      { c: centerId, t: type === 'private' || type === 'group' ? type : '', s, like: `%${s}%` },
    );
    return rows.map((r) => {
      const group = r.chat_type !== 'private';
      const linked = r.student_id ? 'student' : r.teacher_id ? 'teacher' : r.parent_id ? 'parent' : null;
      return {
        chat_id: r.chat_id,
        type: group ? 'group' : 'private',
        title: group ? r.title || 'Guruh' : fullName(r.first_name, r.last_name) || (r.username ? `@${r.username}` : `Chat ${r.chat_id}`),
        username: r.username || null,
        linked,
        person: linked === 'student' ? { id: Number(r.student_id), name: fullName(r.s_first, r.s_last), phone: r.s_phone, photo: r.s_photo || null } : linked === 'teacher' ? { id: Number(r.teacher_id), name: fullName(r.t_first, r.t_last), phone: r.t_phone, photo: null } : linked === 'parent' ? { id: Number(r.parent_id), name: fullName(r.p_first, r.p_last), phone: r.p_phone, photo: null } : null,
        group_kind: group ? (r.class_kind === 'class' ? 'class' : Number(r.family_kids) > 0 || r.class_kind === 'family' ? 'family' : 'pending') : null,
        class_group: r.class_group || null,
        unread: Number(r.unread) || 0,
        support: Number(r.support_unread) || 0,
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
    const raw = String(body?.text || '').trim();
    // A template picked in the conversation carries the same placeholders as a broadcast.
    const text = /\{(ism|familiya|markaz|login|parol|havola)\}/i.test(raw) ? await this.personal(centerId, c, raw) : raw;
    if (!text) throw new BadRequestException('Xabar boʻsh');
    if (text.length > 4000) throw new BadRequestException('Xabar juda uzun (4000 belgigacha)');
    const u = req?.user || {};
    const sender = String(u.full_name || u.name || fullName(u.first_name, u.last_name) || 'Administrator').slice(0, 120);
    const r = await this.bots.send(centerId, Number(c.chat_id), esc(text), undefined, sender);
    if (!r) throw new BadRequestException('Telegram xabarni qabul qilmadi (foydalanuvchi botni bloklagan boʻlishi mumkin)');
    await this.seen(centerId, chatId);
    // The person's answer to this reply is part of the same conversation.
    await this.exec(`UPDATE telegram_chats SET support_until = NOW() + INTERVAL '24 hours' WHERE center_id = :c AND chat_id = :id AND COALESCE(chat_type, 'private') = 'private'`, { c: centerId, id: chatId });
    const m = await this.one(
      `SELECT id, from_bot, text, message_type, sender_name, created_at FROM telegram_messages WHERE center_id = :c AND chat_id = :id AND from_bot = true ORDER BY id DESC LIMIT 1`,
      { c: centerId, id: chatId },
    );
    return { id: Number(m?.id), from_bot: true, text: m?.text || text, type: 'text', file_name: null, has_file: false, sender, at: m?.created_at || new Date() };
  }

  /** Values must already be escaped when the result is sent as HTML. */
  private fill(text: string, v: { first: string; last: string; center: string; login: string; password: string }) {
    return text
      .replace(/\{ism\}/gi, () => v.first)
      .replace(/\{familiya\}/gi, () => v.last)
      .replace(/\{markaz\}/gi, () => v.center)
      .replace(/\{login\}/gi, () => v.login)
      .replace(/\{parol\}/gi, () => v.password)
      .replace(/\{havola\}/gi, () => webLink());
  }

  /** The placeholders for one chat, preferring the name in the system over Telegram's. */
  private async personal(centerId: number, c: any, text: string) {
    const n = await this.one(
      `SELECT COALESCE(s.first_name, t.first_name, p.first_name, tc.first_name) AS first_name,
              COALESCE(s.last_name, t.last_name, p.last_name, tc.last_name) AS last_name,
              ${ACCOUNT('phone_number')} AS login, ${ACCOUNT('password')} AS password,
              COALESCE(tc.chat_type, 'private') AS chat_type,
              (SELECT name FROM education_centers WHERE id = :c) AS center
         FROM telegram_chats tc
         LEFT JOIN students s ON s.id = tc.student_id LEFT JOIN teachers t ON t.id = tc.teacher_id LEFT JOIN parents p ON p.id = tc.parent_id
        WHERE tc.id = :id`,
      { c: centerId, id: c.id },
    );
    if (CREDENTIALS.test(text) && (n?.chat_type !== 'private' || !sendable(n))) {
      throw new BadRequestException(
        n?.chat_type !== 'private'
          ? 'Login va parol guruhga yuborilmaydi'
          : 'Bu chatning login-parolini yuborib boʻlmaydi: tizimga kirmagan yoki paroli shifrlangan',
      );
    }
    return this.fill(text, { first: n?.first_name || '', last: n?.last_name || '', center: n?.center || '', login: n?.login || '', password: n?.password || '' }).trim();
  }

  /** The Telegram chats of a student and of their parents, for the student's page. */
  async studentChats(centerId: number, studentId: number) {
    const rows = await this.q(
      `SELECT DISTINCT ON (tc.chat_id) tc.chat_id::text AS chat_id, tc.username, tc.is_active,
              CASE WHEN tc.student_id = :s THEN 'student' ELSE 'parent' END AS kind,
              CASE WHEN tc.student_id = :s THEN TRIM(CONCAT_WS(' ', tc.first_name, tc.last_name))
                   ELSE TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) END AS name
         FROM telegram_chats tc LEFT JOIN parents p ON p.id = tc.parent_id
        WHERE tc.center_id = :c AND COALESCE(tc.chat_type, 'private') = 'private'
          AND (tc.student_id = :s OR tc.parent_id IN (SELECT parent_id FROM parent_students WHERE student_id = :s))
        ORDER BY tc.chat_id, tc.id`,
      { c: centerId, s: studentId || 0 },
    );
    return rows
      .map((r) => ({ chat_id: r.chat_id, kind: r.kind, name: r.name || '', username: r.username || null, active: r.is_active !== false }))
      .sort((x, y) => (x.kind === y.kind ? 0 : x.kind === 'student' ? -1 : 1));
  }

  /** Asks Telegram for the usernames missing from the list (people change them, older rows never had one). */
  async refreshUsernames(centerId: number) {
    const b = await this.bot(centerId);
    if (!b?.bot_token || !b.is_active) throw new BadRequestException('Bot ulanmagan');
    const rows = await this.q(
      `SELECT DISTINCT chat_id::text AS chat_id FROM telegram_chats
        WHERE center_id = :c AND is_active = true AND COALESCE(chat_type, 'private') = 'private' AND COALESCE(username, '') = ''
        LIMIT 200`,
      { c: centerId },
    );
    let found = 0;
    for (const r of rows) {
      try {
        const info = await BotManagerService.call(String(b.bot_token), 'getChat', { chat_id: Number(r.chat_id) });
        if (info?.username) {
          await this.exec(`UPDATE telegram_chats SET username = :u WHERE center_id = :c AND chat_id = :id`, { u: String(info.username).slice(0, 64), c: centerId, id: r.chat_id });
          found++;
        }
      } catch {
        /* blocked or gone: stays without a username */
      }
      await new Promise((res) => setTimeout(res, 40));
    }
    return { checked: rows.length, found };
  }

  async read(centerId: number, chatId: string) {
    await this.seen(centerId, chatId);
    return { ok: true };
  }

  /** An admin opened or answered the chat: nothing there is waiting any more. */
  private async seen(centerId: number, chatId: string) {
    await this.exec(`UPDATE telegram_chats SET unread = 0, support_unread = 0 WHERE center_id = :c AND chat_id = :id`, { c: centerId, id: chatId });
    await this.exec(
      `UPDATE notifications SET is_read = true WHERE is_read = false AND link = :l AND user_id IN (SELECT id FROM admin WHERE center_id = :c)`,
      { c: centerId, l: `/telegram-bot?chat=${chatId}` },
    ).catch(() => undefined);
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

  /** For the panel's notifier: people waiting for an admin, and their messages after `after` (cheap, polled). */
  async unread(centerId: number, after?: string) {
    const n = await this.one(`SELECT COUNT(DISTINCT chat_id) AS n FROM telegram_chats WHERE center_id = :c AND support_unread > 0`, { c: centerId });
    const last = await this.one(`SELECT COALESCE(MAX(id), 0) AS id FROM telegram_messages WHERE center_id = :c AND from_bot = false`, { c: centerId });
    const since = Number(after) || 0;
    const rows = since
      ? await this.q(
          `SELECT m.id, m.chat_id::text AS chat_id, m.text, m.message_type, m.created_at,
                  COALESCE(NULLIF(TRIM(CONCAT_WS(' ', s.first_name, s.last_name)), ''), NULLIF(TRIM(CONCAT_WS(' ', t.first_name, t.last_name)), ''),
                           NULLIF(TRIM(CONCAT_WS(' ', p.first_name, p.last_name)), ''), c.title, m.sender_name, 'Telegram') AS name,
                  CASE WHEN c.student_id IS NOT NULL THEN 'student' WHEN c.teacher_id IS NOT NULL THEN 'teacher' WHEN c.parent_id IS NOT NULL THEN 'parent' ELSE NULL END AS kind
             FROM telegram_messages m
             LEFT JOIN LATERAL (SELECT * FROM telegram_chats x WHERE x.center_id = m.center_id AND x.chat_id = m.chat_id ORDER BY x.id LIMIT 1) c ON true
             LEFT JOIN students s ON s.id = c.student_id LEFT JOIN teachers t ON t.id = c.teacher_id LEFT JOIN parents p ON p.id = c.parent_id
            WHERE m.center_id = :c AND m.from_bot = false AND m.support AND m.id > :after AND COALESCE(c.chat_type, 'private') = 'private'
            ORDER BY m.id DESC LIMIT 5`,
          { c: centerId, after: since },
        )
      : [];
    return {
      unread: Number(n?.n) || 0,
      last_id: Number(last?.id) || 0,
      fresh: rows.map((r) => ({ id: Number(r.id), chat_id: r.chat_id, name: r.name, kind: r.kind, text: r.message_type === 'text' ? r.text : r.text || r.message_type, at: r.created_at })),
    };
  }

  /* ============================================================ broadcasts */

  private readonly PRIVATE = `center_id = :c AND is_active = true AND COALESCE(chat_type, 'private') = 'private'`;

  /** Who a broadcast can reach: counts per audience and per learning group. */
  async audience(centerId: number) {
    const n = await this.one(
      `SELECT COUNT(DISTINCT chat_id) AS all_,
              COUNT(DISTINCT chat_id) FILTER (WHERE student_id IS NOT NULL) AS students,
              COUNT(DISTINCT chat_id) FILTER (WHERE parent_id IS NOT NULL) AS parents,
              COUNT(DISTINCT chat_id) FILTER (WHERE teacher_id IS NOT NULL) AS teachers
         FROM telegram_chats WHERE ${this.PRIVATE}`,
      { c: centerId },
    );
    const groups = await this.q(
      `SELECT g.id, g.name,
              (SELECT COUNT(*) FROM group_students gs WHERE gs.group_id = g.id AND gs.left_date IS NULL) AS students,
              (SELECT COUNT(DISTINCT tc.chat_id) FROM telegram_chats tc
                 WHERE tc.center_id = :c AND tc.is_active = true AND COALESCE(tc.chat_type, 'private') = 'private'
                   AND (tc.student_id IN (SELECT student_id FROM group_students WHERE group_id = g.id AND left_date IS NULL)
                     OR tc.parent_id IN (SELECT ps.parent_id FROM parent_students ps JOIN group_students gs ON gs.student_id = ps.student_id
                                          WHERE gs.group_id = g.id AND gs.left_date IS NULL))) AS reach
         FROM groups g WHERE g.center_id = :c AND g.closed_at IS NULL ORDER BY g.name`,
      { c: centerId },
    );
    return {
      all: Number(n?.all_) || 0,
      students: Number(n?.students) || 0,
      parents: Number(n?.parents) || 0,
      teachers: Number(n?.teachers) || 0,
      groups: groups.map((g) => ({ id: Number(g.id), name: g.name, students: Number(g.students) || 0, reach: Number(g.reach) || 0 })),
    };
  }

  /** The private chats an audience means, with the names for {ism} / {familiya}. */
  private async recipients(centerId: number, b: any) {
    const kind = String(b?.audience || '');
    const sel = `SELECT DISTINCT ON (tc.chat_id) tc.chat_id::text AS chat_id,
                   COALESCE(s.first_name, t.first_name, p.first_name, tc.first_name) AS first_name,
                   COALESCE(s.last_name, t.last_name, p.last_name, tc.last_name) AS last_name,
                   ${ACCOUNT('phone_number')} AS login, ${ACCOUNT('password')} AS password
                  FROM telegram_chats tc
                  LEFT JOIN students s ON s.id = tc.student_id LEFT JOIN teachers t ON t.id = tc.teacher_id LEFT JOIN parents p ON p.id = tc.parent_id
                 WHERE tc.center_id = :c AND tc.is_active = true AND COALESCE(tc.chat_type, 'private') = 'private'`;
    if (kind === 'all') return this.q(`${sel} ORDER BY tc.chat_id`, { c: centerId });
    if (kind === 'students') return this.q(`${sel} AND tc.student_id IS NOT NULL ORDER BY tc.chat_id`, { c: centerId });
    if (kind === 'parents') return this.q(`${sel} AND tc.parent_id IS NOT NULL ORDER BY tc.chat_id`, { c: centerId });
    if (kind === 'teachers') return this.q(`${sel} AND tc.teacher_id IS NOT NULL ORDER BY tc.chat_id`, { c: centerId });
    if (kind === 'group') {
      const g = await this.one(`SELECT id FROM groups WHERE id = :g AND center_id = :c`, { g: Number(b?.group_id) || 0, c: centerId });
      if (!g) throw new BadRequestException('Guruhni tanlang');
      const parents = b?.include_parents !== false;
      return this.q(
        `${sel} AND (tc.student_id IN (SELECT student_id FROM group_students WHERE group_id = :g AND left_date IS NULL)
           ${parents ? `OR tc.parent_id IN (SELECT ps.parent_id FROM parent_students ps JOIN group_students gs ON gs.student_id = ps.student_id WHERE gs.group_id = :g AND gs.left_date IS NULL)` : ''})
         ORDER BY tc.chat_id`,
        { c: centerId, g: g.id },
      );
    }
    if (kind === 'chats') {
      const ids = (Array.isArray(b?.chat_ids) ? b.chat_ids : []).map(String).filter((x: string) => /^-?\d+$/.test(x)).slice(0, 2000);
      if (!ids.length) throw new BadRequestException('Kamida bitta qabul qiluvchini tanlang');
      return this.q(`${sel} AND tc.chat_id IN (:ids) ORDER BY tc.chat_id`, { c: centerId, ids });
    }
    throw new BadRequestException('Kimga yuborilishini tanlang');
  }

  /** Starts a broadcast in the background (Telegram allows ~30 messages a second); returns its id. */
  async broadcast(centerId: number, b: any) {
    const text = String(b?.text || '').trim();
    if (!text) throw new BadRequestException('Xabar matnini yozing');
    if (text.length > 3500) throw new BadRequestException('Xabar juda uzun (3500 belgigacha)');
    let list = await this.recipients(centerId, b);
    if (!list.length) throw new BadRequestException('Bu tanlovda botga ulangan hech kim yoʻq');
    // Sign-in details go only to chats that have an account of their own.
    if (CREDENTIALS.test(text)) {
      list = list.filter(sendable);
      if (!list.length) throw new BadRequestException('Bu tanlovda login-paroli bor hisobga ulangan hech kim yoʻq');
    }
    const center = await this.one(`SELECT name FROM education_centers WHERE id = :c`, { c: centerId });
    const row = await this.one(
      `INSERT INTO telegram_broadcasts (center_id, template_id, target_type, target_id, message_text, total_count, sent_count, failed_count, status, created_at)
       VALUES (:c, :tpl, :t, :tid, :m, :n, 0, 0, 'sending', NOW()) RETURNING id`,
      { c: centerId, tpl: Number(b?.template_id) || null, t: String(b.audience), tid: Number(b?.group_id) || null, m: text, n: list.length },
    );
    const id = Number(row.id);
    void (async () => {
      let sent = 0;
      let failed = 0;
      for (const r of list) {
        const body = this.fill(esc(text), { first: esc(r.first_name || ''), last: esc(r.last_name || ''), center: esc(center?.name || ''), login: esc(r.login || ''), password: esc(r.password || '') });
        (await this.bots.sendToChat(centerId, Number(r.chat_id), body, undefined, 'Xabarnoma')) ? sent++ : failed++;
        if ((sent + failed) % 20 === 0) {
          await this.exec(`UPDATE telegram_broadcasts SET sent_count = :s, failed_count = :f WHERE id = :id`, { s: sent, f: failed, id });
        }
        await new Promise((res) => setTimeout(res, 45));
      }
      await this.exec(
        `UPDATE telegram_broadcasts SET sent_count = :s, failed_count = :f, status = :st, completed_at = NOW() WHERE id = :id`,
        { s: sent, f: failed, st: sent ? 'completed' : 'failed', id },
      );
    })();
    return { id, total: list.length };
  }

  async broadcasts(centerId: number) {
    const rows = await this.q(
      `SELECT b.id, b.target_type, b.target_id, b.message_text, b.total_count, b.sent_count, b.failed_count, b.status, b.created_at, b.completed_at, g.name AS group_name
         FROM telegram_broadcasts b LEFT JOIN groups g ON g.id = b.target_id AND b.target_type = 'group'
        WHERE b.center_id = :c ORDER BY b.id DESC LIMIT 50`,
      { c: centerId },
    );
    return rows.map((r) => ({
      id: Number(r.id),
      audience: r.target_type,
      group_name: r.group_name || null,
      text: r.message_text,
      total: Number(r.total_count) || 0,
      sent: Number(r.sent_count) || 0,
      failed: Number(r.failed_count) || 0,
      status: r.status,
      at: r.created_at,
      done_at: r.completed_at,
    }));
  }

  /* ------------------------------------------------------------- templates */

  async templates(centerId: number) {
    const rows = await this.q(`SELECT id, name, content, updated_at FROM telegram_templates WHERE center_id = :c ORDER BY updated_at DESC NULLS LAST, id DESC`, { c: centerId });
    return rows.map((t) => ({ id: Number(t.id), name: t.name, content: t.content }));
  }

  async saveTemplate(centerId: number, id: number | null, b: any) {
    const name = String(b?.name || '').trim().slice(0, 120);
    const content = String(b?.content || '').trim().slice(0, 3500);
    if (!name || !content) throw new BadRequestException('Shablon nomi va matnini yozing');
    if (id) {
      await this.ownTemplate(centerId, id);
      await this.exec(`UPDATE telegram_templates SET name = :n, content = :t, updated_at = NOW(), "updatedAt" = NOW() WHERE id = :id`, { n: name, t: content, id });
    } else {
      await this.exec(
        `INSERT INTO telegram_templates (center_id, name, content, created_at, updated_at, "createdAt", "updatedAt") VALUES (:c, :n, :t, NOW(), NOW(), NOW(), NOW())`,
        { c: centerId, n: name, t: content },
      );
    }
    return this.templates(centerId);
  }

  async deleteTemplate(centerId: number, id: number) {
    await this.ownTemplate(centerId, id);
    await this.exec(`DELETE FROM telegram_templates WHERE id = :id`, { id });
    return this.templates(centerId);
  }

  async ownTemplate(centerId: number, id: number) {
    const t = await this.one(`SELECT center_id FROM telegram_templates WHERE id = :id`, { id });
    if (!t) throw new NotFoundException('Shablon topilmadi');
    if (Number(t.center_id) !== centerId) throw new ForbiddenException('Boshqa markazning shabloni');
  }
}
