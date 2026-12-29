import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { extname } from 'path';
import { Sequelize } from 'sequelize-typescript';
import { SqlService, text } from '../../common/sql-service';
import { HrBotService } from './hr-bot.service';
import {
  DEFAULT_TEXTS, STATUSES, Status, TEXT_KEYS, TextKey, TgError, canSeeHr, dayAndTime, dropFile, esc, fill, loadFile, saveFile, tg, tgDownload, tgUpload,
} from './hr-shared';

const LABEL: Record<Status, string> = { new: 'Yangi', in_progress: 'Jarayonda', interview: 'Suhbatga', accepted: 'Qabul qilindi', rejected: 'Otkaz' };
const PAGE = 50;
const CARD = `c.id::int AS id, c.first_name, c.last_name, c.username, c.phone, c.status, c.step, c.interview_at, c.interview_place, c.blocked, c.unread,
  c.submitted_at, c.status_at, c.last_message_at, c.created_at, (c.seen_at IS NULL) AS fresh`;

/** The panel's side of the HR bot: connecting it, the candidates, their statuses and the chat with them. */
@Injectable()
export class HrService extends SqlService {
  constructor(@InjectConnection() db: Sequelize, private readonly bots: HrBotService) {
    super(db);
  }

  /** Candidates' data is personal: the menu switch is checked here too, not only in the panel. */
  async staff(req: any): Promise<{ center: number; name: string }> {
    const center = this.assertAdmin(req);
    const { kind, id } = this.who(req);
    if (kind === 'super_admin') return { center, name: 'Super admin' };
    const a = await this.one(`SELECT full_name, role, permissions FROM admin WHERE id = :id`, { id });
    if (!canSeeHr(a)) throw new ForbiddenException('Kandidatlar bo‘limi sizga ochilmagan. Direktordan ruxsat so‘rang.');
    return { center, name: text(a?.full_name, 120) || 'Administrator' };
  }

  /* ================================================================== bot */

  private bot(center: number) {
    return this.one(`SELECT * FROM hr_bots WHERE center_id = :c`, { c: center });
  }

  async status(center: number) {
    const b = await this.bot(center);
    const token = String(b?.bot_token || '');
    let tokenOk: boolean | null = null;
    let hookError: string | null = null;
    if (token) {
      try {
        const info = await tg(token, 'getWebhookInfo');
        tokenOk = true;
        // Telegram keeps the last error for ever; only a recent one says anything about now.
        if (info.last_error_message && Date.now() / 1000 - Number(info.last_error_date || 0) < 3600) hookError = info.last_error_message;
      } catch (e: any) {
        tokenOk = e instanceof TgError && [401, 404].includes(e.code) ? false : null;
      }
    }
    return {
      configured: !!token,
      active: !!token && !!b?.is_active,
      token_ok: tokenOk,
      token_hint: token ? `…${token.slice(-4)}` : null,
      username: b?.bot_username || null,
      name: b?.bot_name || null,
      link: b?.bot_username ? `https://t.me/${b.bot_username}` : null,
      mode: this.bots.mode(),
      last_update_at: b?.last_update_at || null,
      error: hookError || b?.last_error || null,
      texts: { ...DEFAULT_TEXTS, ...(b?.texts || {}) },
      default_texts: DEFAULT_TEXTS,
      place: b?.place || '',
      center: await this.bots.centerName(center),
    };
  }

