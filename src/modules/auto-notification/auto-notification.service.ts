import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectConnection, InjectModel } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { Op } from 'sequelize';
import { AutoNotificationConfigModel } from './entities/auto-notification-config.entity';
import { AutoNotificationLogModel } from './entities/auto-notification-log.entity';
import { BotManagerService } from '../telegram-bot/bot-manager.service';
import { NotificationService } from '../notification/notification.service';
import { PaymentService } from '../payments/payment.service';
import { SmsService } from '../sms/sms.service';
import { AuditService } from '../audit/audit.service';
import { SqlService } from '../../common/sql-service';
import { DEFAULT_TEMPLATES, OLD_DEFAULT, render, Stage } from './reminder-text';

const MONTHS = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];
/** How many past months are looked at for unpaid fees. */
const LOOKBACK = 6;

const money = (n: number) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const day = (y: number, m: number, d: number) => Math.floor(Date.UTC(y, m - 1, d) / 86400000);
const dayName = (n: number) => {
  const d = new Date(n * 86400000);
  return `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()].toLowerCase()}`;
};
const stageOf = (days: number): Stage => (days > 0 ? 'overdue' : days === 0 ? 'due' : 'before');
const when = (days: number) => (days === -1 ? 'ertaga' : days === 0 ? 'bugun' : `${-days} kundan keyin`);

/** One unpaid month of one group. */
interface Part {
  groupId: number;
  group: string;
  month: number;
  year: number;
  amount: number;
  /** Days past the due day; negative while it is still ahead. */
  days: number;
  due: number;
}

export interface Debtor {
  student_id: number;
  first_name: string;
  last_name: string;
  phone: string;
  parts: Part[];
  amount: number;
  days: number;
  stage: Stage;
  vars: Record<string, string>;
}

interface Chat {
  chat_id: string;
  student_id: number;
  via: 'student' | 'parent' | 'family';
}

@Injectable()
export class AutoNotificationService extends SqlService implements OnModuleInit {
  private readonly logger = new Logger(AutoNotificationService.name);
  private readonly running = new Set<number>();

  constructor(
    @InjectConnection() db: Sequelize,
    @InjectModel(AutoNotificationConfigModel)
    private configModel: typeof AutoNotificationConfigModel,
    @InjectModel(AutoNotificationLogModel)
    private logModel: typeof AutoNotificationLogModel,
    private botManager: BotManagerService,
    private notificationService: NotificationService,
    private paymentService: PaymentService,
    private smsService: SmsService,
    private auditService: AuditService,
  ) {
    super(db);
  }

  /** Production runs without sequelize sync: the new settings columns are added here. */
  async onModuleInit() {
    for (const column of [
      'due_day INTEGER NOT NULL DEFAULT 1',
      'days_before INTEGER NOT NULL DEFAULT 1',
      'repeat_days INTEGER NOT NULL DEFAULT 1',
      'template_before TEXT',
      'template_due TEXT',
      'to_student BOOLEAN NOT NULL DEFAULT true',
      'to_parents BOOLEAN NOT NULL DEFAULT true',
      'to_family BOOLEAN NOT NULL DEFAULT true',
      'to_class BOOLEAN NOT NULL DEFAULT true',
      'contact_phones VARCHAR(200)',
    ]) {
      try {
        await this.exec(`ALTER TABLE auto_notification_configs ADD COLUMN IF NOT EXISTS ${column}`);
      } catch (e: any) {
        this.logger.warn(`auto notification column: ${e?.message || e}`);
      }
    }
  }

  /** Tashkent is UTC+5 all year. */
  private clock() {
    const t = new Date(Date.now() + 5 * 3600_000);
    return {
      y: t.getUTCFullYear(),
      m: t.getUTCMonth() + 1,
      today: day(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()),
      time: `${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`,
    };
  }

  @Cron('* * * * *', { timeZone: 'Asia/Tashkent' })
  async scheduledNotificationCheck() {
    const { time } = this.clock();
    const configs = await this.configModel.findAll({ where: { enabled: true } });
    for (const config of configs) {
      let times: string[] = [];
      try {
        times = JSON.parse(config.send_times);
      } catch {
        this.logger.warn(`Invalid send_times for center ${config.center_id}`);
      }
      if (!times.includes(time)) continue;
      await this.run(config, false).catch((e) => this.logger.error(`Center ${config.center_id}: ${e.message}`, e.stack));
    }
  }

