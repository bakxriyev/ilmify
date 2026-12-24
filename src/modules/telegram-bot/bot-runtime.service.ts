import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectConnection } from '@nestjs/sequelize';
import { createHash } from 'crypto';
import { Sequelize } from 'sequelize-typescript';
import { SqlService } from '../../common/sql-service';
import { MiniPdf } from '../../common/mini-pdf';
import { buildReceipt, receiptPdfOf } from '../receipt/receipt-view';
import { BotManagerService } from './bot-manager.service';
import { FamilyService, phoneKey } from './family.service';
import { TelegramBotService } from './telegram-bot.service';
import type { SurveyBotService } from '../teacher-survey/survey-bot.service';
import { parentPhoneSql } from '../../common/parent-phone';

const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fullName = (r: any) => [r?.first_name, r?.last_name].filter(Boolean).join(' ').trim();
const money = (n: any) => `${Math.round(Number(n) || 0).toLocaleString('ru-RU').replace(/ /g, ' ')} so‘m`;
const band = (v: any) => (v === null || v === undefined ? '—' : Number(v).toFixed(1));
const MAX_PASSWORD_ATTEMPTS = 5;

/** Labels of the private chat's keyboard; a tap sends the label as text. */
const BTN = {
  groups: '📚 Guruhlarim',
  pay: '💳 To‘lovlar',
  att: '📊 Davomat',
  mock: '🏆 Mock natijalari',
  admin: '✉️ Admin bilan yozishish',
  settings: '⚙️ Sozlamalar',
  tGroups: '👥 Guruhlarim',
  tToday: '📅 Bugungi darslar',
};

type Kind = 'student' | 'parent' | 'teacher';
type Who = { kind: Kind; id: number; name: string; students: Array<{ id: number; name: string }> };
type Match = { kind: Kind; id: number; name: string };
type State =
  | { step: 'password'; phone: string; kind: Kind; id: number; attempts: number; at: number }
  | { step: 'choose'; options: Match[]; viaContact: boolean; phone: string; at: number }
  | { step: 'edit'; field: EditField; kind: Kind; id: number; tmp?: string; at: number };
type EditField = 'first' | 'last' | 'age' | 'pw1' | 'pw2' | 'p_name' | 'p_phone';
const TABLE: Record<Kind, string> = { student: 'students', parent: 'parents', teacher: 'teachers' };
const KIND_LABEL: Record<Kind, string> = { student: 'Oʻquvchi', parent: 'Ota-ona', teacher: 'Ustoz' };

/** The panel's rule for the Telegram section: a director, or an admin who was given it. */
function canSeeTelegram(a: { role: string; permissions: any }) {
  if (a.role === 'director' || !a.permissions) return true;
  try {
    const p = typeof a.permissions === 'string' ? JSON.parse(a.permissions) : a.permissions;
    return p?.telegram !== false;
  } catch {
    return true;
  }
}

/**
 * The center's Telegram bot, run inside the backend: Telegram posts every update to a webhook, so the
 * bot works the moment an admin saves its token in the panel, with no separate process.
 *
 * Private chats: a student or parent signs in by sharing their own contact (Telegram vouches for the
 * number) or by typing the number and the app password; then the keyboard shows groups, payments,
 * attendance, mock results (as PDF) and opens the app as a Telegram web app. Anything else typed goes
 * to the admins' inbox, which answers from the panel.
 *
 * Groups: added to a group, the bot asks what it is. A family group runs the family flow (children's
 * attendance, homework and payments); a class group is tied to a learning group in the panel and
 * then gets each lesson's attendance summary and "paid" notices.
 */
