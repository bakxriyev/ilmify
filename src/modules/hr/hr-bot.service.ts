import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { createHash, timingSafeEqual } from 'crypto';
import { extname } from 'path';
import { Sequelize } from 'sequelize-typescript';
import { SqlService } from '../../common/sql-service';
import {
  DEFAULT_TEXTS, HR_SCHEMA, MAX_FILE, STATUS_FOR_CANDIDATE, Status, TgError, canSeeHr, dayAndTime, dropFile, esc, fill, saveFile, tg, tgDownload,
} from './hr-shared';

/** The application, in the order it is asked. */
const STEPS = ['first', 'last', 'phone', 'certs', 'about', 'voice'] as const;
type Step = (typeof STEPS)[number] | 'done';

const BTN = {
  phone: '📱 Raqamni yuborish',
  addCert: '➕ Sertifikat qo‘shish',
  noCert: 'Sertifikatim yo‘q',
  next: '➡️ Davom etish',
  ready: '✅ Tayyor',
  back: '⬅️ Orqaga',
  cancel: 'Bekor qilish',
  mine: '📄 Mening arizam',
  edit: '✏️ Ma’lumotni o‘zgartirish',
};
const MENU = { keyboard: [[{ text: BTN.mine }], [{ text: BTN.addCert }], [{ text: BTN.edit }]], resize_keyboard: true };
const EDITABLE: Array<[Step, string]> = [['first', 'Ism'], ['last', 'Familiya'], ['phone', 'Telefon raqam'], ['about', 'O‘zim haqimda'], ['voice', 'Ovozli xabar']];
const CHANGED: Partial<Record<Step, string>> = { first: 'Ismini o‘zgartirdi', last: 'Familiyasini o‘zgartirdi', phone: 'Telefon raqamini o‘zgartirdi', about: 'O‘zi haqidagi matnni yangiladi', voice: 'Ovozli xabarini yangiladi' };

const MAX_CERTS = 15;
const CERT_MIME: Record<string, string> = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/heic': '.heic', 'image/heif': '.heif', 'application/pdf': '.pdf',
  'application/msword': '.doc', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};
const ACK_EVERY = 6 * 3_600_000;