  async triggerManual(centerId: number) {
    const config = await this.getConfig(centerId);
    const r = await this.run(config, true);
    const message = !r.students
      ? 'Hozir eslatma yuboriladigan qarzdor yoʻq'
      : `${r.students} ta qarzdor: ${r.messages} ta xabar yuborildi${r.noTelegram ? `, ${r.noTelegram} tasi botga ulanmagan` : ''}${r.failed ? `, ${r.failed} ta yetib bormadi` : ''}`;
    return { success: true, message, ...r };
  }

  /* ------------------------------------------------------------ who owes */

  private async contacts(centerId: number, own?: string) {
    const c = await this.one(`SELECT name, phone FROM education_centers WHERE id = :c`, { c: centerId });
    let phones = String(own || '').trim();
    if (!phones) {
      const a = await this.one(`SELECT phone1, phone2 FROM academy_settings WHERE center_id = :c LIMIT 1`, { c: centerId }).catch(() => undefined);
      phones = [a?.phone1, a?.phone2].filter(Boolean).join(', ') || c?.phone || '';
    }
    return { center: String(c?.name || '').trim(), phones: phones || 'oʻquv markazi' };
  }

  /** Active students of the center with an unpaid fee that is due, or becomes due within `days_before`. */
  async debtors(config: AutoNotificationConfigModel): Promise<Debtor[]> {
    const centerId = Number(config.center_id);
    const { y, m, today } = this.clock();
    const dueDay = Number(config.due_day) || 1;
    const before = Number(config.days_before) || 0;

    const groups = await this.q(
      `SELECT g.id, g.name FROM groups g
        WHERE (g.center_id = :c OR g.center_id IS NULL)
          AND (COALESCE(g.monthly_price, 0) > 0 OR EXISTS (SELECT 1 FROM group_students x WHERE x.group_id = g.id AND x.custom_price > 0))`,
      { c: centerId },
    );
    const students = new Map<number, any>(
      (await this.q(`SELECT id, first_name, last_name, phone_number FROM students WHERE center_id = :c AND "isActive" = true`, { c: centerId })).map((s) => [Number(s.id), s]),
    );

    const last = new Date((today + before) * 86400000);
    const months: Array<{ month: number; year: number }> = [];
    for (let d = new Date(Date.UTC(y, m - LOOKBACK, 1)); d <= last; d.setUTCMonth(d.getUTCMonth() + 1)) {
      months.push({ month: d.getUTCMonth() + 1, year: d.getUTCFullYear() });
    }

    const parts = new Map<number, Part[]>();
    for (const g of groups) {
      for (const { month, year } of months) {
        let rows: any[] = [];
        try {
          rows = await this.paymentService.findByGroup(Number(g.id), month, year);
        } catch (e: any) {
          this.logger.warn(`Group ${g.id} ${month}.${year}: ${e.message}`);
        }
        for (const row of rows) {
          const sid = Number(row.student.id);
          if (!students.has(sid) || row.status === 'paid' || !(Number(row.debt) > 0)) continue;
          // Someone who joined after the due day owes from the day they joined.
          const [jy, jm, jd] = String(row.joined_date || '').split('-').map(Number);
          const due = Math.max(day(year, month, dueDay), jy ? day(jy, jm, jd) : 0);
          const days = today - due;
          if (days < -before) continue;
          if (!parts.has(sid)) parts.set(sid, []);
          parts.get(sid)!.push({ groupId: Number(g.id), group: g.name, month, year, amount: Number(row.debt), days, due });
        }
      }
    }

    const { center, phones } = await this.contacts(centerId, config.contact_phones);
    const out: Debtor[] = [];
    for (const [sid, all] of parts) {
      // While something is already due, a fee that is only coming up is not added to the debt.
      const matured = all.filter((p) => p.days >= 0);
      const list = (matured.length ? matured : all).sort((a, b) => a.due - b.due);
      const oldest = list[0];
      const amount = list.reduce((s, p) => s + p.amount, 0);
      const s = students.get(sid);
      const debtor: Debtor = {
        student_id: sid,
        first_name: s.first_name || '',
        last_name: s.last_name || '',
        phone: s.phone_number || '',
        parts: list,
        amount,
        days: oldest.days,
        stage: stageOf(oldest.days),
        vars: {},
      };
      debtor.vars = {
        ism: debtor.first_name,
        familiya: debtor.last_name,
        toliq_ism: `${debtor.first_name} ${debtor.last_name}`.trim(),
        tel: debtor.phone,
        markaz: center,
        guruh: [...new Set(list.map((p) => p.group))].join(', '),
        summa: money(amount),
        kun: String(Math.max(0, oldest.days)),
        muddat: dayName(oldest.due),
        qachon: when(oldest.days),
        oylar: [...new Set(list.map((p) => `${MONTHS[p.month - 1]} ${p.year}`))].join(', '),
        oy: MONTHS[oldest.month - 1],
        admin_tel: phones,
      };
      out.push(debtor);
    }
    return out.sort((a, b) => b.days - a.days || b.amount - a.amount);
  }

