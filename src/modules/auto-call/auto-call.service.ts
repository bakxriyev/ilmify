import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService, int, text } from '../../common/sql-service';
import { open, seal } from '../online-payments/secrets';
import { AutoNotificationService } from '../auto-notification/auto-notification.service';

/** Calls are only made between these hours (Tashkent). */
const FIRST_HOUR = 8;
const LAST_HOUR = 21;
const PAUSE_MS = 5000;
const VOICES = ['female', 'male'];
export const DEFAULT_TEXT =
  'Hurmatli {kimga}. {markaz} oʻquv markazidan qoʻngʻiroq qilyapmiz. {toliq_ism}, {guruh} guruhi. ' +
  'Toʻlov {holat}. Toʻlanadigan summa {summa} soʻm. Iltimos, toʻlovni amalga oshiring. Savollar uchun administrator raqami: {admin_tel}.';

interface Target {
  student_id: number;
  student_name: string;
  kind: 'student' | 'parent';
  person_name: string;
  chat_id: string;
  username: string;
  phone: string;
  message: string;
}

@Injectable()
export class AutoCallService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('AutoCall');
  /** Centers whose queue is being worked through right now. */
  private readonly active = new Set<number>();

  constructor(
    @InjectConnection() db: Sequelize,
    private readonly reminders: AutoNotificationService,
  ) {
    super(db);
  }

  async onModuleInit() {
    for (const sql of [
      `CREATE TABLE IF NOT EXISTS auto_call_accounts (
        center_id INTEGER PRIMARY KEY, api_id INTEGER NOT NULL, api_hash TEXT NOT NULL, phone VARCHAR(20) NOT NULL,
        session TEXT, name VARCHAR(160), username VARCHAR(64), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE TABLE IF NOT EXISTS auto_call_settings (
        center_id INTEGER PRIMARY KEY, enabled BOOLEAN NOT NULL DEFAULT false, run_time VARCHAR(5) NOT NULL DEFAULT '10:00',
        min_days INTEGER NOT NULL DEFAULT 1, repeat_days INTEGER NOT NULL DEFAULT 3, to_student BOOLEAN NOT NULL DEFAULT true,
        to_parents BOOLEAN NOT NULL DEFAULT true, parallel INTEGER NOT NULL DEFAULT 1, daily_limit INTEGER NOT NULL DEFAULT 40,
        voice VARCHAR(8) NOT NULL DEFAULT 'female', template TEXT)`,
      `CREATE TABLE IF NOT EXISTS auto_call_jobs (
        id SERIAL PRIMARY KEY, center_id INTEGER NOT NULL, status VARCHAR(10) NOT NULL DEFAULT 'running', source VARCHAR(8) NOT NULL,
        note VARCHAR(300), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ)`,
      `CREATE TABLE IF NOT EXISTS auto_call_items (
        id SERIAL PRIMARY KEY, job_id INTEGER NOT NULL, center_id INTEGER NOT NULL, student_id BIGINT NOT NULL,
        student_name VARCHAR(160), kind VARCHAR(8), person_name VARCHAR(160), chat_id BIGINT, username VARCHAR(64), phone VARCHAR(64),
        message TEXT, status VARCHAR(12) NOT NULL DEFAULT 'queued', detail VARCHAR(300), seconds INTEGER, started_at TIMESTAMPTZ)`,
      `CREATE INDEX IF NOT EXISTS auto_call_items_job ON auto_call_items (job_id, status)`,
      `CREATE INDEX IF NOT EXISTS auto_call_items_center ON auto_call_items (center_id, started_at)`,
      `ALTER TABLE auto_call_items ALTER COLUMN phone TYPE VARCHAR(64)`,
      // A restart drops whatever was in the queue: nothing is dialled behind the admin's back later.
      `UPDATE auto_call_items SET status = 'cancelled' WHERE status IN ('queued', 'calling')`,
      `UPDATE auto_call_jobs SET status = 'stopped', note = 'Server qayta ishga tushdi', finished_at = NOW() WHERE status = 'running'`,
    ]) {
      try {
        await this.exec(sql);
      } catch (e: any) {
        this.log.warn(`schema: ${e?.message || e}`);
      }
    }
  }

  /** Tashkent is UTC+5 all year. */
  private clock() {
    const t = new Date(Date.now() + 5 * 3600_000);
    return { hour: t.getUTCHours(), time: t.toISOString().slice(11, 16) };
  }

  private daytime() {
    const { hour } = this.clock();
    return hour >= FIRST_HOUR && hour < LAST_HOUR;
  }

  /* ------------------------------------------------------------- worker */

  private async worker(path: string, body: any, timeoutMs = 60_000): Promise<any> {
    const secret = process.env.CALLER_SECRET;
    if (!secret) throw new ServiceUnavailableException('Qoʻngʻiroq xizmati serverda sozlanmagan');
    let res: Response;
    try {
      res = await fetch(`${process.env.CALLER_URL || 'http://127.0.0.1:4071'}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-caller-secret': secret },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new ServiceUnavailableException('Qoʻngʻiroq xizmati javob bermayapti');
    }
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new BadRequestException(data?.error || 'Qoʻngʻiroq xizmati xatosi');
    return data;
  }

  /* ------------------------------------------------------------ account */

  private row(centerId: number) {
    return this.one(`SELECT * FROM auto_call_accounts WHERE center_id = :c`, { c: centerId });
  }

  private credentials(a: any) {
    return { api_id: Number(a.api_id), api_hash: open(a.api_hash).v, session: a.session ? open(a.session).v : '' };
  }

  async account(centerId: number) {
    const a = await this.row(centerId);
    return a?.session ? { connected: true, phone: a.phone, name: a.name, username: a.username } : { connected: false, phone: a?.phone || '' };
  }

  async sendCode(centerId: number, body: any) {
    const apiId = int(body?.api_id, 'api_id', 1);
    const apiHash = text(body?.api_hash, 64);
    const phone = `+${String(body?.phone || '').replace(/\D/g, '')}`;
    if (!/^[0-9a-f]{32}$/i.test(apiHash)) throw new BadRequestException('api_hash 32 ta harf-raqamdan iborat boʻladi');
    if (!/^\+\d{9,15}$/.test(phone)) throw new BadRequestException('Telefon raqamini toʻliq yozing (+998…)');
    if ((await this.account(centerId)).connected) throw new BadRequestException('Avval ulangan akkauntni uzing');
    await this.worker('/send-code', { center_id: centerId, api_id: apiId, api_hash: apiHash, phone });
    await this.exec(
      `INSERT INTO auto_call_accounts (center_id, api_id, api_hash, phone) VALUES (:c, :id, :h, :p)
       ON CONFLICT (center_id) DO UPDATE SET api_id = :id, api_hash = :h, phone = :p, session = NULL, updated_at = NOW()`,
      { c: centerId, id: apiId, h: seal({ v: apiHash }), p: phone },
    );
    return { sent: true };
  }

  /** The login code, then the two-step password when the account has one. Neither is stored. */
  async signIn(centerId: number, body: any) {
    const r = await this.worker('/sign-in', { center_id: centerId, code: text(body?.code, 12), password: String(body?.password || '').slice(0, 200) });
    if (r.need_password) return { need_password: true };
    await this.exec(`UPDATE auto_call_accounts SET session = :s, name = :n, username = :u, updated_at = NOW() WHERE center_id = :c`, {
      c: centerId,
      s: seal({ v: r.session }),
      n: String(r.name || '').slice(0, 160),
      u: String(r.username || '').slice(0, 64),
    });
    return this.account(centerId);
  }

  async disconnect(centerId: number) {
    await this.stop(centerId);
    const a = await this.row(centerId);
    if (a?.session) {
      // Even when Telegram cannot be reached, the panel forgets the session.
      await this.worker('/sign-out', { center_id: centerId, ...this.credentials(a) }).catch((e) => this.log.warn(`sign out ${centerId}: ${e?.message}`));
    }
    await this.exec(`DELETE FROM auto_call_accounts WHERE center_id = :c`, { c: centerId });
    return { connected: false };
  }

  /* ----------------------------------------------------------- settings */

  async settings(centerId: number) {
    await this.exec(`INSERT INTO auto_call_settings (center_id) VALUES (:c) ON CONFLICT (center_id) DO NOTHING`, { c: centerId });
    const s = await this.one(`SELECT * FROM auto_call_settings WHERE center_id = :c`, { c: centerId });
    return { ...s, template: s.template || DEFAULT_TEXT };
  }

  async saveSettings(centerId: number, body: any) {
    const s = await this.settings(centerId);
    const bool = (k: string) => (body?.[k] === undefined ? s[k] : body[k] === true);
    const num = (k: string, label: string, min: number, max: number) => (body?.[k] === undefined ? s[k] : int(body[k], label, min, max));
    const runTime = body?.run_time === undefined ? s.run_time : String(body.run_time);
    const [hh] = runTime.split(':').map(Number);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(runTime) || hh < FIRST_HOUR || hh >= LAST_HOUR) {
      throw new BadRequestException(`Qoʻngʻiroq vaqti ${FIRST_HOUR}:00 dan ${LAST_HOUR}:00 gacha boʻlsin`);
    }
    await this.exec(
      `UPDATE auto_call_settings SET enabled = :enabled, run_time = :run_time, min_days = :min_days, repeat_days = :repeat_days,
         to_student = :to_student, to_parents = :to_parents, parallel = :parallel, daily_limit = :daily_limit, voice = :voice, template = :template
       WHERE center_id = :c`,
      {
        c: centerId,
        enabled: bool('enabled'),
        run_time: runTime,
        min_days: num('min_days', 'Kechikkan kun', 0, 90),
        repeat_days: num('repeat_days', 'Takrorlash', 1, 30),
        to_student: bool('to_student'),
        to_parents: bool('to_parents'),
        parallel: num('parallel', 'Bir vaqtda', 1, 3),
        daily_limit: num('daily_limit', 'Kunlik chegara', 1, 200),
        voice: VOICES.includes(body?.voice) ? body.voice : s.voice,
        template: body?.template === undefined ? s.template : text(body.template, 700),
      },
    );
    return this.settings(centerId);
  }

  /* ------------------------------------------------------------ who */

  /** One entry per Telegram chat: a parent of two debtors hears about both in one call. */
  private async targets(centerId: number, s: any): Promise<Target[]> {
    const config = await this.reminders.getConfig(centerId);
    const debtors = (await this.reminders.debtors(config)).filter((d) => d.days >= Number(s.min_days));
    if (!debtors.length) return [];
    const rows = await this.q(
      `SELECT 'student' AS kind, c.chat_id::text AS chat_id, c.username, c.student_id, st.phone_number AS phone,
              TRIM(CONCAT_WS(' ', st.first_name, st.last_name)) AS name
         FROM telegram_chats c JOIN students st ON st.id = c.student_id
        WHERE :st AND c.center_id = :c AND c.is_active = true AND COALESCE(c.chat_type, 'private') = 'private'
       UNION
       SELECT 'parent', c.chat_id::text, c.username, ps.student_id, CONCAT_WS(',', p.phone_number, p.phone_number2), TRIM(CONCAT_WS(' ', p.first_name, p.last_name))
         FROM telegram_chats c JOIN parents p ON p.id = c.parent_id JOIN parent_students ps ON ps.parent_id = p.id
        WHERE :pa AND c.center_id = :c AND c.is_active = true AND COALESCE(c.chat_type, 'private') = 'private'`,
      { c: centerId, st: !!s.to_student, pa: !!s.to_parents },
    );
    const byChat = new Map<string, Target>();
    for (const d of debtors) {
      for (const r of rows.filter((x) => Number(x.student_id) === d.student_id)) {
        const message = this.say(s.template, {
          ...d.vars,
          summa: String(Math.round(d.amount)),
          kimga: r.kind === 'parent' ? 'ota-ona' : d.vars.toliq_ism,
          holat: d.days > 0 ? `${d.days} kun kechikdi` : d.days === 0 ? 'kuni bugun' : `muddati ${d.vars.qachon}`,
        });
        const known = byChat.get(r.chat_id);
        if (known) {
          if (!known.message.includes(message)) known.message = `${known.message} ${message}`.slice(0, 1500);
          continue;
        }
        byChat.set(r.chat_id, {
          student_id: d.student_id,
          student_name: d.vars.toliq_ism,
          kind: r.kind,
          person_name: r.name || d.vars.toliq_ism,
          chat_id: r.chat_id,
          username: r.username || '',
          phone: r.phone || '',
          message,
        });
      }
    }
    return [...byChat.values()];
  }

  private say(template: string, vars: Record<string, string>) {
    return (template || DEFAULT_TEXT).replace(/<[^>]*>/g, '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)).slice(0, 700);
  }

  async preview(centerId: number) {
    const s = await this.settings(centerId);
    const list = await this.targets(centerId, s);
    return { total: list.length, targets: list.map(({ chat_id: _chat, username: _user, ...t }) => t) };
  }

  /* ------------------------------------------------------------ one person */

  /**
   * The student and their parents, one entry per phone number. The admin picks among these; a
   * number is never taken from the request. No bot connection is needed: Telegram finds by phone.
   */
  async person(centerId: number, studentId: number) {
    const st = await this.one(
      `SELECT id, first_name, last_name, phone_number FROM students WHERE id = :id AND center_id = :c`,
      { id: studentId, c: centerId },
    );
    if (!st) throw new NotFoundException('Oʻquvchi topilmadi');
    const studentName = `${st.first_name || ''} ${st.last_name || ''}`.trim();
    const parents = await this.q(
      `SELECT p.id, TRIM(CONCAT_WS(' ', p.first_name, p.last_name)) AS name, p.phone_number, p.phone_number2
         FROM parent_students ps JOIN parents p ON p.id = ps.parent_id WHERE ps.student_id = :id ORDER BY p.id`,
      { id: studentId },
    );
    const chats = await this.q(
      `SELECT student_id, parent_id, chat_id::text AS chat_id, username FROM telegram_chats
        WHERE center_id = :c AND is_active = true AND COALESCE(chat_type, 'private') = 'private'
          AND (student_id = :id OR parent_id IN (SELECT parent_id FROM parent_students WHERE student_id = :id))`,
      { c: centerId, id: studentId },
    );

    const settings = await this.settings(centerId);
    const config = await this.reminders.getConfig(centerId);
    const debtor = (await this.reminders.debtors(config)).find((d) => d.student_id === Number(st.id));
    const { center, phones } = await this.reminders.contacts(centerId, config.contact_phones);
    const text = (kind: 'student' | 'parent') => {
      const kimga = kind === 'parent' ? 'ota-ona' : studentName;
      if (!debtor) {
        const admin = /\d/.test(phones) ? phones : ''; // the fallback words are not a number
        return `Hurmatli ${kimga}. ${center} oʻquv markazidan qoʻngʻiroq qilyapmiz. ${studentName} boʻyicha.${admin ? ` Iltimos, administrator bilan bogʻlaning: ${admin}.` : ' Iltimos, markazga bogʻlaning.'}`;
      }
      return this.say(settings.template, {
        ...debtor.vars,
        summa: String(Math.round(debtor.amount)),
        kimga,
        holat: debtor.days > 0 ? `${debtor.days} kun kechikdi` : debtor.days === 0 ? 'kuni bugun' : `muddati ${debtor.vars.qachon}`,
      });
    };

    const people: Array<{ key: string; kind: 'student' | 'parent'; name: string; phone: string; message: string; chat_id?: string; username?: string }> = [];
    if (st.phone_number) {
      const chat = chats.find((x) => Number(x.student_id) === Number(st.id));
      people.push({ key: 'student', kind: 'student', name: studentName, phone: st.phone_number, message: text('student'), chat_id: chat?.chat_id, username: chat?.username });
    }
    for (const p of parents) {
      const numbers = [p.phone_number, p.phone_number2].filter(Boolean);
      // With two numbers the bot chat may belong to either, so it is only used when there is one.
      const chat = numbers.length === 1 ? chats.find((x) => Number(x.parent_id) === Number(p.id)) : undefined;
      numbers.forEach((phone, i) =>
        people.push({ key: `parent:${p.id}:${i}`, kind: 'parent', name: p.name || 'Ota-ona', phone, message: text('parent'), chat_id: chat?.chat_id, username: chat?.username }),
      );
    }
    return {
      student_id: Number(st.id),
      student_name: studentName,
      connected: (await this.account(centerId)).connected,
      people,
    };
  }

  async callOne(centerId: number, body: any) {
    if (!this.daytime()) throw new BadRequestException(`Qoʻngʻiroqlar faqat ${FIRST_HOUR}:00 – ${LAST_HOUR}:00 oraligʻida qilinadi`);
    if (!(await this.account(centerId)).connected) throw new BadRequestException('Avval Telegram akkauntni ulang');
    if (this.active.has(centerId)) throw new BadRequestException('Hozir qoʻngʻiroq ketmoqda, tugashini kuting yoki toʻxtating');
    this.active.add(centerId);
    try {
      const found = await this.person(centerId, int(body?.student_id, 'student_id', 1));
      const target = found.people.find((p) => p.key === String(body?.key || ''));
      if (!target) throw new BadRequestException('Kimga qoʻngʻiroq qilishni tanlang');
      const message = String(body?.message ?? target.message).replace(/<[^>]*>/g, '').trim().slice(0, 700);
      if (!message) throw new BadRequestException('Aytiladigan matnni yozing');
      const s = await this.settings(centerId);
      if (Number(s.daily_limit) <= (await this.usedToday(centerId))) throw new BadRequestException('Bugungi qoʻngʻiroqlar chegarasiga yetildi');
      const job = await this.one(`INSERT INTO auto_call_jobs (center_id, source, note) VALUES (:c, 'manual', NULL) RETURNING id`, { c: centerId });
      await this.exec(
        `INSERT INTO auto_call_items (job_id, center_id, student_id, student_name, kind, person_name, chat_id, username, phone, message)
         VALUES (:j, :c, :sid, :sname, :kind, :name, :chat, :username, :phone, :message)`,
        {
          j: job.id,
          c: centerId,
          sid: found.student_id,
          sname: found.student_name,
          kind: target.kind,
          name: target.name,
          chat: target.chat_id || null,
          username: target.username || '',
          phone: target.phone,
          message,
        },
      );
      void this.work(centerId, Number(job.id), s).catch((e) => this.log.error(`job ${job.id}: ${e?.message || e}`));
      return { job_id: Number(job.id) };
    } catch (e) {
      this.active.delete(centerId);
      throw e;
    }
  }

  /* ------------------------------------------------------------ queue */

  private async usedToday(centerId: number) {
    const r = await this.one(
      `SELECT COUNT(*) AS n FROM auto_call_items WHERE center_id = :c
        AND started_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Tashkent') AT TIME ZONE 'Asia/Tashkent'`,
      { c: centerId },
    );
    return Number(r?.n) || 0;
  }

  async start(centerId: number, source: 'manual' | 'auto' = 'manual') {
    if (!this.daytime()) throw new BadRequestException(`Qoʻngʻiroqlar faqat ${FIRST_HOUR}:00 – ${LAST_HOUR}:00 oraligʻida qilinadi`);
    if (!(await this.account(centerId)).connected) throw new BadRequestException('Avval Telegram akkauntni ulang');
    if (this.active.has(centerId)) throw new BadRequestException('Qoʻngʻiroqlar allaqachon ketmoqda');
    this.active.add(centerId);
    try {
      const s = await this.settings(centerId);
      let list = await this.targets(centerId, s);
      // On schedule, someone who already answered within `repeat_days` is left alone.
      if (source === 'auto') {
        const recent = await this.q(
          `SELECT DISTINCT chat_id::text AS chat_id FROM auto_call_items
            WHERE center_id = :c AND status = 'answered' AND started_at > NOW() - make_interval(days => :d) + INTERVAL '2 hours'`,
          { c: centerId, d: Number(s.repeat_days) },
        );
        const skip = new Set(recent.map((r) => r.chat_id));
        list = list.filter((t) => !skip.has(t.chat_id));
      }
      const left = Number(s.daily_limit) - (await this.usedToday(centerId));
      if (!list.length) throw new BadRequestException('Qoʻngʻiroq qilinadigan qarzdor yoʻq (botga ulanganlar orasida)');
      if (left <= 0) throw new BadRequestException('Bugungi qoʻngʻiroqlar chegarasiga yetildi');
      const job = await this.one(`INSERT INTO auto_call_jobs (center_id, source, note) VALUES (:c, :s, :n) RETURNING id`, {
        c: centerId,
        s: source,
        n: list.length > left ? `Kunlik chegara sabab ${list.length - left} tasi qoldi` : null,
      });
      for (const t of list.slice(0, left)) {
        await this.exec(
          `INSERT INTO auto_call_items (job_id, center_id, student_id, student_name, kind, person_name, chat_id, username, phone, message)
           VALUES (:j, :c, :student_id, :student_name, :kind, :person_name, :chat_id, :username, :phone, :message)`,
          { j: job.id, c: centerId, ...t },
        );
      }
      void this.work(centerId, Number(job.id), s).catch((e) => this.log.error(`job ${job.id}: ${e?.message || e}`));
      return { job_id: Number(job.id), total: Math.min(list.length, left) };
    } catch (e) {
      this.active.delete(centerId);
      throw e;
    }
  }

  private async work(centerId: number, jobId: number, s: any) {
    const finish = async (status: 'done' | 'stopped', note?: string) => {
      await this.exec(`UPDATE auto_call_items SET status = 'cancelled' WHERE job_id = :j AND status = 'queued'`, { j: jobId });
      await this.exec(
        `UPDATE auto_call_jobs SET status = :s, note = COALESCE(:n, note), finished_at = NOW() WHERE id = :j AND status = 'running'`,
        { j: jobId, s: status, n: note || null },
      );
    };
    const line = async () => {
      for (;;) {
        const job = await this.one(`SELECT status FROM auto_call_jobs WHERE id = :j`, { j: jobId });
        if (job?.status !== 'running') return;
        if (!this.daytime()) return finish('stopped', 'Kechki vaqt boʻldi, qoʻngʻiroqlar toʻxtatildi');
        const account = await this.row(centerId);
        if (!account?.session) return finish('stopped', 'Akkaunt uzilgan');
        // RETURNING through a CTE: two lines never take the same person.
        const item = await this.one(
          `WITH next AS (
             UPDATE auto_call_items SET status = 'calling', started_at = NOW()
              WHERE id = (SELECT id FROM auto_call_items WHERE job_id = :j AND status = 'queued' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
              RETURNING *)
           SELECT * FROM next`,
          { j: jobId },
        );
        if (!item) return;
        let result: any;
        try {
          result = await this.worker(
            '/call',
            {
              center_id: centerId,
              ...this.credentials(account),
              voice: s.voice,
              text: item.message,
              person: { chat_id: String(item.chat_id || 0), username: item.username, phone: item.phone, name: item.person_name },
            },
            280_000,
          );
        } catch (e: any) {
          result = { status: 'unavailable', detail: e?.message || 'Xizmat javob bermadi' };
        }
        await this.exec(`UPDATE auto_call_items SET status = :s, detail = :d, seconds = :sec WHERE id = :id`, {
          id: item.id,
          s: result.status === 'unavailable' ? 'failed' : String(result.status).slice(0, 12),
          d: result.detail ? String(result.detail).slice(0, 300) : null,
          sec: Number(result.seconds) || null,
        });
        // Going on after these would fail every time, or get the account banned.
        if (['flood', 'signed_out', 'unavailable'].includes(result.status)) return finish('stopped', result.detail);
        // The pause spaces out dialling; after the last one there is nothing to wait for.
        const more = await this.one(`SELECT 1 AS ok FROM auto_call_items WHERE job_id = :j AND status = 'queued' LIMIT 1`, { j: jobId });
        if (!more) return;
        await new Promise((r) => setTimeout(r, PAUSE_MS));
      }
    };
    try {
      await Promise.all(Array.from({ length: Number(s.parallel) || 1 }, () => line()));
      await finish('done');
    } finally {
      this.active.delete(centerId);
    }
  }

  /** Stops dialling; a call already in progress is let to finish. */
  async stop(centerId: number) {
    await this.exec(`UPDATE auto_call_items SET status = 'cancelled' WHERE center_id = :c AND status = 'queued'`, { c: centerId });
    await this.exec(`UPDATE auto_call_jobs SET status = 'stopped', note = 'Administrator toʻxtatdi', finished_at = NOW() WHERE center_id = :c AND status = 'running'`, { c: centerId });
    return { ok: true };
  }

  async jobs(centerId: number) {
    return this.q(
      `SELECT j.id, j.status, j.source, j.note, j.created_at, COUNT(i.id)::int AS total,
              COUNT(i.id) FILTER (WHERE i.status = 'answered')::int AS answered,
              COUNT(i.id) FILTER (WHERE i.status IN ('queued', 'calling'))::int AS waiting,
              COUNT(i.id) FILTER (WHERE i.status NOT IN ('answered', 'queued', 'calling', 'cancelled'))::int AS missed
         FROM auto_call_jobs j LEFT JOIN auto_call_items i ON i.job_id = j.id
        WHERE j.center_id = :c GROUP BY j.id ORDER BY j.id DESC LIMIT 20`,
      { c: centerId },
    );
  }

  async items(centerId: number, jobId: number) {
    return this.q(
      `SELECT id, student_name, kind, person_name, phone, status, detail, seconds, message, started_at
         FROM auto_call_items WHERE center_id = :c AND job_id = :j ORDER BY id`,
      { c: centerId, j: jobId },
    );
  }

  @Cron('* * * * *', { timeZone: 'Asia/Tashkent' })
  async scheduled() {
    const { time } = this.clock();
    const due = await this.q(`SELECT center_id FROM auto_call_settings WHERE enabled = true AND run_time = :t`, { t: time }).catch(() => []);
    for (const { center_id } of due) {
      await this.start(Number(center_id), 'auto').catch((e) => this.log.warn(`center ${center_id}: ${e?.message || e}`));
    }
  }
}