@Injectable()
export class BotRuntimeService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('TelegramBot');
  private readonly states = new Map<string, State>();
  /** Last "message passed to the admin" reply per chat, so a chatty user is not answered each time. */
  private readonly acked = new Map<string, number>();
  private readonly famStates = new Map<string, { step: string; phone?: string; studentId?: number; attempts?: number; at: number }>();

  constructor(
    @InjectConnection() db: Sequelize,
    private readonly bots: BotManagerService,
    private readonly family: FamilyService,
    private readonly tgs: TelegramBotService,
    private readonly refs: ModuleRef,
  ) {
    super(db);
  }

  /** Services of modules that themselves notify through this bot, reached lazily (no import cycle). */
  private svc<T = any>(name: 'PaymentService' | 'MockService'): T | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const cls = name === 'PaymentService' ? require('../payments/payment.service').PaymentService : require('../mock/mock.service').MockService;
      return this.refs.get(cls, { strict: false });
    } catch {
      return null;
    }
  }

  /** The questionnaire about teachers, reached lazily like the services above. */
  private surveyBot(): SurveyBotService | null {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return this.refs.get(require('../teacher-survey/survey-bot.service').SurveyBotService, { strict: false });
    } catch {
      return null;
    }
  }

  /* ================================================================ setup */

  async onModuleInit() {
    for (const sql of [
      `ALTER TABLE telegram_bots ADD COLUMN IF NOT EXISTS bot_username VARCHAR(64)`,
      `ALTER TABLE telegram_bots ADD COLUMN IF NOT EXISTS bot_name VARCHAR(128)`,
      `ALTER TABLE telegram_bots ADD COLUMN IF NOT EXISTS last_update_at TIMESTAMPTZ`,
      `ALTER TABLE telegram_bots ADD COLUMN IF NOT EXISTS last_error TEXT`,
      `ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS parent_id BIGINT`,
      `ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS teacher_id BIGINT`,
      `ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS chat_type VARCHAR(16) NOT NULL DEFAULT 'private'`,
      `ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS title VARCHAR(255)`,
      `ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS unread INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ`,
      // "Admin bilan yozishish": only these requests are counted in the sidebar and notified.
      `ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS support_until TIMESTAMPTZ`,
      `ALTER TABLE telegram_chats ADD COLUMN IF NOT EXISTS support_unread INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE telegram_messages ADD COLUMN IF NOT EXISTS support BOOLEAN NOT NULL DEFAULT false`,
      `CREATE INDEX IF NOT EXISTS telegram_chats_center_chat ON telegram_chats (center_id, chat_id)`,
      `ALTER TABLE telegram_messages ADD COLUMN IF NOT EXISTS file_id VARCHAR(255)`,
      `ALTER TABLE telegram_messages ADD COLUMN IF NOT EXISTS file_name VARCHAR(255)`,
      `ALTER TABLE telegram_messages ADD COLUMN IF NOT EXISTS tg_message_id BIGINT`,
      `ALTER TABLE telegram_messages ADD COLUMN IF NOT EXISTS sender_name VARCHAR(120)`,
      `CREATE INDEX IF NOT EXISTS telegram_messages_chat ON telegram_messages (center_id, chat_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS telegram_class_links (
        id SERIAL PRIMARY KEY, center_id INTEGER NOT NULL, chat_id BIGINT NOT NULL, title VARCHAR(255),
        group_id BIGINT, kind VARCHAR(12) NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (center_id, chat_id))`,
    ]) {
      try {
        await this.exec(sql);
      } catch (e: any) {
        this.log.error(`schema: ${e?.message || e}`);
      }
    }
    // Local testing: pull updates instead of a webhook, only for the centers named in the env.
    if (this.polling()) {
      const bots = await this.q(`SELECT center_id, bot_token FROM telegram_bots WHERE is_active = true AND COALESCE(bot_token, '') <> ''`);
      for (const b of bots) if (this.pollAllowed(Number(b.center_id))) this.startPolling(Number(b.center_id), String(b.bot_token));
      return;
    }
    // On the server, make sure every active bot points its webhook here (after a deploy or a new domain).
    if (this.base()) {
      const bots = await this.q(`SELECT center_id, bot_token FROM telegram_bots WHERE is_active = true AND COALESCE(bot_token, '') <> ''`);
      for (const b of bots) {
        this.connect(Number(b.center_id), String(b.bot_token)).catch((e) => this.log.warn(`webhook ${b.center_id}: ${e?.message || e}`));
      }
    }
  }

  /* ---------------------------------------------- polling (local testing only) */

  private readonly pollers = new Map<number, { stop: boolean }>();

  /** TELEGRAM_MODE=polling with TELEGRAM_POLL_CENTERS=7,8: never touches other centers' bots. */
  polling() {
    return process.env.TELEGRAM_MODE === 'polling' && !this.base();
  }

  private pollAllowed(centerId: number) {
    return (process.env.TELEGRAM_POLL_CENTERS || '').split(',').map((x) => Number(x.trim())).includes(centerId);
  }

  private stopPolling(centerId: number) {
    const p = this.pollers.get(centerId);
    if (p) p.stop = true;
    this.pollers.delete(centerId);
  }

  private startPolling(centerId: number, token: string) {
    this.stopPolling(centerId);
    const me = { stop: false };
    this.pollers.set(centerId, me);
    void (async () => {
      // A bot with a webhook elsewhere (the live server) is left alone.
      const info = await BotManagerService.call(token, 'getWebhookInfo').catch(() => null);
      if (info?.url) {
        this.log.warn(`center ${centerId}: webhook set (${info.url}), not polling`);
        return;
      }
      this.log.log(`center ${centerId}: polling Telegram for updates`);
      let offset = 0;
      while (!me.stop) {
        try {
          const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates?timeout=25&offset=${offset}`, { signal: AbortSignal.timeout(35000) });
          const data: any = await res.json();
          if (!data?.ok) throw new Error(data?.description || `HTTP ${res.status}`);
          for (const u of data.result || []) {
            offset = u.update_id + 1;
            await this.handle(centerId, u).catch((e) => this.log.error(`update ${centerId}: ${e?.message || e}`));
            await this.exec(`UPDATE telegram_bots SET last_update_at = NOW() WHERE center_id = :c`, { c: centerId });
          }
        } catch (e: any) {
          if (me.stop) break;
          this.log.warn(`poll ${centerId}: ${e?.message || e}`);
          await new Promise((r) => setTimeout(r, /conflict/i.test(String(e?.message)) ? 15000 : 3000));
        }
      }
    })();
  }

  /** Public address of this API (https), where Telegram can reach the webhook. Empty locally. */
  private base() {
    return (process.env.TELEGRAM_WEBHOOK_BASE || '').replace(/\/+$/, '');
  }

  webUrl(centerId: number) {
    return `${(process.env.STUDENT_WEB_URL || 'https://www.ilmify-edu.uz').replace(/\/+$/, '')}/tg?c=${centerId}`;
  }

  secretFor(centerId: number, token: string) {
    return createHash('sha256').update(`${centerId}:${token}`).digest('hex').slice(0, 48);
  }

  /** Points the bot at this server and sets its commands and menu button. */
  async connect(centerId: number, token: string) {
    const me = await BotManagerService.call(token, 'getMe');
    await this.exec(`UPDATE telegram_bots SET bot_username = :u, bot_name = :n, last_error = NULL WHERE center_id = :c`, {
      u: me.username,
      n: me.first_name,
      c: centerId,
    });
    await this.bots.startBot(centerId, token);
    let webhook = false;
    if (this.polling() && this.pollAllowed(centerId)) this.startPolling(centerId, token);
    else if (this.base()) {
      await BotManagerService.call(token, 'setWebhook', {
        url: `${this.base()}/telegram-bot/hook/${centerId}`,
        secret_token: this.secretFor(centerId, token),
        allowed_updates: ['message', 'edited_message', 'callback_query', 'my_chat_member'],
        max_connections: 20,
      });
      webhook = true;
    }
    await BotManagerService.call(token, 'setMyCommands', {
      commands: [
        { command: 'start', description: 'Boshlash / bosh menyu' },
        { command: 'app', description: 'Ilmify ilovasini ochish' },
        { command: 'tolovlar', description: 'To‘lovlarim' },
        { command: 'davomat', description: 'Davomatim' },
        { command: 'mock', description: 'Mock natijalari' },
        { command: 'baholash', description: 'Ustozlarni baholash (anonim)' },
      ],
    }).catch(() => undefined);
    await BotManagerService.call(token, 'setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Ilmify', web_app: { url: this.webUrl(centerId) } },
    }).catch(() => undefined);
    return { username: me.username, name: me.first_name, webhook };
  }

  async disconnect(centerId: number, token: string) {
    this.stopPolling(centerId);
    await BotManagerService.call(token, 'deleteWebhook', { drop_pending_updates: false }).catch(() => undefined);
    await this.bots.stopBot(centerId);
  }

  /* ============================================================== webhook */

  /** Telegram's POST: answered at once, handled after (Telegram retries slow webhooks). */
  async onWebhook(centerId: number, secret: string, update: any) {
    const bot = await this.one(`SELECT bot_token FROM telegram_bots WHERE center_id = :c AND is_active = true`, { c: centerId });
    if (!bot?.bot_token || secret !== this.secretFor(centerId, String(bot.bot_token))) return false;
    void this.handle(centerId, update)
      .then(() => this.exec(`UPDATE telegram_bots SET last_update_at = NOW() WHERE center_id = :c`, { c: centerId }))
      .catch((e) => {
        this.log.error(`update ${centerId}: ${e?.message || e}`);
        void this.exec(`UPDATE telegram_bots SET last_error = :e WHERE center_id = :c`, { e: String(e?.message || e).slice(0, 500), c: centerId });
      });
    return true;
  }

  async handle(centerId: number, u: any) {
    if (u.my_chat_member) return this.onMembership(centerId, u.my_chat_member);
    const cbq = u.callback_query;
    if (cbq) {
      void this.bots.callTelegramApi(centerId, 'answerCallbackQuery', { callback_query_id: cbq.id }).catch(() => undefined);
      const chat = cbq.message?.chat;
      if (!chat) return;
      if (chat.type === 'private') return this.onPrivateCallback(centerId, chat, cbq);
      return this.onGroupCallback(centerId, chat, cbq);
    }
    const msg = u.message || u.edited_message;
    if (!msg?.chat) return;
    if (msg.chat.type === 'private') return this.onPrivate(centerId, msg);
    if (msg.chat.type === 'group' || msg.chat.type === 'supergroup') return this.onGroup(centerId, msg);
  }

  private tg(centerId: number, method: string, params: any) {
    return this.bots.callTelegramApi(centerId, method, params);
  }

  /* ========================================================= private chats */

  private key(centerId: number, chatId: number | string) {
    return `${centerId}:${chatId}`;
  }

  /** The chat row (created on first contact) and who is signed in through it. */
  private async chatRow(centerId: number, chat: any, from?: any) {
    let row = await this.one(`SELECT * FROM telegram_chats WHERE center_id = :c AND chat_id = :id ORDER BY id LIMIT 1`, { c: centerId, id: chat.id });
    const type = chat.type === 'private' ? 'private' : 'group';
    if (!row) {
      row = await this.one(
        `INSERT INTO telegram_chats (center_id, chat_id, first_name, last_name, username, is_active, chat_type, title, created_at)
         VALUES (:c, :id, :f, :l, :u, true, :t, :title, NOW()) RETURNING *`,
        { c: centerId, id: chat.id, f: from?.first_name || '', l: from?.last_name || '', u: from?.username || '', t: type, title: chat.title || null },
      );
    } else if (type === 'private' && from && (from.first_name !== row.first_name || (from.username || '') !== (row.username || ''))) {
      await this.exec(`UPDATE telegram_chats SET first_name = :f, last_name = :l, username = :u, is_active = true WHERE id = :id`, {
        f: from.first_name || '',
        l: from.last_name || '',
        u: from.username || '',
        id: row.id,
      });
    } else if (type === 'group' && chat.title && chat.title !== row.title) {
      await this.exec(`UPDATE telegram_chats SET title = :t, chat_type = 'group' WHERE id = :id`, { t: chat.title, id: row.id });
    }
    return row;
  }

  private async signedIn(centerId: number, row: any): Promise<Who | null> {
    if (row?.teacher_id) {
      const t = await this.one(`SELECT id, first_name, last_name FROM teachers WHERE id = :id AND center_id = :c`, { id: row.teacher_id, c: centerId });
      if (t) return { kind: 'teacher', id: Number(t.id), name: fullName(t), students: [] };
    }
    if (row?.student_id) {
      const s = await this.one(`SELECT id, first_name, last_name FROM students WHERE id = :id AND center_id = :c`, { id: row.student_id, c: centerId });
      if (s) return { kind: 'student', id: Number(s.id), name: fullName(s), students: [{ id: Number(s.id), name: fullName(s) }] };
    }
    if (row?.parent_id) {
      const p = await this.one(`SELECT id, first_name, last_name FROM parents WHERE id = :id`, { id: row.parent_id });
      const kids = await this.q(
        `SELECT s.id, s.first_name, s.last_name FROM parent_students ps JOIN students s ON s.id = ps.student_id
          WHERE ps.parent_id = :p AND s.center_id = :c ORDER BY s.first_name`,
        { p: row.parent_id, c: centerId },
      );
      if (p && kids.length) return { kind: 'parent', id: Number(p.id), name: fullName(p), students: kids.map((k) => ({ id: Number(k.id), name: fullName(k) })) };
    }
    return null;
  }

  /** Saves what the user sent; returns the history row id. */
  private async inbound(centerId: number, msg: any, hide = false) {
    const media =
      (msg.photo && { type: 'photo', file_id: msg.photo[msg.photo.length - 1]?.file_id, name: 'photo.jpg' }) ||
      (msg.document && { type: 'document', file_id: msg.document.file_id, name: msg.document.file_name || 'file' }) ||
      (msg.voice && { type: 'voice', file_id: msg.voice.file_id, name: 'voice.ogg' }) ||
      (msg.video && { type: 'video', file_id: msg.video.file_id, name: msg.video.file_name || 'video.mp4' }) ||
      (msg.audio && { type: 'audio', file_id: msg.audio.file_id, name: msg.audio.file_name || 'audio.mp3' }) ||
      (msg.sticker && { type: 'sticker', file_id: msg.sticker.file_id, name: 'sticker.webp' }) ||
      (msg.contact && { type: 'contact', file_id: null, name: null }) ||
      null;
    const text = hide ? '•••••• (parol)' : msg.text || msg.caption || (msg.contact ? `📱 ${msg.contact.phone_number}` : '');
    const r = await this.one(
      `INSERT INTO telegram_messages (center_id, chat_id, from_bot, text, message_type, file_id, file_name, tg_message_id, sender_name, created_at)
       VALUES (:c, :chat, false, :t, :type, :f, :n, :mid, :s, NOW()) RETURNING id`,
      {
        c: centerId,
        chat: msg.chat.id,
        t: text,
        type: media?.type || 'text',
        f: media?.file_id || null,
        n: media?.name || null,
        mid: msg.message_id || null,
        s: fullName(msg.from) || msg.from?.username || null,
      },
    );
    await this.exec(`UPDATE telegram_chats SET unread = unread + 1, last_message_at = NOW() WHERE center_id = :c AND chat_id = :chat`, {
      c: centerId,
      chat: msg.chat.id,
    });
    return r?.id;
  }

  /** Marks the message just saved as a request to the admins and tells them (once until they open it). */
  private async requestAdmin(centerId: number, row: any, msg: any) {
    const c = centerId;
    const chat = msg.chat.id;
    await this.exec(
      `UPDATE telegram_messages SET support = true WHERE id = (SELECT MAX(id) FROM telegram_messages WHERE center_id = :c AND chat_id = :chat AND from_bot = false AND tg_message_id = :mid)`,
      { c, chat, mid: msg.message_id },
    );
    const before = await this.one(`SELECT MAX(support_unread) AS n FROM telegram_chats WHERE center_id = :c AND chat_id = :chat`, { c, chat });
    await this.exec(
      `UPDATE telegram_chats SET support_unread = support_unread + 1, support_until = NOW() + INTERVAL '24 hours' WHERE center_id = :c AND chat_id = :chat`,
      { c, chat },
    );
    if (Number(before?.n) > 0) return;

    try {
      const who = await this.signedIn(c, row);
      const name = who?.name || fullName(msg.from) || msg.from?.username || 'Telegram foydalanuvchisi';
      const staff = await this.q(`SELECT id, role, permissions FROM admin WHERE center_id = :c`, { c });
      for (const a of staff.filter((x) => canSeeTelegram(x))) {
        await this.exec(
          `INSERT INTO notifications (user_id, center_id, role, title, description, link, is_read, sender_type, "createdAt", "updatedAt")
           VALUES (:u, :c, NULL, :t, :d, :l, false, 'telegram', NOW(), NOW())`,
          {
            u: a.id,
            c,
            t: 'Admin bilan bogʻlanish soʻrovi',
            d: `${who ? KIND_LABEL[who.kind] + ' ' : ''}${name} Telegram botda siz bilan bogʻlanmoqchi.`,
            l: `/telegram-bot?chat=${chat}`,
          },
        );
      }
    } catch (e: any) {
      this.log.warn(`support notification ${c}: ${e?.message || e}`);
    }
  }

  private keyboard(centerId: number, kind: Kind = 'student') {
    if (kind === 'teacher') {
      return {
        keyboard: [
          [{ text: '📱 Ilovani ochish', web_app: { url: this.webUrl(centerId) } }],
          [{ text: BTN.tGroups }, { text: BTN.tToday }],
          [{ text: BTN.admin }, { text: BTN.settings }],
        ],
        resize_keyboard: true,
        is_persistent: true,
      };
    }
    return {
      keyboard: [
        [{ text: '📱 Ilovani ochish', web_app: { url: this.webUrl(centerId) } }],
        [{ text: BTN.groups }, { text: BTN.pay }],
        [{ text: BTN.att }, { text: BTN.mock }],
        [{ text: BTN.admin }, { text: BTN.settings }],
      ],
      resize_keyboard: true,
      is_persistent: true,
    };
  }

  private appButton(centerId: number) {
    return { inline_keyboard: [[{ text: '📱 Ilmify ilovasini ochish', web_app: { url: this.webUrl(centerId) } }]] };
  }

  private async centerName(centerId: number) {
    const c = await this.one(`SELECT name FROM education_centers WHERE id = :c`, { c: centerId });
    return c?.name || 'Ilmify';
  }

  private async askContact(centerId: number, chatId: number, lead = '') {
    const center = await this.centerName(centerId);
    await this.bots.send(
      centerId,
      chatId,
      `${lead ? `${lead}\n\n` : ''}Assalomu alaykum! 👋 <b>${esc(center)}</b> botiga xush kelibsiz.\n\n` +
        `Kirish uchun pastdagi <b>«📱 Raqamni yuborish»</b> tugmasini bosing — ilovaga kiradigan raqamingiz bilan bir xil boʻlishi kerak.\n\n` +
        `<i>Boshqa raqamdan kirsangiz, raqamni yozing (masalan 90 123 45 67), keyin ilova parolini soʻrayman.</i>`,
      { keyboard: [[{ text: '📱 Raqamni yuborish', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true },
    );
  }

  private async home(centerId: number, chatId: number, who: Who, lead = '') {
    const kids = who.kind === 'parent' ? `\n👨‍👩‍👧 Farzandlar: ${who.students.map((s) => esc(s.name)).join(', ')}` : '';
    await this.bots.send(
      centerId,
      chatId,
      `${lead || `Assalomu alaykum, <b>${esc(who.name.split(' ')[0])}</b>!`}${kids}\n👤 ${KIND_LABEL[who.kind]}\n\nQuyidagi tugmalardan birini tanlang yoki savolingizni yozing — administratorga yetkazaman.`,
      this.keyboard(centerId, who.kind),
    );
  }

  private async onPrivate(centerId: number, msg: any) {
    const chatId = msg.chat.id;
    const k = this.key(centerId, chatId);
    const row = await this.chatRow(centerId, msg.chat, msg.from);
    const st = this.states.get(k);
    const text = String(msg.text || '').trim();
    const isPassword = st?.step === 'password' && !!text && !text.startsWith('/');
    const isEdit = st?.step === 'edit' && !!text && !text.startsWith('/');
    const hidden = isPassword || (isEdit && (st as any).field.startsWith('pw'));
    // Is this a request to the admins? Tapping the button opens the conversation, any other menu
    // button or command closes it; what is written in between belongs to it.
    const menu = text.startsWith('/') || (text !== BTN.admin && (Object.values(BTN) as string[]).includes(text));
    // A comment about a teacher is anonymous: it is taken here, before anything is written to the history.
    if (menu) this.surveyBot()?.pause(centerId, chatId);
    else if (!st && row.student_id && this.surveyBot()?.asking(centerId, chatId)) return this.surveyBot()!.onText(centerId, chatId, msg.message_id, msg.text);
    const talking = !!row.support_until && new Date(row.support_until) > new Date();
    const support = !hidden && !isEdit && !menu && !msg.contact && (text === BTN.admin || talking);
    if (menu && talking) {
      await this.exec(`UPDATE telegram_chats SET support_until = NULL WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chatId });
    }

    // Typing the number again while choosing a role starts over.
    await this.inbound(centerId, msg, hidden);
    if (support) await this.requestAdmin(centerId, row, msg);

    // Commands work from any step.
    const cmd = text.match(/^\/(\w+)(?:@\w+)?(?:\s+(.*))?$/)?.[1]?.toLowerCase();
    if (cmd === 'start' || cmd === 'menu') {
      this.states.delete(k);
      const who = await this.signedIn(centerId, row);
      return who ? this.home(centerId, chatId, who) : this.askContact(centerId, chatId);
    }
    if (cmd === 'app') {
      return this.bots.send(centerId, chatId, '📱 Ilovani Telegram ichida ochish uchun tugmani bosing:', this.appButton(centerId));
    }
    if (cmd === 'logout' || cmd === 'chiqish') {
      await this.exec(`UPDATE telegram_chats SET student_id = NULL, parent_id = NULL, teacher_id = NULL WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chatId });
      return this.askContact(centerId, chatId, '👋 Akkauntdan chiqdingiz.');
    }

    if (isPassword) return this.onPassword(centerId, msg, st as Extract<State, { step: 'password' }>);
    if (isEdit) return this.onEdit(centerId, msg, st as Extract<State, { step: 'edit' }>);

    if (msg.contact) return this.onContact(centerId, msg);

    const who = await this.signedIn(centerId, row);
    if (!who) {
      if (/^[+\d][\d\s()-]{7,}$/.test(text)) return this.onTypedPhone(centerId, chatId, text);
      return this.askContact(centerId, chatId);
    }

    if (cmd === 'baholash') {
      if (who.kind === 'student') return this.surveyBot()?.start(centerId, chatId, who.id);
      return this.bots.send(centerId, chatId, 'Ustozlarni faqat oʻquvchilar baholaydi.');
    }
    if (text === BTN.settings || cmd === 'sozlamalar') return this.showSettings(centerId, chatId, who);
    if (who.kind === 'teacher') {
      if (text === BTN.tGroups) return this.teacherGroups(centerId, chatId, who);
      if (text === BTN.tToday) return this.teacherToday(centerId, chatId, who);
    }
    const section = cmd === 'tolovlar' ? BTN.pay : cmd === 'davomat' ? BTN.att : cmd === 'mock' ? BTN.mock : text;
    if (who.kind === 'teacher' && [BTN.groups, BTN.pay, BTN.att, BTN.mock].includes(section)) return this.home(centerId, chatId, who);
    if (section === BTN.groups) return this.showGroups(centerId, chatId, who);
    if (section === BTN.pay) return this.showPayments(centerId, chatId, who);
    if (section === BTN.att) return this.showAttendance(centerId, chatId, who);
    if (section === BTN.mock) return this.showMock(centerId, chatId, who);
    if (section === BTN.admin) {
      return this.bots.send(centerId, chatId, '✉️ Xabaringizni shu yerga yozing (rasm yoki fayl ham boʻladi). Administrator javobi shu chatga keladi.');
    }

    // Anything else is a message to the admins.
    const last = this.acked.get(k) || 0;
    if (Date.now() - last > 30 * 60_000) {
      this.acked.set(k, Date.now());
      await this.bots.send(centerId, chatId, '✅ Xabaringiz administratorga yetkazildi. Javob shu chatga keladi.');
    }
  }

  /** Telegram vouches for a shared contact only when it is the sender's own. */
  private async onContact(centerId: number, msg: any) {
    const chatId = msg.chat.id;
    const c = msg.contact;
    if (!c?.user_id || Number(c.user_id) !== Number(msg.from?.id)) {
      return this.bots.send(centerId, chatId, '⚠️ Faqat <b>oʻz</b> raqamingizni tugma orqali yuboring.', {
        keyboard: [[{ text: '📱 Raqamni yuborish', request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true,
      });
    }
    const found = await this.findAllByPhone(centerId, c.phone_number);
    if (!found.length) {
      return this.bots.send(
        centerId,
        chatId,
        `🔎 <b>${esc(c.phone_number)}</b> raqami markaz roʻyxatida topilmadi.\n\nIlovaga kiradigan raqamingizni yozing yoki administratorga yozing — xabaringiz yetkaziladi.`,
        { remove_keyboard: true },
      );
    }
    if (found.length === 1) return this.signIn(centerId, msg.chat, found[0].kind, found[0].id);
    return this.askRole(centerId, chatId, found, true, c.phone_number);
  }

  private async onTypedPhone(centerId: number, chatId: number, text: string) {
    const found = await this.findAllByPhone(centerId, text);
    if (!found.length) {
      return this.bots.send(centerId, chatId, '🔎 Bu raqam markaz roʻyxatida topilmadi. Raqamni tekshirib qayta yozing yoki «📱 Raqamni yuborish» tugmasini bosing.');
    }
    if (found.length > 1) return this.askRole(centerId, chatId, found, false, text);
    return this.askPassword(centerId, chatId, text, found[0]);
  }

  /** One number, several roles (a teacher who is also a parent): ask which one. */
  private async askRole(centerId: number, chatId: number, options: Match[], viaContact: boolean, phone: string) {
    this.states.set(this.key(centerId, chatId), { step: 'choose', options, viaContact, phone, at: Date.now() });
    return this.bots.send(centerId, chatId, '👤 Bu raqam bir nechta akkauntga tegishli. Qaysi sifatda kirasiz?', {
      inline_keyboard: options.map((o, i) => [{ text: `${KIND_LABEL[o.kind]} · ${o.name}`, callback_data: `as:${i}` }]),
    });
  }

  private async askPassword(centerId: number, chatId: number, phone: string, found: Match) {
    this.states.set(this.key(centerId, chatId), { step: 'password', phone, kind: found.kind, id: found.id, attempts: 0, at: Date.now() });
    return this.bots.send(
      centerId,
      chatId,
      `👤 <b>${esc(found.name)}</b> (${KIND_LABEL[found.kind].toLowerCase()})\n🔐 Ilmify ilovasiga kiradigan <b>parolingizni</b> yozing.\n\n<i>Parolli xabarni keyin oʻchirib qoʻyaman.</i>`,
      { force_reply: true, input_field_placeholder: 'Parol' },
    );
  }

  private async onPassword(centerId: number, msg: any, st: Extract<State, { step: 'password' }>) {
    const chatId = msg.chat.id;
    void this.tg(centerId, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id }).catch(() => undefined);
    const table = st.kind === 'student' ? 'students' : st.kind === 'teacher' ? 'teachers' : 'parents';
    const r = await this.one(`SELECT password FROM ${table} WHERE id = :id`, { id: st.id });
    const ok = r && (await this.family.passwordMatches(String(msg.text).trim(), String(r.password || '')));
    if (ok) {
      this.states.delete(this.key(centerId, chatId));
      return this.signIn(centerId, msg.chat, st.kind, st.id);
    }
    const attempts = st.attempts + 1;
    if (attempts >= MAX_PASSWORD_ATTEMPTS) {
      this.states.delete(this.key(centerId, chatId));
      return this.bots.send(centerId, chatId, '⛔ Parol koʻp marta notoʻgʻri yozildi. Parolni administratordan soʻrang va /start bilan qaytadan boshlang.');
    }
    this.states.set(this.key(centerId, chatId), { ...st, attempts, at: Date.now() });
    return this.bots.send(centerId, chatId, `❌ Parol notoʻgʻri (${attempts}/${MAX_PASSWORD_ATTEMPTS}). Qayta yozing:`, {
      force_reply: true,
      input_field_placeholder: 'Parol',
    });
  }

  /** Everyone in this center with this number: students, teachers, and parents with a child here. */
  private async findAllByPhone(centerId: number, raw: string): Promise<Match[]> {
    const k = phoneKey(raw);
    if (k.length !== 9) return [];
    const digits = `RIGHT(regexp_replace(COALESCE(phone_number, ''), '\\D', '', 'g'), 9) = :k`;
    const out: Match[] = [];
    const s = await this.one(
      `SELECT id, first_name, last_name FROM students WHERE center_id = :c AND ${digits} ORDER BY "isActive" DESC NULLS LAST, id DESC LIMIT 1`,
      { c: centerId, k },
    ).catch(() => null);
    if (s) out.push({ kind: 'student', id: Number(s.id), name: fullName(s) });
    const t = await this.one(`SELECT id, first_name, last_name FROM teachers WHERE center_id = :c AND ${digits} ORDER BY id DESC LIMIT 1`, { c: centerId, k }).catch(() => null);
    if (t) out.push({ kind: 'teacher', id: Number(t.id), name: fullName(t) });
    const p = await this.one(
      `SELECT p.id, p.first_name, p.last_name FROM parents p
        WHERE ${parentPhoneSql('p')}
          AND EXISTS (SELECT 1 FROM parent_students ps JOIN students s ON s.id = ps.student_id WHERE ps.parent_id = p.id AND s.center_id = :c)
        ORDER BY p.id DESC LIMIT 1`,
      { c: centerId, k },
    );
    // A number shared by a child and a parent is the child's: the bot signs in as the student only, with
    // the student's password. (A teacher's number is still asked which role.)
    if (p && !s) out.push({ kind: 'parent', id: Number(p.id), name: fullName(p) });
    return out;
  }

  private async signIn(centerId: number, chat: any, kind: Kind, id: number) {
    this.states.delete(this.key(centerId, chat.id));
    await this.exec(
      `UPDATE telegram_chats SET student_id = :s, parent_id = :p, teacher_id = :t, is_active = true WHERE center_id = :c AND chat_id = :chat`,
      { s: kind === 'student' ? id : null, p: kind === 'parent' ? id : null, t: kind === 'teacher' ? id : null, c: centerId, chat: chat.id },
    );
    const row = await this.one(`SELECT * FROM telegram_chats WHERE center_id = :c AND chat_id = :chat ORDER BY id LIMIT 1`, { c: centerId, chat: chat.id });
    const who = await this.signedIn(centerId, row);
    if (!who) return this.askContact(centerId, chat.id);
    await this.home(
      centerId,
      chat.id,
      who,
      who.kind === 'teacher'
        ? `✅ <b>Xush kelibsiz, ${esc(who.name.split(' ')[0])}!</b>\nGuruhlaringiz va bugungi darslaringizni shu yerdan koʻrasiz.`
        : `✅ <b>Xush kelibsiz, ${esc(who.name.split(' ')[0])}!</b>\nEndi toʻlov cheklari, davomat va mock natijalari shu yerga keladi.`,
    );
    await this.bots.send(centerId, chat.id, '📱 Ilovani Telegram ichida ham ochsa boʻladi:', this.appButton(centerId));
  }

  /* ------------------------------------------------------------ sections */

  /* --------------------------------------------------------------- settings */

  private async showSettings(centerId: number, chatId: number, who: Who) {
    const t = TABLE[who.kind];
    const me = await this.one(`SELECT * FROM ${t} WHERE id = :id`, { id: who.id });
    if (!me) return this.askContact(centerId, chatId);
    const lines = [
      `⚙️ <b>Sozlamalar</b> · ${KIND_LABEL[who.kind]}`,
      '',
      `👤 Ism: <b>${esc(me.first_name || '—')}</b>`,
      `👤 Familiya: <b>${esc(me.last_name || '—')}</b>`,
      `📱 Telefon (login): <b>${esc(me.phone_number || '—')}</b>`,
    ];
    if (who.kind === 'student') {
      lines.push(`🎂 Yosh: <b>${me.age ? esc(me.age) : '—'}</b>`);
      const parents = await this.q(
        `SELECT p.first_name, p.last_name, p.phone_number FROM parent_students ps JOIN parents p ON p.id = ps.parent_id WHERE ps.student_id = :s ORDER BY p.id`,
        { s: who.id },
      );
      lines.push('', `👨‍👩‍👧 Ota-onalar: ${parents.length ? '' : 'qoʻshilmagan'}`, ...parents.map((x) => `   • ${esc(fullName(x))} · ${esc(x.phone_number || '')}`));
    }
    const rows: any[] = [
      [{ text: '✏️ Ism', callback_data: 'set:first' }, { text: '✏️ Familiya', callback_data: 'set:last' }],
    ];
    if (who.kind === 'student') rows.push([{ text: '🎂 Yosh', callback_data: 'set:age' }, { text: '👨‍👩‍👧 Ota-ona qoʻshish', callback_data: 'set:parent' }]);
    rows.push([{ text: '🔐 Parolni almashtirish', callback_data: 'set:pw' }]);
    rows.push([{ text: '🚪 Akkauntdan chiqish', callback_data: 'set:logout' }]);
    await this.bots.send(centerId, chatId, lines.join('\n'), { inline_keyboard: rows });
  }

  private async onSettingsPick(centerId: number, chatId: number, who: Who, what: string) {
    const ask = (field: EditField, text: string, placeholder: string) => {
      this.states.set(this.key(centerId, chatId), { step: 'edit', field, kind: who.kind, id: who.id, at: Date.now() });
      return this.bots.send(centerId, chatId, text, { force_reply: true, input_field_placeholder: placeholder });
    };
    if (what === 'first') return ask('first', '✏️ Yangi <b>ismingizni</b> yozing:', 'Ism');
    if (what === 'last') return ask('last', '✏️ Yangi <b>familiyangizni</b> yozing:', 'Familiya');
    if (what === 'age' && who.kind === 'student') return ask('age', '🎂 <b>Yoshingizni</b> yozing (raqam bilan):', 'Masalan 16');
    if (what === 'parent' && who.kind === 'student') return ask('p_name', '👨‍👩‍👧 Ota-onangizning <b>ismini</b> yozing:', 'Masalan, Dilnoza');
    if (what === 'pw') {
      return ask('pw1', '🔐 <b>Yangi parolni</b> yozing (kamida 6 belgi, boʻshliqsiz).\n<i>Parolli xabarni darhol oʻchirib qoʻyaman.</i>', 'Yangi parol');
    }
    if (what === 'logout') {
      this.states.delete(this.key(centerId, chatId));
      await this.exec(`UPDATE telegram_chats SET student_id = NULL, parent_id = NULL, teacher_id = NULL WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chatId });
      await this.event(centerId, chatId, who, '🚪 Botdagi akkauntdan chiqdi');
      return this.askContact(centerId, chatId, '👋 Akkauntdan chiqdingiz.');
    }
  }

  /** A note in the admins' chat view (and their notifier): what the user changed. */
  private async event(centerId: number, chatId: number, who: Who | null, text: string) {
    await this.exec(
      `INSERT INTO telegram_messages (center_id, chat_id, from_bot, text, message_type, sender_name, created_at) VALUES (:c, :chat, false, :t, 'event', :s, NOW())`,
      { c: centerId, chat: chatId, t: text, s: who?.name || null },
    );
    await this.exec(`UPDATE telegram_chats SET unread = unread + 1, last_message_at = NOW() WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chatId });
  }

  private async onEdit(centerId: number, msg: any, st: Extract<State, { step: 'edit' }>) {
    const chatId = msg.chat.id;
    const k = this.key(centerId, chatId);
    const text = String(msg.text || '').trim();
    const who = await this.signedIn(centerId, await this.chatRow(centerId, msg.chat, msg.from));
    if (!who || who.id !== st.id || who.kind !== st.kind) {
      this.states.delete(k);
      return this.askContact(centerId, chatId);
    }
    const t = TABLE[who.kind];
    const again = (m: string, ph: string) => this.bots.send(centerId, chatId, m, { force_reply: true, input_field_placeholder: ph });

    if (st.field === 'first' || st.field === 'last') {
      if (!/^[\p{L}'ʻʼ‘’ .-]{2,40}$/u.test(text)) return again('⚠️ Faqat harflar, 2–40 belgi. Qayta yozing:', st.field === 'first' ? 'Ism' : 'Familiya');
      const col = st.field === 'first' ? 'first_name' : 'last_name';
      const before = await this.one(`SELECT ${col} AS v FROM ${t} WHERE id = :id`, { id: who.id });
      await this.exec(`UPDATE ${t} SET ${col} = :v, updated_at = NOW() WHERE id = :id`, { v: text, id: who.id }).catch(() =>
        this.exec(`UPDATE ${t} SET ${col} = :v WHERE id = :id`, { v: text, id: who.id }),
      );
      this.states.delete(k);
      await this.event(centerId, chatId, who, `✏️ ${st.field === 'first' ? 'Ismini' : 'Familiyasini'} oʻzgartirdi: ${before?.v || '—'} → ${text}`);
      await this.bots.send(centerId, chatId, `✅ ${st.field === 'first' ? 'Ism' : 'Familiya'} saqlandi: <b>${esc(text)}</b>`);
      return this.showSettings(centerId, chatId, { ...who, name: st.field === 'first' ? `${text} ${who.name.split(' ').slice(1).join(' ')}` : who.name });
    }

    if (st.field === 'age') {
      const n = Number(text);
      if (!Number.isInteger(n) || n < 4 || n > 99) return again('⚠️ Yoshni raqam bilan yozing (4–99):', 'Masalan 16');
      await this.exec(`UPDATE students SET age = :a, updated_at = NOW() WHERE id = :id`, { a: n, id: who.id }).catch(() =>
        this.exec(`UPDATE students SET age = :a WHERE id = :id`, { a: n, id: who.id }),
      );
      this.states.delete(k);
      await this.event(centerId, chatId, who, `🎂 Yoshini kiritdi: ${n}`);
      await this.bots.send(centerId, chatId, `✅ Yosh saqlandi: <b>${n}</b>`);
      return this.showSettings(centerId, chatId, who);
    }

    if (st.field === 'pw1' || st.field === 'pw2') {
      void this.tg(centerId, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id }).catch(() => undefined);
      if (st.field === 'pw1') {
        if (!/^\S{6,32}$/.test(text)) return again('⚠️ Parol kamida 6 belgi va boʻshliqsiz boʻlsin. Qayta yozing:', 'Yangi parol');
        this.states.set(k, { ...st, field: 'pw2', tmp: text, at: Date.now() });
        return again('🔐 Tasdiqlash uchun yangi parolni <b>yana bir bor</b> yozing:', 'Parolni takrorlang');
      }
      if (text !== st.tmp) {
        this.states.set(k, { ...st, field: 'pw1', tmp: undefined, at: Date.now() });
        return again('❌ Parollar mos kelmadi. Yangi parolni qaytadan yozing:', 'Yangi parol');
      }
      await this.exec(`UPDATE ${t} SET password = :p WHERE id = :id`, { p: text, id: who.id });
      this.states.delete(k);
      await this.event(centerId, chatId, who, `🔐 Parolini oʻzgartirdi. Yangi parol: ${text}`);
      return this.bots.send(centerId, chatId, '✅ <b>Parol oʻzgartirildi.</b>\nIlovaga endi yangi parol bilan kirasiz. Parolni hech kimga bermang.');
    }

    if (st.field === 'p_name') {
      if (!/^[\p{L}'ʻʼ‘’ .-]{2,40}$/u.test(text)) return again('⚠️ Ismni harflar bilan yozing:', 'Masalan, Dilnoza');
      this.states.set(k, { ...st, field: 'p_phone', tmp: text, at: Date.now() });
      return again(`📱 <b>${esc(text)}</b>ning telefon raqamini yozing:`, '90 123 45 67');
    }

    if (st.field === 'p_phone') {
      const key = phoneKey(text);
      if (key.length !== 9) return again('⚠️ Raqamni toʻliq yozing: 90 123 45 67', '90 123 45 67');
      const me = await this.one(`SELECT last_name, RIGHT(regexp_replace(COALESCE(phone_number, ''), '\\D', '', 'g'), 9) AS k FROM students WHERE id = :id`, { id: who.id });
      if (me?.k === key) return again('⚠️ Bu sizning oʻz raqamingiz. Ota-onangiz raqamini yozing:', '90 123 45 67');
      let parent = await this.one(
        `SELECT id, first_name, last_name FROM parents WHERE (center_id = :c OR center_id IS NULL) AND ${parentPhoneSql()} ORDER BY id LIMIT 1`,
        { c: centerId, k: key },
      );
      let password: string | null = null;
      if (!parent) {
        password = String(100000 + Math.floor(Math.random() * 900000));
        parent = await this.one(
          `INSERT INTO parents (first_name, last_name, phone_number, password, center_id, created_at, updated_at)
           VALUES (:f, :l, :tel, :pw, :c, NOW(), NOW()) RETURNING id, first_name, last_name`,
          { f: st.tmp || 'Ota-ona', l: me?.last_name || '', tel: `+998${key}`, pw: password, c: centerId },
        );
      }
      const linked = await this.one(`SELECT 1 AS ok FROM parent_students WHERE parent_id = :p AND student_id = :s`, { p: parent!.id, s: who.id });
      if (!linked) await this.exec(`INSERT INTO parent_students (parent_id, student_id, created_at) VALUES (:p, :s, NOW())`, { p: parent!.id, s: who.id });
      this.states.delete(k);
      await this.event(
        centerId,
        chatId,
        who,
        `👨‍👩‍👧 Ota-ona qoʻshdi: ${fullName(parent) || st.tmp}, +998${key}${password ? ` (yangi akkaunt, parol: ${password})` : linked ? ' (avval ham ulangan)' : ' (mavjud akkaunt)'}`,
      );
      await this.bots.send(
        centerId,
        chatId,
        linked
          ? `ℹ️ <b>+998${key}</b> avval ham sizga ulangan.`
          : `✅ <b>${esc(fullName(parent) || st.tmp || '')}</b> ota-ona sifatida qoʻshildi.\n\n` +
              (password
                ? `📲 Ota-onangiz ilovaga <b>Ota-ona</b> boʻlimidan kiradi:\nLogin: <code>+998${key}</code>\nParol: <code>${password}</code>\n\n`
                : '📲 Ota-onangiz ilovaga oʻz paroli bilan kiradi.\n\n') +
              'Bu botga shu raqam bilan kirsa, sizning davomat va toʻlovlaringiz haqida xabar oladi.',
      );
      return this.showSettings(centerId, chatId, who);
    }
  }

  private async teacherGroups(centerId: number, chatId: number, who: Who) {
    const rows = await this.q(
      `SELECT g.id, g.name, r.name AS room,
              (SELECT COUNT(*) FROM group_students gs WHERE gs.group_id = g.id AND gs.left_date IS NULL) AS students,
              (g.teacher_id = :t) AS main
         FROM groups g LEFT JOIN rooms r ON r.id = g.room_id
        WHERE g.center_id = :c AND (g.teacher_id = :t OR g.support_teacher_id = :t) AND g.closed_at IS NULL
        ORDER BY g.name`,
      { c: centerId, t: who.id },
    ).catch(() => []);
    const lines = rows.map((g) => `📚 <b>${esc(g.name)}</b>${g.main ? '' : ' (yordamchi)'}\n   👥 ${Number(g.students) || 0} ta oʻquvchi${g.room ? ` · 🚪 ${esc(g.room)}` : ''}`);
    await this.bots.send(centerId, chatId, `👥 <b>Guruhlarim</b>\n\n${lines.length ? lines.join('\n\n') : 'Sizga hali guruh biriktirilmagan.'}`);
  }

  private async teacherToday(centerId: number, chatId: number, who: Who) {
    const rows = await this.q(
      `SELECT g.name, to_char(COALESCE(l.start_time, l.time), 'HH24:MI') AS at, r.name AS room,
              (SELECT COUNT(*) FROM attendances a WHERE a.lesson_id = l.id) AS marked
         FROM group_lessons l JOIN groups g ON g.id = l.group_id LEFT JOIN rooms r ON r.id = g.room_id
        WHERE g.center_id = :c AND (g.teacher_id = :t OR g.support_teacher_id = :t)
          AND (l.date AT TIME ZONE 'Asia/Tashkent')::date = (NOW() AT TIME ZONE 'Asia/Tashkent')::date
          AND COALESCE(l.day_type, '') <> 'holiday'
        ORDER BY 2`,
      { c: centerId, t: who.id },
    ).catch(() => []);
    const lines = rows.map((l) => `🕒 <b>${esc(l.at || '--:--')}</b> · ${esc(l.name)}${l.room ? ` · ${esc(l.room)}` : ''}\n   ${Number(l.marked) ? '✅ davomat qilingan' : '⏳ davomat qilinmagan'}`);
    await this.bots.send(centerId, chatId, `📅 <b>Bugungi darslar</b>\n\n${lines.length ? lines.join('\n\n') : 'Bugun darsingiz yoʻq.'}`, this.appButton(centerId));
  }

  private async showGroups(centerId: number, chatId: number, who: Who) {
    const blocks: string[] = [];
    for (const s of who.students) {
      const groups: any[] = await this.tgs.getStudentGroups(centerId, s.id).catch(() => []);
      const lines = groups.map(
        (g) =>
          `📚 <b>${esc(g.name)}</b>` +
          (g.teacher_name ? `\n   👨‍🏫 ${esc(g.teacher_name)}${g.teacher_phone ? ` · ${esc(g.teacher_phone)}` : ''}` : '') +
          (g.monthly_price ? `\n   💰 Oylik: ${money(g.monthly_price)}` : ''),
      );
      blocks.push(`${who.kind === 'parent' ? `👤 <b>${esc(s.name)}</b>\n` : ''}${lines.length ? lines.join('\n\n') : 'Hali guruhga biriktirilmagan.'}`);
    }
    await this.bots.send(centerId, chatId, `📚 <b>Guruhlar</b>\n\n${blocks.join('\n\n━━━━━━━━━━\n\n')}`);
  }

  private async showPayments(centerId: number, chatId: number, who: Who) {
    const blocks: string[] = [];
    for (const s of who.students) {
      const d: any = await this.svc('PaymentService')?.getStudentDebts(s.id, centerId).catch(() => null);
      const debts: any[] = d?.debts || [];
      const paid: any[] = (d?.paid_payments || []).slice(0, 4);
      const lines: string[] = [];
      if (who.kind === 'parent') lines.push(`👤 <b>${esc(s.name)}</b>`);
      if (debts.length) {
        lines.push('🔴 <b>Toʻlanmagan</b>');
        for (const x of debts) lines.push(`• ${esc(x.month_name)} ${x.year} · ${esc(x.group_name || '')} — <b>${money(x.amount)}</b>${x.status === 'partial' ? ' (qisman)' : ''}`);
      } else lines.push('✅ Qarzdorlik yoʻq');
      if (paid.length) {
        lines.push('', '🟢 <b>Oxirgi toʻlovlar</b>');
        for (const x of paid) lines.push(`• ${esc(x.month_name)} ${x.year} — ${money(x.amount)}${x.paid_at ? ` · ${esc(String(x.paid_at).slice(0, 10))}` : ''}`);
      }
      blocks.push(lines.join('\n'));
    }
    await this.bots.send(centerId, chatId, `💳 <b>Toʻlovlar</b>\n\n${blocks.join('\n\n━━━━━━━━━━\n\n')}`, this.appButton(centerId));
  }

  private async showAttendance(centerId: number, chatId: number, who: Who) {
    const blocks: string[] = [];
    for (const s of who.students) {
      const rows = await this.q(
        `SELECT a.is_present, a.reason, to_char(l.date AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day, g.name AS group_name
           FROM attendances a JOIN group_lessons l ON l.id = a.lesson_id JOIN groups g ON g.id = l.group_id
          WHERE a.student_id = :s AND l.date >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Tashkent') - INTERVAL '1 month'
          ORDER BY l.date DESC LIMIT 40`,
        { s: s.id },
      );
      const lines: string[] = [];
      if (who.kind === 'parent') lines.push(`👤 <b>${esc(s.name)}</b>`);
      if (!rows.length) lines.push('Hali davomat belgilanmagan.');
      else {
        const present = rows.filter((r) => r.is_present).length;
        lines.push(`✅ Kelgan: <b>${present}</b> · ❌ Kelmagan: <b>${rows.length - present}</b> · ${Math.round((present / rows.length) * 100)}%`, '');
        for (const r of rows.slice(0, 12)) {
          const [, m, d] = String(r.day).split('-').map(Number);
          lines.push(`${r.is_present ? '✅' : '❌'} ${d}-${MONTHS[m - 1]} · ${esc(r.group_name)}${!r.is_present && r.reason ? ` (${esc(r.reason)})` : ''}`);
        }
      }
      blocks.push(lines.join('\n'));
    }
    await this.bots.send(centerId, chatId, `📊 <b>Davomat</b> (oxirgi 2 oy)\n\n${blocks.join('\n\n━━━━━━━━━━\n\n')}`);
  }

  private async showMock(centerId: number, chatId: number, who: Who) {
    const rows = await this.q(
      `SELECT b.id, b.student_id, s.title, to_char(s.starts_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day, s.results_at
         FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id
        WHERE b.student_id IN (:ids) AND b.status <> 'cancelled' AND b.submitted_at IS NOT NULL
        ORDER BY s.starts_at DESC LIMIT 10`,
      { ids: who.students.map((s) => s.id) },
    ).catch(() => []);
    const published = rows.filter((r) => r.results_at && new Date(r.results_at).getTime() <= Date.now());
    if (!published.length) {
      return this.bots.send(centerId, chatId, `🏆 <b>Mock natijalari</b>\n\n${rows.length ? 'Natijalar hali eʼlon qilinmagan. Eʼlon qilinganda shu yerga PDF qilib yuboraman.' : 'Hali mock topshirilmagan.'}`);
    }
    const res = await this.mockResults(published.map((r) => Number(r.id)));
    const lines = published.map((r) => {
      const x = res.get(Number(r.id));
      const kid = who.kind === 'parent' ? ` · ${esc(who.students.find((s) => s.id === Number(r.student_id))?.name || '')}` : '';
      return `🏆 <b>${esc(r.title)}</b>${kid}\n   Umumiy: <b>${band(x?.overall)}</b> · L ${band(x?.listening)} · R ${band(x?.reading)} · W ${band(x?.writing)} · S ${band(x?.speaking)}`;
    });
    await this.bots.send(centerId, chatId, `🏆 <b>Mock natijalari</b>\n\n${lines.join('\n\n')}`, {
      inline_keyboard: published.map((r) => [{ text: `📄 PDF · ${String(r.title).slice(0, 40)}`, callback_data: `mockpdf:${r.id}` }]),
    });
  }

  private async onPrivateCallback(centerId: number, chat: any, cbq: any) {
    const data = String(cbq.data || '');
    if (data.startsWith('as:')) {
      const st = this.states.get(this.key(centerId, chat.id));
      if (!st || st.step !== 'choose') return this.askContact(centerId, chat.id);
      const pick = st.options[Number(data.slice(3))];
      if (!pick) return;
      // A shared contact already proves the number; a typed one still needs the password.
      return st.viaContact ? this.signIn(centerId, chat, pick.kind, pick.id) : this.askPassword(centerId, chat.id, st.phone, pick);
    }
    const row = await this.chatRow(centerId, chat, cbq.from);
    const who = await this.signedIn(centerId, row);
    if (!who) return this.askContact(centerId, chat.id);
    if (data.startsWith('sv:')) {
      if (who.kind === 'student') return this.surveyBot()?.onCallback(centerId, chat.id, who.id, data, cbq.message?.message_id);
      return this.bots.send(centerId, chat.id, 'Ustozlarni faqat oʻquvchilar baholaydi.');
    }
    if (data.startsWith('set:')) return this.onSettingsPick(centerId, chat.id, who, data.slice(4));
    if (data.startsWith('mockpdf:')) {
      const id = Number(data.split(':')[1]);
      const b = await this.one(`SELECT student_id FROM mock_bookings WHERE id = :id`, { id });
      if (!b || !who.students.some((s) => s.id === Number(b.student_id))) return;
      await this.sendMockPdf(centerId, chat.id, id);
    }
  }

  /* ================================================================ groups */

  private async onMembership(centerId: number, upd: any) {
    const chat = upd.chat;
    if (!chat) return;
    const now = upd.new_chat_member?.status;
    const before = upd.old_chat_member?.status;
    if (chat.type === 'private') {
      if (now === 'kicked') await this.exec(`UPDATE telegram_chats SET is_active = false WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chat.id });
      return;
    }
    const inNow = now === 'member' || now === 'administrator';
    const inBefore = before === 'member' || before === 'administrator';
    if (inNow && !inBefore) {
      await this.chatRow(centerId, chat);
      await this.exec(
        `INSERT INTO telegram_class_links (center_id, chat_id, title) VALUES (:c, :chat, :t)
         ON CONFLICT (center_id, chat_id) DO UPDATE SET title = EXCLUDED.title`,
        { c: centerId, chat: chat.id, t: chat.title || '' },
      );
      await this.bots.send(
        centerId,
        chat.id,
        `Assalomu alaykum! 👋 Men <b>${esc(await this.centerName(centerId))}</b> botiman.\n\nBu qanday guruh?`,
        {
          inline_keyboard: [
            [{ text: '🎓 Oʻquv guruhi (sinf)', callback_data: 'cls_pick' }],
            [{ text: '👨‍👩‍👧 Oila guruhi (ota-onalar)', callback_data: 'fam_start' }],
          ],
        },
      );
    } else if (!inNow && inBefore) {
      await this.exec(`DELETE FROM telegram_class_links WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chat.id });
      await this.family.forgetChat(centerId, chat.id);
      await this.exec(`UPDATE telegram_chats SET is_active = false WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chat.id });
    }
  }

  private async onGroupCallback(centerId: number, chat: any, cbq: any) {
    const data = String(cbq.data || '');
    const k = this.key(centerId, chat.id);
    if (data === 'cls_pick') {
      await this.exec(
        `INSERT INTO telegram_class_links (center_id, chat_id, title, kind) VALUES (:c, :chat, :t, 'class')
         ON CONFLICT (center_id, chat_id) DO UPDATE SET kind = 'class', title = EXCLUDED.title`,
        { c: centerId, chat: chat.id, t: chat.title || '' },
      );
      return this.bots.send(
        centerId,
        chat.id,
        `🎓 Yaxshi! Administrator panelda <b>Telegram bot → Guruhlar</b> boʻlimida «${esc(chat.title || 'shu guruh')}»ni oʻquv guruhiga biriktiradi.\n\nShundan keyin har darsdan soʻng davomat va toʻlovlar haqida shu yerga yozib turaman.`,
      );
    }
    if (data === 'fam_start') {
      await this.exec(`UPDATE telegram_class_links SET kind = 'family' WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chat.id });
      return this.famWelcome(centerId, chat.id);
    }
    if (data === 'fam_add') {
      this.famStates.set(k, { step: 'child_phone', at: Date.now() });
      return this.ask(centerId, chat.id, '📱 Qoʻshmoqchi boʻlgan farzandingizning telefon raqamini yozing:');
    }
    if (data === 'fam_list') {
      const kids = await this.family.children(centerId, chat.id);
      return this.bots.send(centerId, chat.id, `👨‍👩‍👧 <b>Ulangan farzandlar</b>\n${this.kidsText(kids)}`, {
        inline_keyboard: [...kids.map((x) => [{ text: `✖️ ${x.name}ni olib tashlash`, callback_data: `fam_rm:${x.id}` }]), [{ text: '➕ Farzand qoʻshish', callback_data: 'fam_add' }]],
      });
    }
    if (data.startsWith('fam_rm:')) {
      const r = await this.family.unlink(centerId, { chat_id: chat.id, student_id: Number(data.split(':')[1]) });
      return this.bots.send(centerId, chat.id, `✅ Olib tashlandi.\n\n👨‍👩‍👧 <b>Ulangan farzandlar</b>\n${this.kidsText((r as any).children || [])}`, this.famMenu());
    }
  }

  private ask(centerId: number, chatId: number, text: string, placeholder = '90 123 45 67') {
    return this.bots.send(centerId, chatId, text, { force_reply: true, input_field_placeholder: placeholder });
  }

  private kidsText(kids: any[]) {
    if (!kids.length) return 'Hali farzand ulanmagan.';
    return kids.map((x, i) => `${i + 1}. <b>${esc(x.name)}</b>${x.groups ? ` — ${esc(x.groups)}` : ''}`).join('\n');
  }

  private famMenu() {
    return { inline_keyboard: [[{ text: '➕ Farzand qoʻshish', callback_data: 'fam_add' }, { text: '👨‍👩‍👧 Farzandlar', callback_data: 'fam_list' }]] };
  }

  private async famWelcome(centerId: number, chatId: number) {
    this.famStates.set(this.key(centerId, chatId), { step: 'phone', at: Date.now() });
    await this.bots.send(
      centerId,
      chatId,
      `👨‍👩‍👧 <b>Oila guruhi</b>\n\nShu guruhga yozib turaman:\n📋 har dars kuni farzandingiz davomati\n📝 uy vazifalari\n💳 toʻlov qabul qilingani (chek)\n🗓 har oy boshida toʻlov eslatmasi`,
    );
    await this.ask(centerId, chatId, '📱 <b>Oʻzingizning</b> yoki <b>farzandingizning</b> telefon raqamini shu xabarga javob qilib yozing.');
  }

  private async onGroup(centerId: number, msg: any) {
    const chatId = msg.chat.id;
    const k = this.key(centerId, chatId);
    await this.chatRow(centerId, msg.chat);
    const text = String(msg.text || '').trim();
    if (!text) return;
    if (/^\/(start|menu|farzandlar)(@\w+)?\b/i.test(text)) {
      this.famStates.delete(k);
      const link = await this.one(`SELECT kind, group_id FROM telegram_class_links WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chatId });
      if (link?.kind === 'class') {
        const g = link.group_id ? await this.one(`SELECT name FROM groups WHERE id = :g`, { g: link.group_id }) : null;
        return this.bots.send(centerId, chatId, g ? `🎓 Bu guruh <b>${esc(g.name)}</b> oʻquv guruhiga ulangan.` : '🎓 Administrator bu guruhni hali oʻquv guruhiga biriktirmagan.');
      }
      const kids = await this.family.children(centerId, chatId);
      if (kids.length) return this.bots.send(centerId, chatId, `👨‍👩‍👧 <b>Ulangan farzandlar</b>\n${this.kidsText(kids)}`, this.famMenu());
      return this.bots.send(centerId, chatId, 'Bu qanday guruh?', {
        inline_keyboard: [[{ text: '🎓 Oʻquv guruhi (sinf)', callback_data: 'cls_pick' }], [{ text: '👨‍👩‍👧 Oila guruhi (ota-onalar)', callback_data: 'fam_start' }]],
      });
    }
    const st = this.famStates.get(k);
    const repliedToBot = !!msg.reply_to_message?.from?.is_bot;
    // With privacy mode off the bot sees all family talk: only answers to its own questions count.
    if (!st || (!repliedToBot && !/^[+\d][\d\s()-]{6,}$/.test(text))) return;
    if (st.step === 'phone' || st.step === 'child_phone') {
      const r: any = await this.family.lookup(centerId, { chat_id: chatId, chat_title: msg.chat.title, phone: text });
      if (r.reason === 'format') return this.ask(centerId, chatId, '⚠️ Raqamni toʻliq yozing: <code>90 123 45 67</code>');
      if (r.found && r.kind === 'parent') {
        this.famStates.delete(k);
        return this.bots.send(centerId, chatId, `✅ <b>${esc(r.parent)}</b>, xush kelibsiz!\n\n👨‍👩‍👧 Farzandlaringiz ulandi:\n${this.kidsText(r.children)}`, this.famMenu());
      }
      if (r.found && r.kind === 'student') {
        this.famStates.set(k, { step: 'password', phone: text, attempts: 0, at: Date.now() });
        return this.ask(centerId, chatId, `👤 Bu raqam <b>${esc(r.first_name)}</b>ga tegishli.\n🔐 Uning ilovaga kiradigan <b>parolini</b> javob qilib yozing.`, 'Parol');
      }
      this.famStates.set(k, { step: 'child_phone', at: Date.now() });
      return this.ask(centerId, chatId, '🔎 Bu raqam topilmadi. <b>Farzandingizning</b> telefon raqamini yozing:');
    }
    if (st.step === 'password') {
      if (!repliedToBot) return;
      void this.tg(centerId, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id }).catch(() => undefined);
      const r: any = await this.family.linkChild(centerId, { chat_id: chatId, chat_title: msg.chat.title, phone: st.phone, password: text });
      if (r.success) {
        this.famStates.delete(k);
        return this.bots.send(centerId, chatId, `✅ <b>${esc(r.child.name)}</b> ulandi!\n\n👨‍👩‍👧 Farzandlar:\n${this.kidsText(r.children)}`, this.famMenu());
      }
      const attempts = (st.attempts || 0) + 1;
      if (attempts >= MAX_PASSWORD_ATTEMPTS) {
        this.famStates.delete(k);
        return this.bots.send(centerId, chatId, '⛔ Parol koʻp marta notoʻgʻri yozildi. /start bilan qaytadan boshlang.');
      }
      this.famStates.set(k, { ...st, attempts, at: Date.now() });
      return this.ask(centerId, chatId, `❌ Parol notoʻgʻri (${attempts}/${MAX_PASSWORD_ATTEMPTS}). Qaytadan yozing:`, 'Parol');
    }
  }

  /* ========================================================= notifications */

  /** Class groups tied to a learning group. */
  private async classChats(groupId: number) {
    return this.q<{ center_id: number; chat_id: string }>(
      `SELECT center_id, chat_id::text AS chat_id FROM telegram_class_links WHERE group_id = :g AND kind = 'class'`,
      { g: groupId },
    );
  }

  /** After attendance is saved: the class group gets who came and who did not (sent again only on change). */
  async classAttendance(lessonId: number) {
    try {
      const lesson = await this.one(
        `SELECT l.id, l.group_id, l.day_type, to_char(l.date AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day,
                to_char(COALESCE(l.start_time, l.time), 'HH24:MI') AS time, g.name AS group_name
           FROM group_lessons l JOIN groups g ON g.id = l.group_id WHERE l.id = :id`,
        { id: lessonId },
      );
      if (!lesson || lesson.day_type === 'holiday') return;
      const chats = await this.classChats(Number(lesson.group_id));
      if (!chats.length) return;
      const marks = await this.q(
        `SELECT a.is_present, a.reason, s.first_name, s.last_name FROM attendances a JOIN students s ON s.id = a.student_id
          WHERE a.lesson_id = :id ORDER BY s.first_name`,
        { id: lessonId },
      );
      if (!marks.length) return;
      const absent = marks.filter((m) => !m.is_present);
      const state = createHash('md5').update(marks.map((m) => `${fullName(m)}:${m.is_present ? 1 : 0}`).join('|')).digest('hex').slice(0, 16);
      const [, mo, d] = String(lesson.day).split('-').map(Number);
      const text =
        `📋 <b>${esc(lesson.group_name)}</b> · ${d}-${MONTHS[mo - 1]}${lesson.time ? ` · ${lesson.time}` : ''}\n\n` +
        `✅ Keldi: <b>${marks.length - absent.length}</b> / ${marks.length}` +
        (absent.length ? `\n❌ Kelmadi:\n${absent.map((m) => `   • ${esc(fullName(m))}${m.reason ? ` (${esc(m.reason)})` : ''}`).join('\n')}` : '\n🎉 Bugun hamma keldi!');
      for (const c of chats) {
        const prev = await this.one(`SELECT state FROM telegram_family_sent WHERE chat_id = :chat AND student_id = 0 AND kind = 'catt' AND ref = :ref`, {
          chat: c.chat_id,
          ref: String(lessonId),
        });
        if (prev?.state === state) continue;
        const ok = await this.bots.sendToChat(Number(c.center_id), Number(c.chat_id), prev ? `✏️ <b>Davomat yangilandi</b>\n${text}` : text);
        if (ok) {
          await this.exec(
            `INSERT INTO telegram_family_sent (chat_id, student_id, kind, ref, state) VALUES (:chat, 0, 'catt', :ref, :st)
             ON CONFLICT (chat_id, student_id, kind, ref) DO UPDATE SET state = EXCLUDED.state, sent_at = NOW()`,
            { chat: c.chat_id, ref: String(lessonId), st: state },
          );
        }
      }
    } catch (e: any) {
      this.log.warn(`classAttendance ${lessonId}: ${e?.message || e}`);
    }
  }

  /** A payment: the class group hears that the student paid (no amounts in a shared group). */
  async classPayment(groupId: number, studentName: string, month: number, year: number, full: boolean) {
    try {
      for (const c of await this.classChats(groupId)) {
        await this.bots.sendToChat(
          Number(c.center_id),
          Number(c.chat_id),
          `💳 <b>${esc(studentName)}</b> — ${MONTHS[month - 1]} ${year} oyi uchun toʻlov ${full ? 'qabul qilindi ✅' : 'qisman qabul qilindi 🟡'}`,
        );
      }
    } catch (e: any) {
      this.log.warn(`classPayment ${groupId}: ${e?.message || e}`);
    }
  }

  /** Private chats signed in as this student or as one of their parents. */
  async privateChatsOf(studentId: number) {
    return this.q<{ center_id: number; chat_id: string }>(
      `SELECT DISTINCT center_id, chat_id::text AS chat_id FROM telegram_chats
        WHERE is_active = true AND COALESCE(chat_type, 'private') = 'private'
          AND (student_id = :s OR parent_id IN (SELECT parent_id FROM parent_students WHERE student_id = :s))`,
      { s: studentId },
    );
  }

  /** A text to the student's and parents' private chats (payment receipts use this). */
  async toPrivate(studentId: number, text: string, skipChatId?: number | string | null) {
    let n = 0;
    for (const c of await this.privateChatsOf(studentId)) {
      if (skipChatId && String(skipChatId) === c.chat_id) continue;
      if (await this.bots.sendToChat(Number(c.center_id), Number(c.chat_id), text)) n++;
    }
    return n;
  }

  /* ============================================================ mock PDF */

  private async mockResults(ids: number[]): Promise<Map<number, any>> {
    if (!ids.length) return new Map();
    const mock = this.svc('MockService');
    return mock ? mock.resultsFor(ids) : new Map();
  }

  /** The result card as a one-page PDF. */
  async mockPdf(bookingId: number): Promise<{ file: Buffer; name: string; title: string; student: string; overall: any } | null> {
    const b = await this.one(
      `SELECT b.id, b.student_id, b.guest_name, b.center_id, s.title, to_char(s.starts_at AT TIME ZONE 'Asia/Tashkent', 'DD.MM.YYYY') AS day,
              st.first_name, st.last_name, ec.name AS center_name
         FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id LEFT JOIN students st ON st.id = b.student_id
         LEFT JOIN education_centers ec ON ec.id = b.center_id WHERE b.id = :id`,
      { id: bookingId },
    );
    if (!b) return null;
    const r = (await this.mockResults([bookingId])).get(bookingId) || {};
    const ws = await this.q(`SELECT task, ta, cc, lr, gra, band FROM mock_writing_scores WHERE booking_id = :id ORDER BY task`, { id: bookingId });
    const sp = await this.one(`SELECT fc, lr, gra, p, band FROM mock_speaking WHERE booking_id = :id`, { id: bookingId });
    const student = b.student_id ? fullName(b) : b.guest_name || '';

    const pdf = new MiniPdf();
    const W = pdf.width;
    pdf.rect(0, 0, W, 150, '#1e3a8a');
    pdf.rect(0, 150, W, 6, '#f59e0b');
    pdf.text(String(b.center_name || 'Ilmify'), 40, 34, { size: 13, bold: true, color: '#bfdbfe' });
    pdf.text('IELTS Mock natijasi', 40, 58, { size: 26, bold: true, color: '#ffffff' });
    pdf.text(`${b.title} · ${b.day}`, 40, 98, { size: 12, color: '#dbeafe' });
    pdf.text(student, 40, 118, { size: 14, bold: true, color: '#ffffff' });

    // Overall band
    pdf.rect(W - 170, 30, 130, 100, '#ffffff');
    pdf.text('Overall', W - 170, 44, { size: 11, color: '#64748b', align: 'center', width: 130 });
    pdf.text(band(r.overall), W - 170, 62, { size: 40, bold: true, color: '#1e3a8a', align: 'center', width: 130 });

    // Four skills
    const skills = [
      ['Listening', r.listening, r.listening_raw !== null && r.listening_raw !== undefined ? `${r.listening_raw}/40` : ''],
      ['Reading', r.reading, r.reading_raw !== null && r.reading_raw !== undefined ? `${r.reading_raw}/40` : ''],
      ['Writing', r.writing, ''],
      ['Speaking', r.speaking, ''],
    ];
    const bw = (W - 80 - 3 * 12) / 4;
    skills.forEach(([label, val, raw], i) => {
      const x = 40 + i * (bw + 12);
      pdf.rect(x, 184, bw, 96, '#f1f5f9');
      pdf.rect(x, 184, bw, 4, '#3b82f6');
      pdf.text(String(label), x, 200, { size: 11, color: '#475569', align: 'center', width: bw });
      pdf.text(band(val), x, 220, { size: 30, bold: true, color: '#0f172a', align: 'center', width: bw });
      if (raw) pdf.text(`${raw} toʻgʻri`, x, 258, { size: 10, color: '#64748b', align: 'center', width: bw });
    });

    let y = 312;
    const table = (title: string, head: string[], rows: string[][]) => {
      pdf.text(title, 40, y, { size: 14, bold: true });
      y += 26;
      const cw = (W - 80) / head.length;
      pdf.rect(40, y - 4, W - 80, 22, '#e2e8f0');
      head.forEach((h, i) => pdf.text(h, 40 + i * cw + 8, y, { size: 10, bold: true, color: '#334155' }));
      y += 24;
      for (const row of rows) {
        row.forEach((c, i) => pdf.text(c, 40 + i * cw + 8, y, { size: 11, bold: i === row.length - 1 }));
        y += 22;
        pdf.line(40, y - 5, W - 40, y - 5);
      }
      y += 14;
    };
    if (ws.length) {
      table(
        'Writing',
        ['Task', 'TA', 'CC', 'LR', 'GRA', 'Band'],
        ws.map((w) => [`Task ${w.task}`, band(w.ta), band(w.cc), band(w.lr), band(w.gra), band(w.band)]),
      );
    }
    if (sp?.band !== null && sp?.band !== undefined) {
      table('Speaking', ['Fluency', 'Lexical', 'Grammar', 'Pronunciation', 'Band'], [[band(sp.fc), band(sp.lr), band(sp.gra), band(sp.p), band(sp.band)]]);
    }

    y += 6;
    pdf.rect(40, y, W - 80, 64, '#eff6ff');
    pdf.paragraph(
      'Bu natija oʻquv markazining IELTS formatidagi mock imtihonidan olingan. Har bir savol va xatolar tahlilini Ilmify ilovasidagi «Imtihonlar» boʻlimida koʻring.',
      56,
      y + 14,
      W - 112,
      { size: 10.5, color: '#1e3a8a' },
    );
    pdf.text('ilmify-edu.uz', 40, 800, { size: 10, color: '#94a3b8' });
    pdf.text(new Date().toLocaleDateString('ru-RU'), W - 140, 800, { size: 10, color: '#94a3b8', align: 'right', width: 100 });

    const safe = student.replace(/[^\p{L}\d]+/gu, '_').replace(/^_|_$/g, '') || 'natija';
    return { file: pdf.toBuffer({ title: `IELTS Mock - ${student}` }), name: `IELTS_mock_${safe}.pdf`, title: b.title, student, overall: r.overall };
  }

  async sendMockPdf(centerId: number, chatId: number | string, bookingId: number) {
    const p = await this.mockPdf(bookingId);
    if (!p) return false;
    return this.bots.sendDocument(
      centerId,
      Number(chatId),
      p.file,
      p.name,
      `🏆 <b>${esc(p.title)}</b>\n👤 ${esc(p.student)}\nUmumiy ball: <b>${band(p.overall)}</b>`,
    );
  }

  /** Results published: the PDF goes to the student's and parents' chats and the family groups. */
  async mockPublished(bookingId: number) {
    try {
      const b = await this.one(`SELECT student_id, center_id FROM mock_bookings WHERE id = :id`, { id: bookingId });
      if (!b?.student_id) return 0;
      const chats = [
        ...(await this.privateChatsOf(Number(b.student_id))),
        ...(await this.q<{ center_id: number; chat_id: string }>(
          `SELECT center_id, chat_id::text AS chat_id FROM telegram_family_links WHERE student_id = :s`,
          { s: b.student_id },
        )),
      ].filter((c) => Number(c.center_id) === Number(b.center_id));
      let n = 0;
      for (const c of chats) if (await this.sendMockPdf(Number(c.center_id), c.chat_id, bookingId)) n++;
      return n;
    } catch (e: any) {
      this.log.warn(`mockPublished ${bookingId}: ${e?.message || e}`);
      return 0;
    }
  }

  /* ======================================================== payment receipt */

  /** One payment's receipt as a PDF — the same receipt the panel shows and prints. */
  async receiptPdf(paymentId: number): Promise<{ file: Buffer; name: string; student: string; amount: number; month: number; year: number; center_id: number; student_id: number } | null> {
    const r = await buildReceipt(this.db, [paymentId]);
    if (!r) return null;
    const { student, amount, month, year, center_id, student_id } = r;
    return { file: receiptPdfOf(r), name: `chek_${r.number}.pdf`, student, amount, month, year, center_id, student_id };
  }

  /** After a payment: the receipt PDF to the student, the parents and the family groups. */
  async sendReceipt(paymentId: number) {
    try {
      const r = await this.receiptPdf(paymentId);
      if (!r) return 0;
      const chats = await this.q<{ center_id: number; chat_id: string }>(
        `SELECT DISTINCT center_id, chat_id::text AS chat_id FROM (
           SELECT center_id, chat_id FROM telegram_family_links WHERE student_id = :s
           UNION SELECT center_id, chat_id FROM telegram_chats
            WHERE is_active = true AND COALESCE(chat_type, 'private') = 'private'
              AND (student_id = :s OR parent_id IN (SELECT parent_id FROM parent_students WHERE student_id = :s))) x
         WHERE center_id = :c`,
        { s: r.student_id, c: r.center_id },
      );
      const caption = `🧾 <b>Toʻlov cheki</b> · ${esc(r.student)}\n${MONTHS[r.month - 1] || r.month} ${r.year} · <b>${money(r.amount)}</b>`;
      let n = 0;
      for (const c of chats) if (await this.bots.sendDocument(r.center_id, Number(c.chat_id), r.file, r.name, caption)) n++;
      return n;
    } catch (e: any) {
      this.log.warn(`receipt ${paymentId}: ${e?.message || e}`);
      return 0;
    }
  }

  /** Drops old half-finished sign-ins. */
  cleanup() {
    const old = Date.now() - 30 * 60_000;
    for (const [k, s] of this.states) if (s.at < old) this.states.delete(k);
    for (const [k, s] of this.famStates) if (s.at < old) this.famStates.delete(k);
    if (this.acked.size > 5000) this.acked.clear();
  }
}