  /** The private chats and family groups that hear about these students. */
  private async chats(centerId: number, config: AutoNotificationConfigModel): Promise<Chat[]> {
    const active = `c.center_id = :c AND c.is_active = true AND COALESCE(c.chat_type, 'private') = 'private'`;
    const parts: string[] = [];
    if (config.to_student !== false) parts.push(`SELECT c.chat_id::text AS chat_id, c.student_id, 'student' AS via FROM telegram_chats c WHERE ${active} AND c.student_id IS NOT NULL`);
    if (config.to_parents !== false) {
      parts.push(`SELECT c.chat_id::text, ps.student_id, 'parent' FROM telegram_chats c JOIN parent_students ps ON ps.parent_id = c.parent_id WHERE ${active}`);
    }
    if (config.to_family !== false) parts.push(`SELECT f.chat_id::text, f.student_id, 'family' FROM telegram_family_links f WHERE f.center_id = :c`);
    if (!parts.length) return [];
    return this.q<Chat>(parts.join(' UNION '), { c: centerId });
  }

  private async classChats(centerId: number) {
    return this.q<{ chat_id: string; group_id: number }>(
      `SELECT chat_id::text AS chat_id, group_id FROM telegram_class_links WHERE center_id = :c AND kind = 'class' AND group_id IS NOT NULL`,
      { c: centerId },
    );
  }

  /** For the panel: who would hear from us now, and through which chats. */
  async preview(centerId: number) {
    const config = await this.getConfig(centerId);
    const [debtors, chats, classes, contacts] = await Promise.all([
      this.debtors(config),
      this.chats(centerId, config),
      this.classChats(centerId),
      this.contacts(centerId, config.contact_phones),
    ]);
    const count = (id: number, via: Chat['via']) => chats.filter((c) => Number(c.student_id) === id && c.via === via).length;
    const groupsWithDebt = new Set(debtors.flatMap((d) => d.parts.map((p) => p.groupId)));
    return {
      contacts: contacts.phones,
      center: contacts.center,
      class_chats: config.to_class !== false ? classes.filter((c) => groupsWithDebt.has(Number(c.group_id))).length : 0,
      debtors: debtors.map(({ parts: _parts, ...d }) => ({
        ...d,
        recipients: { student: count(d.student_id, 'student'), parent: count(d.student_id, 'parent'), family: count(d.student_id, 'family') },
      })),
    };
  }

  /* ------------------------------------------------------------- sending */

  private template(config: AutoNotificationConfigModel, stage: Stage) {
    const own = stage === 'before' ? config.template_before : stage === 'due' ? config.template_due : config.message_template;
    return own?.trim() ? own : DEFAULT_TEMPLATES[stage];
  }

  /** `manual` sends to every debtor now; on schedule the day has to fit the reminder rules. */
  private async run(config: AutoNotificationConfigModel, manual: boolean) {
    const centerId = Number(config.center_id);
    if (this.running.has(centerId)) throw new BadRequestException('Xabarlar hozir yuborilmoqda, biroz kuting');
    this.running.add(centerId);
    try {
      return await this.deliver(config, manual);
    } finally {
      this.running.delete(centerId);
    }
  }