  async save(center: number, body: any) {
    await this.exec(`INSERT INTO hr_bots (center_id) VALUES (:c) ON CONFLICT (center_id) DO NOTHING`, { c: center });
    let b = (await this.bot(center))!;

    if (body?.texts && typeof body.texts === 'object') {
      const texts: Partial<Record<TextKey, string>> = {};
      for (const k of TEXT_KEYS) {
        const v = text(body.texts[k] ?? b.texts?.[k], 2000);
        if (v && v !== DEFAULT_TEXTS[k]) texts[k] = v; // an emptied field goes back to the default
      }
      await this.exec(`UPDATE hr_bots SET texts = CAST(:t AS jsonb), updated_at = NOW() WHERE center_id = :c`, { t: JSON.stringify(texts), c: center });
    }
    if (body?.place !== undefined) await this.exec(`UPDATE hr_bots SET place = :p, updated_at = NOW() WHERE center_id = :c`, { p: text(body.place, 300) || null, c: center });

    const given = text(body?.bot_token, 255);
    const fresh = !!given && given !== b.bot_token;
    if (fresh) {
      if (!/^\d{5,}:[\w-]{30,}$/.test(given)) throw new BadRequestException('Token formati noto‘g‘ri. BotFather bergan tokenni to‘liq qo‘ying.');
      if (await this.one(`SELECT 1 AS x FROM telegram_bots WHERE bot_token = :t`, { t: given })) {
        throw new BadRequestException('Bu token o‘quvchilar botiniki. HR uchun BotFather’da alohida bot oching.');
      }
      if (await this.one(`SELECT 1 AS x FROM hr_bots WHERE bot_token = :t AND center_id <> :c`, { t: given, c: center })) throw new BadRequestException('Bu bot boshqa markazga ulangan');
      try {
        await tg(given, 'getMe');
      } catch (e) {
        throw new BadRequestException(e instanceof TgError ? 'Telegram bu tokenni tanimadi. BotFather’dan tokenni qayta nusxalang.' : 'Telegram javob bermadi. Birozdan keyin qayta urinib ko‘ring.');
      }
      if (b.bot_token) await this.bots.disconnect(center, b.bot_token);
      await this.exec(`UPDATE hr_bots SET bot_token = :t, is_active = true, last_update_at = NULL, last_error = NULL, updated_at = NOW() WHERE center_id = :c`, { t: given, c: center });
    }
    if (typeof body?.is_active === 'boolean' && !fresh) await this.exec(`UPDATE hr_bots SET is_active = :a, updated_at = NOW() WHERE center_id = :c`, { a: body.is_active, c: center });

    if (fresh || typeof body?.is_active === 'boolean') {
      b = (await this.bot(center))!;
      if (!b.bot_token) throw new BadRequestException('Avval bot tokenini kiriting');
      if (b.is_active) {
        try {
          await this.bots.connect(center, b.bot_token);
        } catch (e: any) {
          await this.exec(`UPDATE hr_bots SET last_error = :e WHERE center_id = :c`, { e: String(e?.message || e).slice(0, 300), c: center });
          throw new BadRequestException(`Botni ulab bo‘lmadi: ${e?.message || e}`);
        }
      } else await this.bots.disconnect(center, b.bot_token);
    }
    return this.status(center);
  }

  /* =========================================================== candidates */

  async list(center: number, query: any) {
    const status = String(query?.status || 'all');
    const s = text(query?.q, 80).toLowerCase().replace(/^@/, '').replace(/[%_\\]/g, '');
    const digits = s.replace(/\D/g, '');
    const page = Math.max(0, Math.floor(Number(query?.page) || 0));
    const where =
      status === 'draft' ? 'c.submitted_at IS NULL'
      : `c.submitted_at IS NOT NULL ${(STATUSES as readonly string[]).includes(status) ? 'AND c.status = :st' : status === 'unread' ? 'AND c.unread > 0' : ''}`;
    const items = await this.q(
      `SELECT ${CARD}, LEFT(c.about, 140) AS about,
              (SELECT COUNT(*)::int FROM hr_files f WHERE f.candidate_id = c.id AND f.kind = 'certificate') AS certs,
              m.text AS last_text, m.kind AS last_kind, m.from_admin AS last_mine
         FROM hr_candidates c
         LEFT JOIN LATERAL (SELECT text, kind, from_admin FROM hr_messages WHERE candidate_id = c.id ORDER BY id DESC LIMIT 1) m ON true
        WHERE c.center_id = :c AND ${where}
          AND (:s = '' OR LOWER(CONCAT_WS(' ', c.first_name, c.last_name, c.first_name, c.username)) LIKE :like ${digits.length >= 3 ? 'OR c.phone LIKE :dl' : ''})
        ORDER BY COALESCE(c.last_message_at, c.submitted_at, c.created_at) DESC, c.id DESC LIMIT ${PAGE + 1} OFFSET :off`,
      { c: center, st: status, s, like: `%${s}%`, dl: `%${digits}%`, off: page * PAGE },
    );
    const n = await this.one(
      `SELECT COUNT(*) FILTER (WHERE submitted_at IS NOT NULL)::int AS all, COUNT(*) FILTER (WHERE submitted_at IS NULL)::int AS draft,
              COUNT(*) FILTER (WHERE submitted_at IS NOT NULL AND unread > 0)::int AS unread,
              ${STATUSES.map((x) => `COUNT(*) FILTER (WHERE submitted_at IS NOT NULL AND status = '${x}')::int AS ${x}`).join(', ')}
         FROM hr_candidates WHERE center_id = :c`,
      { c: center },
    );
    return { items: items.slice(0, PAGE), more: items.length > PAGE, counts: n };
  }