const cut = (s: any, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** "90 123 45 67" and the like become +998901234567; foreign numbers must be typed in full. */
export function phoneOf(raw: string): string | null {
  if (!/^[+\d\s().-]+$/.test(raw.trim())) return null;
  const d = raw.replace(/\D/g, '');
  if (d.length === 9) return `+998${d}`;
  if (d.length === 12 && d.startsWith('998')) return `+${d}`;
  return !d.startsWith('998') && d.length >= 10 && d.length <= 15 ? `+${d}` : null;
}

/**
 * The center's HR bot: a second Telegram bot, with its own token, that takes job applications.
 *
 * It asks for a name, surname, phone, certificates, a short text and a voice message, one at a time;
 * where a person stopped is kept in the database, so they go on from there after any pause. With the
 * voice message the application is complete and appears in the panel. From then on whatever the person
 * writes is a chat with the center.
 */
@Injectable()
export class HrBotService extends SqlService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('HrBot');
  private readonly queues = new Map<string, Promise<void>>();
  private readonly handled = new Set<string>();
  private readonly albums = new Map<number, NodeJS.Timeout>();
  private readonly acked = new Map<number, number>();
  private readonly pollers = new Map<number, { stop: boolean }>();

  constructor(@InjectConnection() db: Sequelize) {
    super(db);
  }

  /* ================================================================ setup */

  async onModuleInit() {
    try {
      await this.db.transaction(async (transaction) => {
        await this.db.query(`SELECT pg_advisory_xact_lock(hashtext('ilmify.hr.schema'))`, { transaction });
        await this.db.query(HR_SCHEMA, { transaction });
      });
    } catch (e: any) {
      this.log.error(`schema: ${e?.message || e}`);
      return;
    }
    if (!this.base() && !this.polling()) return;
    const bots = await this.q(`SELECT center_id::int AS c, bot_token AS t FROM hr_bots WHERE is_active AND bot_token <> ''`);
    for (const b of bots) {
      if (this.polling() && !this.pollAllowed(b.c)) continue;
      this.connect(b.c, b.t).catch((e) => this.log.warn(`connect ${b.c}: ${e?.message || e}`));
    }
  }

  onModuleDestroy() {
    for (const p of this.pollers.values()) p.stop = true;
    for (const t of this.albums.values()) clearTimeout(t);
  }

  /** Public address of this API; empty on a local computer, which Telegram cannot reach. */
  private base() {
    return (process.env.TELEGRAM_WEBHOOK_BASE || '').replace(/\/+$/, '');
  }
  /** Local testing, as for the center's main bot: TELEGRAM_MODE=polling, TELEGRAM_POLL_CENTERS=7,8. */
  private polling() {
    return process.env.TELEGRAM_MODE === 'polling' && !this.base();
  }
  private pollAllowed(center: number) {
    return (process.env.TELEGRAM_POLL_CENTERS || '').split(',').map((x) => Number(x.trim())).includes(center);
  }
  mode(): 'webhook' | 'polling' | 'local' {
    return this.base() ? 'webhook' : this.polling() ? 'polling' : 'local';
  }

  secretFor(center: number, token: string) {
    return createHash('sha256').update(`hr:${center}:${token}`).digest('hex').slice(0, 48);
  }

  async connect(center: number, token: string) {
    const me = await tg(token, 'getMe');
    if (this.base()) {
      await tg(token, 'setWebhook', {
        url: `${this.base()}/hr/hook/${center}`,
        secret_token: this.secretFor(center, token),
        allowed_updates: ['message', 'callback_query', 'my_chat_member'],
        max_connections: 20,
      });
    } else if (this.polling() && this.pollAllowed(center)) this.poll(center, token);
    await this.exec(`UPDATE hr_bots SET bot_username = :u, bot_name = :n, last_error = NULL WHERE center_id = :c`, { u: me.username, n: me.first_name, c: center });
    await tg(token, 'setMyCommands', {
      commands: [
        { command: 'start', description: 'Arizani boshlash yoki davom ettirish' },
        { command: 'ariza', description: 'Mening arizam' },
      ],
    }).catch(() => undefined);
  }

  async disconnect(center: number, token: string) {
    this.stopPoll(center);
    await tg(token, 'deleteWebhook').catch(() => undefined);
  }

  private stopPoll(center: number) {
    const p = this.pollers.get(center);
    if (p) p.stop = true;
    this.pollers.delete(center);
  }

  private poll(center: number, token: string) {
    this.stopPoll(center);
    const me = { stop: false };
    this.pollers.set(center, me);
    void (async () => {
      // A bot already served by the live server is left alone.
      const info = await tg(token, 'getWebhookInfo').catch(() => null);
      if (info?.url) return this.log.warn(`center ${center}: webhook is set, not polling`);
      let offset = 0;
      while (!me.stop) {
        try {
          for (const u of (await tg(token, 'getUpdates', { timeout: 25, offset }, 35_000)) || []) {
            offset = u.update_id + 1;
            this.accept(center, token, u);
          }
        } catch (e: any) {
          if (me.stop) break;
          this.log.warn(`poll ${center}: ${e?.message || e}`);
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    })();
  }

  /* ============================================================== updates */

  private bot(center: number) {
    return this.one(`SELECT * FROM hr_bots WHERE center_id = :c`, { c: center });
  }

  /** Telegram's POST: answered at once and handled after. */
  async onWebhook(center: number, secret: string, update: any) {
    const b = Number.isInteger(center) && center > 0 ? await this.bot(center) : null;
    if (!b?.is_active || !b.bot_token) return false;
    const want = Buffer.from(this.secretFor(center, b.bot_token));
    const got = Buffer.from(secret);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
    this.accept(center, String(b.bot_token), update);
    return true;
  }

  /** One person's updates are handled one after another: an album arrives as several at the same moment. */
  accept(center: number, token: string, u: any) {
    const id = `${token.split(':')[0]}:${u?.update_id}`; // numbers are per bot, and the bot may be replaced
    if (this.handled.has(id)) return;
    this.handled.add(id);
    if (this.handled.size > 5000) for (const x of [...this.handled].slice(0, 2500)) this.handled.delete(x);

    const chat = u.message?.chat || u.callback_query?.message?.chat || u.my_chat_member?.chat;
    if (!chat || chat.type !== 'private') return;
    const key = `${center}:${chat.id}`;
    const run = (this.queues.get(key) || Promise.resolve())
      .then(() => this.handle(center, u))
      .then(() => this.exec(`UPDATE hr_bots SET last_update_at = NOW() WHERE center_id = :c`, { c: center }))
      .catch(async (e) => {
        this.log.error(`update ${center}: ${e?.message || e}`);
        await this.exec(`UPDATE hr_bots SET last_error = :e WHERE center_id = :c`, { c: center, e: String(e?.message || e).slice(0, 300) }).catch(() => undefined);
      });
    this.queues.set(key, run);
    void run.finally(() => this.queues.get(key) === run && this.queues.delete(key));
  }

  private async handle(center: number, u: any) {
    const b = await this.bot(center);
    if (!b?.bot_token) return;
    if (u.my_chat_member) {
      await this.exec(`UPDATE hr_candidates SET blocked = :b WHERE center_id = :c AND chat_id = :id`, {
        b: ['kicked', 'left'].includes(u.my_chat_member.new_chat_member?.status), c: center, id: u.my_chat_member.chat.id,
      });
      return;
    }
    const from = u.callback_query?.from || u.message?.from;
    const chatId = (u.callback_query?.message || u.message).chat.id;
    const c = await this.one(
      `INSERT INTO hr_candidates (center_id, chat_id, username) VALUES (:c, :id, :u)
       ON CONFLICT (center_id, chat_id) DO UPDATE SET username = EXCLUDED.username, blocked = false
       RETURNING *, id::int AS id`,
      { c: center, id: chatId, u: from?.username || null },
    );
    const t = new Talk(b, c);
    if (u.callback_query) {
      void tg(b.bot_token, 'answerCallbackQuery', { callback_query_id: u.callback_query.id }).catch(() => undefined);
      const step = String(u.callback_query.data || '').replace(/^e:/, '') as Step;
      if (c.submitted_at && EDITABLE.some(([s]) => s === step)) await this.go(t, step);
      return;
    }
    await this.onMessage(t, u.message);
  }

  /** A message to the person; false when it could not be delivered. */
  async say(token: string, chatId: number | string, html: string, markup?: any): Promise<any | null> {
    try {
      return await tg(token, 'sendMessage', { chat_id: Number(chatId), text: html, parse_mode: 'HTML', disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });
    } catch (e: any) {
      if (e instanceof TgError && e.gone) await this.exec(`UPDATE hr_candidates SET blocked = true WHERE chat_id = :id AND center_id = (SELECT center_id FROM hr_bots WHERE bot_token = :t)`, { id: chatId, t: token });
      this.log.warn(`send: ${e?.message || e}`);
      return null;
    }
  }

  /* ========================================================== application */

  private async onMessage(t: Talk, msg: any) {
    const c = t.c;
    const text = String(msg.text || '').trim();
    const cmd = /^\/(\w+)/.exec(text)?.[1]?.toLowerCase();

    if (cmd === 'start' || cmd === 'menu') {
      if (c.submitted_at) {
        await this.set(c, { step: 'done' });
        return this.summary(t, 'Arizangiz bizda. Savolingiz bo‘lsa, shu yerga yozing, xodimlarimiz javob beradi.');
      }
      const center = await this.centerName(c.center_id);
      await this.say(t.token, c.chat_id, esc(fill(t.b.texts?.greeting || DEFAULT_TEXTS.greeting, { markaz: center })));
      return this.ask(t, c.step);
    }
    if (cmd === 'ariza' || text === BTN.mine) {
      if (c.submitted_at) {
        await this.set(c, { step: 'done' });
        return this.summary(t);
      }
      return this.ask(t, c.step, 'Arizangiz hali tugallanmagan. Kelgan joyingizdan davom eting.');
    }

    if (c.submitted_at) {
      if (text === BTN.cancel || text === BTN.back) return this.go(t, 'done', 'O‘zgartirish bekor qilindi.');
      if (text === BTN.addCert && c.step !== 'certs') return this.go(t, 'certs');
      if (text === BTN.edit) {
        await this.set(c, { step: 'done' });
        await this.say(t.token, c.chat_id, 'Nimani o‘zgartirasiz?', { inline_keyboard: EDITABLE.map(([s, l]) => [{ text: l, callback_data: `e:${s}` }]) });
        return;
      }
      if (c.step === 'done') return this.toChat(t, msg);
      // Writing to the center instead of sending the next certificate.
      if (c.step === 'certs' && text && !(Object.values(BTN) as string[]).includes(text)) {
        await this.go(t, 'done');
        return this.toChat(t, msg);
      }
    } else if (text === BTN.back) {
      const i = STEPS.indexOf(c.step);
      return this.go(t, STEPS[Math.max(0, i - 1)]);
    }

    switch (c.step as Step) {
      case 'first':
      case 'last': {
        const v = cut(text, 61);
        const what = c.step === 'first' ? 'Ismingiz' : 'Familiyangiz';
        if (!text || cmd) return this.ask(t, c.step, `${what}ni matn bilan yozing.`);
        if (v.length < 2 || v.length > 60 || /[\d<>@/\\]/.test(v) || !/\p{L}{2}/u.test(v)) return this.ask(t, c.step, `${what}da kamida 2 ta harf bo‘lsin, raqam va belgilarsiz.`);
        return this.saved(t, { [c.step === 'first' ? 'first_name' : 'last_name']: v });
      }
      case 'phone': {
        const own = msg.contact && (!msg.contact.user_id || msg.contact.user_id === msg.from?.id);
        if (msg.contact && !own) return this.ask(t, 'phone', 'Bu boshqa odamning raqami. O‘zingizniki kerak.');
        const phone = phoneOf(msg.contact ? String(msg.contact.phone_number) : text);
        if (!phone) return this.ask(t, 'phone', 'Raqamni tushunmadim. Masalan: 90 123 45 67');
        return this.saved(t, { phone });
      }
      case 'certs':
        if (msg.photo || msg.document) return this.addCert(t, msg);
        if (text === BTN.addCert) {
          await this.say(t.token, c.chat_id, 'Sertifikatni shu yerga yuboring: rasm, PDF yoki Word fayl. Bir nechta bo‘lsa, hammasini yuborishingiz mumkin.');
          return;
        }
        if ([BTN.noCert, BTN.next, BTN.ready].includes(text)) {
          this.hush(c.id);
          return c.submitted_at ? this.go(t, 'done', 'Sertifikatlar saqlandi.') : this.go(t, 'about');
        }
        return this.ask(t, 'certs', 'Sertifikatni rasm yoki fayl qilib yuboring.');
      case 'about': {
        if (!c.submitted_at && (msg.photo || msg.document)) return this.addCert(t, msg);
        if (!text || cmd) return this.ask(t, 'about', 'Bu qismini matn bilan yozing. Ovozli xabarni keyingi qadamda yuborasiz.');
        if (text.length < 20) return this.ask(t, 'about', 'Biroz batafsilroq yozing, kamida bir-ikki gap.');
        return this.saved(t, { about: text.slice(0, 4000) });
      }
      case 'voice': {
        if (!c.submitted_at && (msg.photo || msg.document)) return this.addCert(t, msg);
        const v = msg.voice || msg.audio;
        if (!v) return this.ask(t, 'voice', 'Endi ovozli xabar kerak.');
        if (Number(v.duration) < 3) return this.ask(t, 'voice', 'Ovozli xabar juda qisqa chiqdi, qaytadan yozib yuboring.');
        if (Number(v.file_size) > MAX_FILE) return this.ask(t, 'voice', 'Fayl 20 MB dan katta. Qisqaroq ovoz yuboring.');
        const old = await this.q(`SELECT id::int AS id, path FROM hr_files WHERE candidate_id = :id AND kind = 'voice' AND file_uid <> :u`, { id: c.id, u: v.file_unique_id });
        await this.keep(t, 'voice', v, 'Ovozli xabar', v.mime_type || 'audio/ogg', v.mime_type === 'audio/mpeg' ? '.mp3' : extname(v.file_name || '').toLowerCase() || '.ogg');
        for (const o of old) {
          await this.exec(`DELETE FROM hr_files WHERE id = :id`, { id: o.id });
          await dropFile(o.path);
        }
        return this.saved(t, {});
      }
      default:
        return this.ask(t, 'first');
    }
  }

  /** Stores an answer and moves on: to the next question, to the end, or back to the menu after an edit. */
  private async saved(t: Talk, values: Record<string, any>) {
    const step = t.c.step as Step;
    if (t.c.submitted_at) {
      await this.set(t.c, { ...values, step: 'done' });
      await this.event(t.c, 'edit', CHANGED[step] || 'Arizasini yangiladi');
      return this.summary(t, 'Saqlandi.');
    }
    const next = STEPS[STEPS.indexOf(step as any) + 1];
    if (next) {
      await this.set(t.c, { ...values, step: next });
      return this.ask(t, next);
    }
    const first = await this.one(
      `UPDATE hr_candidates SET step = 'done', status = 'new', submitted_at = NOW(), status_at = NOW(), updated_at = NOW() WHERE id = :id AND submitted_at IS NULL RETURNING submitted_at`,
      { id: t.c.id },
    );
    if (!first) return;
    Object.assign(t.c, { step: 'done', status: 'new', submitted_at: first.submitted_at });
    await this.event(t.c, 'applied', 'Ariza yubordi');
    await this.summary(t, 'Rahmat, arizangiz qabul qilindi! Natijani shu bot orqali yozamiz.');
    const n = await this.one(`SELECT COUNT(*)::int AS n FROM hr_files WHERE candidate_id = :id AND kind = 'certificate'`, { id: t.c.id });
    await this.notify(t.c, 'Yangi kandidat', `${this.name(t.c)} ishga ariza yubordi${n?.n ? `, ${n.n} ta sertifikati bor` : ''}.`);
  }

  private async go(t: Talk, step: Step, lead?: string) {
    await this.set(t.c, { step });
    return step === 'done' ? this.menu(t, lead) : this.ask(t, step, lead);
  }

  private async ask(t: Talk, step: Step, lead?: string) {
    const edit = !!t.c.submitted_at;
    const i = STEPS.indexOf(step as any);
    const certs = step === 'certs' ? (await this.one(`SELECT COUNT(*)::int AS n FROM hr_files WHERE candidate_id = :id AND kind = 'certificate'`, { id: t.c.id }))?.n || 0 : 0;
    const q: Record<string, string> = {
      first: '<b>Ismingizni yozing.</b>',
      last: '<b>Familiyangizni yozing.</b>',
      phone: '<b>Telefon raqamingiz?</b>\nPastdagi tugmani bosing yoki raqamni yozing.',
      certs: certs
        ? `<b>Sertifikatlar: ${certs} ta.</b>\nYana bo‘lsa yuboring, bo‘lmasa davom eting.`
        : '<b>Sertifikatlaringiz bormi?</b>\nIELTS, diplom, kurs sertifikati: rasm yoki PDF qilib shu yerga yuboring.',
      about: '<b>O‘zingiz haqingizda qisqacha yozing.</b>\nQayerda o‘qigansiz, tajribangiz, qaysi ish sizga mos.',
      voice: '<b>O‘zingiz haqingizda ovozli xabar yuboring.</b>\nMikrofon belgisini bosib turib gapiring, 1–2 daqiqa yetadi.',
    };
    const nav = edit ? [{ text: step === 'certs' ? BTN.ready : BTN.cancel }] : i > 0 ? [{ text: BTN.back }] : null;
    const rows: any[][] = [];
    if (step === 'phone') rows.push([{ text: BTN.phone, request_contact: true }]);
    if (step === 'certs') {
      rows.push([{ text: BTN.addCert }]);
      if (!edit) rows.push([{ text: certs ? BTN.next : BTN.noCert }]);
    }
    if (nav) rows.push(nav);
    const count = edit || i < 0 ? '' : `<i>${i + 1}/${STEPS.length}</i>  `;
    await this.say(t.token, t.c.chat_id, `${lead ? `${esc(lead)}\n\n` : ''}${count}${q[step] || q.first}`, rows.length ? { keyboard: rows, resize_keyboard: true } : { remove_keyboard: true });
  }

  private menu(t: Talk, text = 'Savolingiz bo‘lsa, shu yerga yozing.') {
    return this.say(t.token, t.c.chat_id, esc(text), MENU);
  }

  private async summary(t: Talk, lead = '') {
    const c = (await this.one(`SELECT *, id::int AS id FROM hr_candidates WHERE id = :id`, { id: t.c.id }))!;
    const files = await this.q(`SELECT kind, duration FROM hr_files WHERE candidate_id = :id`, { id: c.id });
    const certs = files.filter((f) => f.kind === 'certificate').length;
    const voice = files.find((f) => f.kind === 'voice');
    const { sana, vaqt } = dayAndTime(c.interview_at);
    const about = String(c.about || '');
    await this.say(
      t.token,
      c.chat_id,
      `${lead ? `${esc(lead)}\n\n` : ''}<b>${esc(this.name(c))}</b>\n${esc(c.phone)}\nSertifikatlar: ${certs ? `${certs} ta` : 'yo‘q'}\nOvozli xabar: ${voice ? `${Math.floor(voice.duration / 60)}:${String(voice.duration % 60).padStart(2, '0')}` : 'yo‘q'}\n\n` +
        `${esc(about.length > 600 ? `${about.slice(0, 600)}…` : about)}\n\n<b>Holati:</b> ${STATUS_FOR_CANDIDATE[c.status as Status]}` +
        (c.status === 'interview' && c.interview_at ? `\n${sana}, soat ${vaqt}${c.interview_place ? `\n${esc(c.interview_place)}` : ''}` : ''),
      MENU,
    );
  }

  /* ================================================================ files */

  private hush(id: number) {
    clearTimeout(this.albums.get(id));
    this.albums.delete(id);
  }

  private async addCert(t: Talk, msg: any) {
    const c = t.c;
    const f = msg.photo ? msg.photo[msg.photo.length - 1] : msg.document;
    const mime = msg.photo ? 'image/jpeg' : String(f.mime_type || '').toLowerCase();
    if (!CERT_MIME[mime]) return this.ask(t, c.step, 'Bu turdagi fayl qabul qilinmaydi. Rasm, PDF yoki Word yuboring.');
    if (Number(f.file_size) > MAX_FILE) return this.ask(t, c.step, 'Fayl 20 MB dan katta. Kichikroq nusxasini yuboring.');
    const n = (await this.one(`SELECT COUNT(*)::int AS n FROM hr_files WHERE candidate_id = :id AND kind = 'certificate'`, { id: c.id }))!.n;
    if (n >= MAX_CERTS) return this.ask(t, c.step, `Ko‘pi bilan ${MAX_CERTS} ta sertifikat qo‘shish mumkin.`);
    const added = await this.keep(t, 'certificate', f, cut(msg.caption, 120) || cut(f.file_name, 120) || `Sertifikat ${n + 1}`, mime, CERT_MIME[mime]);
    if (added && c.submitted_at) await this.event(c, 'edit', 'Sertifikat qo‘shdi');
    // One answer for a whole album, not one per picture.
    this.hush(c.id);
    this.albums.set(
      c.id,
      setTimeout(() => {
        this.albums.delete(c.id);
        void this.one(`SELECT *, id::int AS id FROM hr_candidates WHERE id = :id`, { id: c.id })
          .then((now) => now && now.step === c.step && this.ask(new Talk(t.b, now), now.step, 'Sertifikat qo‘shildi.'))
          .catch((e) => this.log.warn(`album: ${e?.message || e}`));
      }, 1200),
    );
  }

  /** Saves a file of the application; the copy on disk survives a change of bot. */
  private async keep(t: Talk, kind: 'certificate' | 'voice', f: any, name: string, mime: string, ext: string) {
    const row = await this.one(
      `INSERT INTO hr_files (center_id, candidate_id, kind, name, mime, size, duration, file_id, file_uid)
       VALUES (:c, :id, :k, :n, :m, :s, :d, :f, :u) ON CONFLICT (candidate_id, kind, file_uid) DO NOTHING RETURNING id::int AS id`,
      { c: t.c.center_id, id: t.c.id, k: kind, n: name, m: mime.slice(0, 120), s: Number(f.file_size) || 0, d: f.duration ?? null, f: f.file_id, u: f.file_unique_id },
    );
    if (!row) return false;
    try {
      const path = await saveFile(Number(t.c.center_id), ext, await tgDownload(t.token, f.file_id));
      await this.exec(`UPDATE hr_files SET path = :p WHERE id = :id`, { p: path, id: row.id });
    } catch (e: any) {
      // Telegram still has it: HrService.file tries again when an admin opens it.
      this.log.warn(`file ${row.id}: ${e?.message || e}`);
    }
    return true;
  }

  /* ================================================================= chat */

  private async toChat(t: Talk, msg: any) {
    const c = t.c;
    const m =
      (msg.photo && { kind: 'photo', f: msg.photo[msg.photo.length - 1], name: 'Rasm.jpg', mime: 'image/jpeg' }) ||
      (msg.voice && { kind: 'voice', f: msg.voice, name: 'Ovozli xabar.ogg', mime: 'audio/ogg' }) ||
      (msg.audio && { kind: 'voice', f: msg.audio, name: msg.audio.file_name || 'Audio.mp3', mime: 'audio/mpeg' }) ||
      ((msg.video || msg.video_note) && { kind: 'video', f: msg.video || msg.video_note, name: msg.video?.file_name || 'Video.mp4', mime: 'video/mp4' }) ||
      (msg.document && { kind: 'document', f: msg.document, name: msg.document.file_name || 'Fayl', mime: String(msg.document.mime_type || 'application/octet-stream') }) ||
      null;
    const text = String(msg.text || msg.caption || (msg.contact ? msg.contact.phone_number : '') || (msg.sticker ? msg.sticker.emoji || 'Stiker' : '')).slice(0, 4096);
    if (!m && !text) return this.menu(t, 'Bu turdagi xabarni yetkaza olmayman. Matn, rasm, fayl yoki ovoz yuboring.');
    await this.exec(
      `INSERT INTO hr_messages (center_id, candidate_id, from_admin, kind, text, file_id, file_name, mime, duration, tg_message_id)
       VALUES (:c, :id, false, :k, :t, :f, :n, :m, :d, :mid)`,
      { c: c.center_id, id: c.id, k: m?.kind || 'text', t: text, f: m?.f.file_id ?? null, n: m ? cut(m.name, 200) : null, m: m?.mime.slice(0, 120) ?? null, d: m?.f.duration ?? null, mid: msg.message_id },
    );
    const before = Number(c.unread) || 0;
    await this.exec(`UPDATE hr_candidates SET unread = unread + 1, last_message_at = NOW() WHERE id = :id`, { id: c.id });
    if (!before) await this.notify(c, 'Kandidatdan xabar', `${this.name(c)}: ${text ? text.slice(0, 120) : m!.name}`);
    if (Date.now() - (this.acked.get(c.id) || 0) > ACK_EVERY) {
      this.acked.set(c.id, Date.now());
      await this.menu(t, 'Xabaringiz yetkazildi. Javobni shu yerda olasiz.');
    }
  }

  /* ============================================================== helpers */

  name(c: any) {
    return [c.first_name, c.last_name].filter(Boolean).join(' ') || (c.username ? `@${c.username}` : 'Kandidat');
  }

  async centerName(center: number | string): Promise<string> {
    return (await this.one(`SELECT name FROM education_centers WHERE id = :c`, { c: center }))?.name || 'Ilmify';
  }

  private async set(c: any, values: Record<string, any>) {
    const keys = Object.keys(values);
    await this.exec(`UPDATE hr_candidates SET ${keys.map((k) => `${k} = :${k}`).join(', ')}, updated_at = NOW() WHERE id = :id`, { ...values, id: c.id });
    Object.assign(c, values);
  }

  async event(c: any, kind: 'applied' | 'edit' | 'status', detail: string, by: string | null = null, notified: boolean | null = null) {
    await this.exec(`INSERT INTO hr_events (center_id, candidate_id, kind, detail, by_name, notified) VALUES (:c, :id, :k, :d, :b, :n)`, {
      c: c.center_id, id: c.id, k: kind, d: detail.slice(0, 300), b: by, n: notified,
    });
  }

  /** The panel's bell, only for the admins who may open this section. */
  private async notify(c: any, title: string, text: string) {
    try {
      const staff = await this.q(`SELECT id, role, permissions FROM admin WHERE center_id = :c`, { c: c.center_id });
      for (const a of staff.filter(canSeeHr)) {
        await this.exec(
          `INSERT INTO notifications (user_id, center_id, role, title, description, link, is_read, sender_type, "createdAt", "updatedAt")
           VALUES (:u, :c, NULL, :t, :d, :l, false, 'system', NOW(), NOW())`,
          { u: a.id, c: c.center_id, t: title, d: text, l: `/hr?c=${c.id}` },
        );
      }
    } catch (e: any) {
      this.log.warn(`notify ${c.center_id}: ${e?.message || e}`);
    }
  }
}

/** One person's conversation with one center's bot. */
class Talk {
  readonly token: string;
  constructor(readonly b: any, readonly c: any) {
    this.token = b.bot_token;
  }
}