  private async deliver(config: AutoNotificationConfigModel, manual: boolean) {
    const centerId = Number(config.center_id);
    const repeat = Number(config.repeat_days) || 1;
    const fits = (days: number) =>
      manual || days === 0 || (days < 0 && -days === Number(config.days_before)) || (days > 0 && (days - 1) % repeat === 0);
    const debtors = (await this.debtors(config)).filter((d) => fits(d.days));
    const result = { students: debtors.length, messages: 0, failed: 0, noTelegram: 0, sms: 0 };
    if (!debtors.length) return result;

    const chats = config.send_telegram ? await this.chats(centerId, config) : [];
    const send = async (chatId: string, text: string) => {
      const ok = await this.botManager.sendToChat(centerId, Number(chatId), text);
      if (ok) result.messages++;
      else result.failed++;
      // Telegram allows about 30 messages a second.
      await new Promise((r) => setTimeout(r, 50));
      return ok;
    };

    for (const d of debtors) {
      const text = render(this.template(config, d.stage), d.vars);
      const own = [...new Set(chats.filter((c) => Number(c.student_id) === d.student_id).map((c) => c.chat_id))];
      let sent = false;
      for (const chatId of own) sent = (await send(chatId, text)) || sent;
      if (config.send_telegram && !own.length) result.noTelegram++;

      let smsSent = false;
      if (config.send_sms && d.phone && d.stage !== 'before') {
        try {
          await this.smsService.sendToStudent(d.student_id, config.sms_template_category || 'debt_reminder', { oy: d.vars.oy, summa: String(Math.round(d.amount)), markaz: d.vars.markaz }, centerId);
          smsSent = true;
          result.sms++;
        } catch (e: any) {
          this.logger.warn(`Center ${centerId}, student ${d.student_id} SMS: ${e.message}`);
        }
      }

      // The app's bell gets one reminder a day, however many times Telegram is sent.
      const already = await this.one(
        `SELECT 1 AS ok FROM auto_notification_logs WHERE center_id = :c AND student_id = :s AND "createdAt" > NOW() - INTERVAL '20 hours' LIMIT 1`,
        { c: centerId, s: d.student_id },
      );
      if (!already) {
        await this.notificationService
          .send({ student_id: d.student_id, center_id: centerId, title: 'Toʻlov eslatmasi', description: text.replace(/<[^>]+>/g, ''), role: 'student', sender_type: 'system' })
          .catch((e) => this.logger.warn(`In-app notification ${d.student_id}: ${e.message}`));
      }

      await this.logModel.create({
        center_id: centerId,
        student_id: d.student_id,
        notification_type: config.notification_type,
        scheduled_time: new Date(),
        telegram_chat_id: own[0] ? Number(own[0]) : null,
        telegram_sent: sent,
        telegram_error: own.length && !sent ? 'Telegram xabarni qabul qilmadi (bot bloklangan boʻlishi mumkin)' : null,
        delivered: sent || smsSent,
        message_text: text,
        sms_sent: smsSent,
      } as any);
    }

    if (config.send_telegram && config.to_class !== false) {
      const { phones } = await this.contacts(centerId, config.contact_phones);
      for (const chat of await this.classChats(centerId)) {
        const lines = debtors.flatMap((d) => {
          const own = d.parts.filter((p) => p.groupId === Number(chat.group_id));
          if (!own.length) return [];
          const days = own[0].days;
          const state = days > 0 ? `${days} kun kechikdi` : `muddat ${when(days)}`;
          return [`• ${d.vars.toliq_ism} — <b>${money(own.reduce((s, p) => s + p.amount, 0))} soʻm</b> (${state})`];
        });
        if (!lines.length) continue;
        const name = debtors.flatMap((d) => d.parts).find((p) => p.groupId === Number(chat.group_id))!.group;
        const safe = (s: string) => s.replace(/&/g, '&amp;').replace(/<(?!\/?b>)/g, '&lt;');
        await send(chat.chat_id, safe(`💳 <b>${name}</b> · toʻlov eslatmasi\n\n${lines.join('\n')}\n\n☎️ Administrator: ${phones}`).slice(0, 4000));
      }
    }

    this.auditService.log({
      action: 'auto_send',
      entity_type: 'auto_notification',
      entity_id: '',
      entity_name: `Center ${centerId}`,
      description: `${result.students} ta qarzdor: ${result.messages} ta Telegram xabar, ${result.sms} ta SMS`,
      admin_id: 0,
      admin_name: manual ? 'Qoʻlda' : 'Cron',
      center_id: centerId,
    });
    return result;
  }

  /* ------------------------------------------------------------ settings */

  async getConfig(centerId: number): Promise<AutoNotificationConfigModel> {
    let config = await this.configModel.findOne({ where: { center_id: centerId } });
    if (!config) {
      config = await this.configModel.create({
        center_id: centerId,
        notification_type: 'payment_reminder',
        enabled: false,
        send_times: JSON.stringify(['09:00']),
        message_template: DEFAULT_TEMPLATES.overdue,
        send_telegram: true,
        send_sms: false,
        sms_template_category: 'debt_reminder',
        timezone: 'Asia/Tashkent',
      } as any);
    }
    if (!config.message_template || config.message_template === OLD_DEFAULT) config.message_template = DEFAULT_TEMPLATES.overdue;
    if (!config.template_before) config.template_before = DEFAULT_TEMPLATES.before;
    if (!config.template_due) config.template_due = DEFAULT_TEMPLATES.due;
    return config;
  }