  private async candidate(center: number, id: number) {
    const c = Number.isInteger(id) && id > 0 ? await this.one(`SELECT ${CARD}, c.about, c.note, c.center_id::int AS center_id, c.chat_id::text AS chat_id FROM hr_candidates c WHERE c.id = :id AND c.center_id = :c`, { id, c: center }) : null;
    if (!c) throw new NotFoundException('Kandidat topilmadi');
    return c;
  }

  async details(center: number, id: number) {
    const { chat_id: _chat, center_id: _center, ...c } = await this.candidate(center, id);
    const [files, events] = await Promise.all([
      this.q(`SELECT id::int AS id, kind, name, mime, size, duration, created_at FROM hr_files WHERE candidate_id = :id ORDER BY id`, { id }),
      this.q(`SELECT id::int AS id, kind, detail, by_name, notified, created_at FROM hr_events WHERE candidate_id = :id ORDER BY id DESC LIMIT 60`, { id }),
    ]);
    return { ...c, certificates: files.filter((f) => f.kind === 'certificate'), voice: files.filter((f) => f.kind === 'voice').pop() ?? null, events };
  }

  /** Opened by an admin: the messages and the bell entries about this person are read. */
  async seen(center: number, id: number) {
    await this.exec(`UPDATE hr_candidates SET unread = 0, seen_at = COALESCE(seen_at, NOW()) WHERE id = :id AND center_id = :c`, { id, c: center });
    await this.exec(`UPDATE notifications SET is_read = true WHERE is_read = false AND center_id = :c AND link = :l`, { c: center, l: `/hr?c=${id}` }).catch(() => undefined);
    return { ok: true };
  }

  async note(center: number, id: number, value: any) {
    await this.candidate(center, id);
    await this.exec(`UPDATE hr_candidates SET note = :n WHERE id = :id`, { n: text(value, 3000) || null, id });
    return this.details(center, id);
  }

  async setStatus(center: number, by: string, id: number, body: any) {
    const c = await this.candidate(center, id);
    const to = String(body?.status) as Status;
    if (!STATUSES.includes(to)) throw new BadRequestException('Holat noto‘g‘ri');
    if (!c.submitted_at) throw new BadRequestException('Kandidat arizani hali tugatmagan');

    let at: Date | null = null;
    let place: string | null = null;
    if (to === 'interview') {
      const date = String(body?.date || '');
      const time = String(body?.time || '');
      at = /^\d{4}-\d{2}-\d{2}$/.test(date) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? new Date(`${date}T${time}:00+05:00`) : null;
      if (!at || Number.isNaN(at.getTime())) throw new BadRequestException('Suhbat kuni va vaqtini tanlang');
      if (at.getTime() < Date.now()) throw new BadRequestException('Bu vaqt o‘tib ketgan. Boshqa kun yoki vaqt tanlang.');
      place = text(body?.place, 300) || null;
      if (place) await this.exec(`UPDATE hr_bots SET place = :p WHERE center_id = :c`, { p: place, c: center });
    }
    // Two admins (or a double click) must not send the same news twice.
    const done = await this.one(
      `UPDATE hr_candidates SET status = :to, interview_at = :at, interview_place = :p, status_at = NOW(), updated_at = NOW(), seen_at = COALESCE(seen_at, NOW())
        WHERE id = :id AND (status <> :to OR (:to = 'interview' AND (interview_at IS DISTINCT FROM CAST(:at AS timestamptz) OR interview_place IS DISTINCT FROM :p))) RETURNING id`,
      { to, at, p: place, id },
    );
    if (!done) throw new ConflictException(`Kandidat allaqachon “${LABEL[to]}” holatida`);

    const { sana, vaqt } = dayAndTime(at);
    let notified: boolean | null = null;
    if (to !== 'new' && body?.notify !== false) {
      const b = await this.bot(center);
      const raw = text(body?.message, 3500) || b?.texts?.[to] || DEFAULT_TEXTS[to];
      const msg = fill(raw, { ism: c.first_name || '', familiya: c.last_name || '', markaz: await this.bots.centerName(center), sana, vaqt, manzil: place || '' });
      notified = await this.deliver(b, c, by, msg, undefined, true).then(() => true, () => false);
    }
    await this.bots.event(c, 'status', at ? `${LABEL[to]}: ${sana}, ${vaqt}${place ? `, ${place}` : ''}` : LABEL[to], by, notified);
    return { candidate: await this.details(center, id), notified };
  }

  async remove(center: number, id: number) {
    await this.candidate(center, id);
    const files = await this.q(`SELECT path FROM hr_files WHERE candidate_id = :id`, { id });
    await this.exec(`DELETE FROM hr_candidates WHERE id = :id AND center_id = :c`, { id, c: center });
    await this.exec(`DELETE FROM notifications WHERE center_id = :c AND link = :l`, { c: center, l: `/hr?c=${id}` }).catch(() => undefined);
    for (const f of files) await dropFile(f.path);
    return { ok: true };
  }

  /* ================================================================= chat */

  private message = (m: any) => ({
    id: Number(m.id), mine: !!m.from_admin, auto: !!m.auto, kind: m.kind, text: m.text, file_name: m.file_name, mime: m.mime,
    duration: m.duration, has_file: !!m.file_id, sender: m.sender, at: m.created_at,
  });

  async messages(center: number, id: number, before?: string) {
    await this.candidate(center, id);
    const b = Number(before) || 0;
    const rows = await this.q(`SELECT * FROM hr_messages WHERE candidate_id = :id ${b ? 'AND id < :b' : ''} ORDER BY id DESC LIMIT 60`, { id, b });
    return rows.reverse().map(this.message);
  }

  async send(center: number, by: string, id: number, body: any, file?: { buffer: Buffer; originalname: string; mimetype: string }) {
    const c = await this.candidate(center, id);
    if (!c.submitted_at) throw new BadRequestException('Kandidat arizani tugatgach yozishingiz mumkin');
    const msg = String(body?.text ?? '').trim();
    if (!msg && !file) throw new BadRequestException('Xabar bo‘sh');
    if (msg.length > (file ? 900 : 4000)) throw new BadRequestException(file ? 'Fayl izohi 900 belgidan oshmasin' : 'Xabar 4000 belgidan oshmasin');
    const m = await this.deliver(await this.bot(center), c, by, msg, file);
    await this.seen(center, id);
    return m;
  }