  /** Only the settings below can be changed; the center never. */
  async updateConfig(centerId: number, body: any): Promise<AutoNotificationConfigModel> {
    const config = await this.getConfig(centerId);
    const data: Record<string, any> = {};
    for (const k of ['enabled', 'send_telegram', 'send_sms', 'to_student', 'to_parents', 'to_family', 'to_class']) {
      if (body?.[k] !== undefined) data[k] = body[k] === true;
    }
    for (const [k, min, max, label] of [['due_day', 1, 28, 'Toʻlov kuni'], ['days_before', 0, 10, 'Oldindan eslatish'], ['repeat_days', 1, 30, 'Takrorlash']] as const) {
      if (body?.[k] === undefined) continue;
      const n = Number(body[k]);
      if (!Number.isInteger(n) || n < min || n > max) throw new BadRequestException(`${label}: ${min} dan ${max} gacha boʻlsin`);
      data[k] = n;
    }
    for (const k of ['message_template', 'template_before', 'template_due']) {
      if (body?.[k] !== undefined) data[k] = String(body[k]).slice(0, 3000);
    }
    if (body?.contact_phones !== undefined) data.contact_phones = String(body.contact_phones).trim().slice(0, 200);
    if (body?.sms_template_category !== undefined) data.sms_template_category = String(body.sms_template_category).slice(0, 100);
    if (body?.send_times !== undefined) {
      const times = Array.isArray(body.send_times) ? body.send_times : [];
      if (times.length > 12 || times.some((t: any) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(t)))) throw new BadRequestException('Vaqt notoʻgʻri');
      data.send_times = JSON.stringify([...new Set(times.map(String))].sort());
    }
    await config.update(data);
    return this.getConfig(centerId);
  }

  async getLogs(centerId: number, page = 1, limit = 50) {
    const lim = Math.min(Math.max(limit, 1), 100);
    const offset = (Math.max(page, 1) - 1) * lim;
    const total = Number((await this.one(`SELECT COUNT(*) AS n FROM auto_notification_logs WHERE center_id = :c AND student_id > 0`, { c: centerId }))?.n) || 0;
    const data = await this.q(
      `SELECT l.id, l.student_id, TRIM(CONCAT_WS(' ', s.first_name, s.last_name)) AS student_name, l.telegram_chat_id, l.telegram_sent,
              l.telegram_error, l.sms_sent, l.message_text, l."createdAt"
         FROM auto_notification_logs l LEFT JOIN students s ON s.id = l.student_id
        WHERE l.center_id = :c AND l.student_id > 0 ORDER BY l.id DESC LIMIT :lim OFFSET :off`,
      { c: centerId, lim, off: offset },
    );
    return { data, total, page, limit: lim };
  }

  async getStats(centerId: number) {
    const r = await this.one(
      `SELECT COUNT(*) AS total,
              COUNT(*) FILTER (WHERE "createdAt" >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Tashkent') AT TIME ZONE 'Asia/Tashkent') AS today,
              COUNT(*) FILTER (WHERE telegram_sent) AS sent,
              COUNT(*) FILTER (WHERE NOT telegram_sent AND telegram_chat_id IS NOT NULL) AS failed,
              COUNT(*) FILTER (WHERE telegram_chat_id IS NULL) AS none
         FROM auto_notification_logs WHERE center_id = :c AND student_id > 0`,
      { c: centerId },
    );
    const last7Days = await this.q(
      `SELECT to_char("createdAt" AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS date, COUNT(*)::int AS count,
              COUNT(*) FILTER (WHERE telegram_sent)::int AS sent
         FROM auto_notification_logs WHERE center_id = :c AND student_id > 0 AND "createdAt" >= NOW() - INTERVAL '7 days'
        GROUP BY 1 ORDER BY 1`,
      { c: centerId },
    );
    return {
      totalLogs: Number(r?.total) || 0,
      todayLogs: Number(r?.today) || 0,
      totalSent: Number(r?.sent) || 0,
      totalFailed: Number(r?.failed) || 0,
      noTelegram: Number(r?.none) || 0,
      last7Days,
    };
  }
}