  /** Sends through the bot and keeps the message; throws a message for the admin when it did not go. */
  private async deliver(b: any, c: any, by: string, msg: string, file?: { buffer: Buffer; originalname: string; mimetype: string }, auto = false) {
    if (!b?.bot_token || !b.is_active) throw new BadRequestException('HR bot ulanmagan yoki o‘chirilgan');
    let r: any;
    let kind = 'text';
    // Multer reads file names as latin1.
    const name = file ? Buffer.from(file.originalname || 'fayl', 'latin1').toString('utf8').slice(-200) : null;
    try {
      if (file) {
        kind = /^image\/(jpeg|png|webp)$/.test(file.mimetype) && file.buffer.length < 9_000_000 ? 'photo' : 'document';
        r = await tgUpload(b.bot_token, kind === 'photo' ? 'sendPhoto' : 'sendDocument', kind, { data: file.buffer, name: name!, mime: file.mimetype }, {
          chat_id: c.chat_id, ...(msg ? { caption: esc(msg), parse_mode: 'HTML' } : {}),
        });
      } else {
        r = await tg(b.bot_token, 'sendMessage', { chat_id: Number(c.chat_id), text: esc(msg), parse_mode: 'HTML', disable_web_page_preview: true });
      }
    } catch (e: any) {
      const gone = e instanceof TgError && e.gone;
      if (gone) await this.exec(`UPDATE hr_candidates SET blocked = true WHERE id = :id`, { id: c.id });
      throw new BadRequestException(gone ? 'Xabar yetib bormadi: kandidat botni to‘xtatgan' : `Telegram xabarni qabul qilmadi: ${e?.message || e}`);
    }
    const row = await this.one(
      `INSERT INTO hr_messages (center_id, candidate_id, from_admin, auto, kind, text, file_id, file_name, mime, sender, tg_message_id)
       VALUES (:c, :id, true, :a, :k, :t, :f, :n, :m, :s, :mid) RETURNING *`,
      {
        c: c.center_id, id: c.id, a: auto, k: kind, t: msg, s: by, mid: r?.message_id ?? null, n: name, m: file?.mimetype.slice(0, 120) ?? null,
        f: (Array.isArray(r?.photo) ? r.photo[r.photo.length - 1]?.file_id : r?.document?.file_id) ?? null,
      },
    );
    await this.exec(`UPDATE hr_candidates SET last_message_at = NOW(), blocked = false WHERE id = :id`, { id: c.id });
    return this.message(row);
  }

  /* ================================================================ files */

  async file(center: number, id: number) {
    const f = await this.one(`SELECT * FROM hr_files WHERE id = :id AND center_id = :c`, { id: id || 0, c: center });
    if (!f) throw new NotFoundException('Fayl topilmadi');
    if (f.path) {
      const data = await loadFile(f.path).catch(() => null);
      if (data) return { data, name: f.name, mime: f.mime };
    }
    const data = await this.fromTelegram(center, f.file_id);
    const path = await saveFile(center, extname(f.name).toLowerCase(), data).catch(() => null);
    if (path) await this.exec(`UPDATE hr_files SET path = :p WHERE id = :id`, { p: path, id: f.id });
    return { data, name: f.name, mime: f.mime };
  }

  async messageFile(center: number, id: number) {
    const m = await this.one(`SELECT file_id, file_name, mime FROM hr_messages WHERE id = :id AND center_id = :c AND file_id IS NOT NULL`, { id: id || 0, c: center });
    if (!m) throw new NotFoundException('Fayl topilmadi');
    return { data: await this.fromTelegram(center, m.file_id), name: m.file_name || 'fayl', mime: m.mime || 'application/octet-stream' };
  }

  private async fromTelegram(center: number, fileId: string) {
    const b = await this.bot(center);
    try {
      return await tgDownload(b!.bot_token, fileId);
    } catch (e: any) {
      throw new NotFoundException(/too big/i.test(e?.message) ? 'Fayl 20 MB dan katta, uni Telegram botga bermaydi' : 'Faylni Telegram’dan olib bo‘lmadi');
    }
  }

  /** For the menu badge: applications nobody opened yet, and unread messages. */
  async waiting(center: number) {
    const r = await this.one(`SELECT COUNT(*)::int AS n FROM hr_candidates WHERE center_id = :c AND submitted_at IS NOT NULL AND (unread > 0 OR seen_at IS NULL)`, { c: center });
    return { waiting: r?.n || 0 };
  }
}
