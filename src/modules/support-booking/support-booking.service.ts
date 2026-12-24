import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectConnection } from '@nestjs/sequelize';
import { Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService, int, text } from '../../common/sql-service';
import { scopedBranchId } from '../../common/tenant-context';
import { NoticeService } from '../push/notice.service';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS support_settings (
  center_id BIGINT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  days_ahead SMALLINT NOT NULL DEFAULT 7,
  notice_minutes SMALLINT NOT NULL DEFAULT 30,
  remind_minutes SMALLINT NOT NULL DEFAULT 30,
  max_active SMALLINT NOT NULL DEFAULT 2,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS support_rules (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  teacher_id BIGINT NOT NULL,
  days SMALLINT[] NOT NULL,
  start_min SMALLINT NOT NULL,
  end_min SMALLINT NOT NULL,
  slot_minutes SMALLINT NOT NULL,
  capacity SMALLINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (start_min >= 0 AND end_min <= 1440 AND start_min < end_min AND slot_minutes > 0 AND capacity > 0)
);
CREATE INDEX IF NOT EXISTS support_rules_teacher ON support_rules (teacher_id);
CREATE INDEX IF NOT EXISTS support_rules_center ON support_rules (center_id);
CREATE TABLE IF NOT EXISTS support_days_off (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  teacher_id BIGINT,
  day DATE NOT NULL,
  reason VARCHAR(200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS support_days_off_day ON support_days_off (center_id, COALESCE(teacher_id, 0), day);
CREATE TABLE IF NOT EXISTS support_bookings (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  teacher_id BIGINT NOT NULL,
  student_id BIGINT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  topic VARCHAR(300),
  status VARCHAR(10) NOT NULL DEFAULT 'pending',
  reason VARCHAR(300),
  closed_by VARCHAR(10),
  reminded BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS support_bookings_once ON support_bookings (teacher_id, student_id, starts_at) WHERE status IN ('pending', 'accepted');
CREATE INDEX IF NOT EXISTS support_bookings_teacher ON support_bookings (teacher_id, starts_at);
CREATE INDEX IF NOT EXISTS support_bookings_student ON support_bookings (student_id, starts_at);
CREATE INDEX IF NOT EXISTS support_bookings_center ON support_bookings (center_id, starts_at);
`;

export type BookingStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired' | 'done' | 'missed';
const LIVE = `('pending', 'accepted')`;
const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const DAY = 86_400_000;
const MIN = 60_000;
const TZ = 5 * 3_600_000; // Tashkent, no daylight saving

interface Rule { id: number; teacher_id: number; days: number[]; start_min: number; end_min: number; slot_minutes: number; capacity: number }
interface Slot { at: number; end: number; capacity: number }
export interface Settings { enabled: boolean; days_ahead: number; notice_minutes: number; remind_minutes: number; max_active: number }

/** Calendar day in Tashkent. */
const dayOf = (ms: number) => new Date(ms + TZ).toISOString().slice(0, 10);
const midnight = (day: string) => Date.parse(`${day}T00:00:00Z`) - TZ;
const clock = (ms: number) => new Date(ms + TZ).toISOString().slice(11, 16);
/** 1 = Monday … 7 = Sunday. */
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const when = (from: number, to: number) => `${Number(dayOf(from).slice(8))}-${MONTHS[Number(dayOf(from).slice(5, 7)) - 1]}, ${clock(from)}–${clock(to)}`;
const full = (r: any) => [r.first_name, r.last_name].filter((x: any) => x && x !== '-').join(' ');

function minutes(v: unknown, name: string): number {
  const m = /^([01]?\d|2[0-4]):([0-5]\d)$/.exec(String(v ?? '').trim());
  const n = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  if (!Number.isInteger(n) || n > 1440) throw new BadRequestException(`${name} noto‘g‘ri. Masalan: 14:00`);
  return n;
}

/**
 * Time with a support teacher. The admin writes when each one is free, how long a slot is and how many
 * students fit in it; students book a free slot; the teacher accepts or refuses.
 *
 * A request holds its place while the teacher has not answered, so a slot never gets more students than fit.
 */
@Injectable()
export class SupportBookingService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('SupportBooking');
  private ticking = false;

  constructor(@InjectConnection() db: Sequelize, private readonly notices: NoticeService) {
    super(db);
  }

  async onModuleInit() {
    try {
      await this.db.transaction(async (transaction) => {
        await this.db.query(`SELECT pg_advisory_xact_lock(hashtext('ilmify.support-booking.schema'))`, { transaction });
        await this.db.query(SCHEMA, { transaction });
      });
    } catch (e: any) {
      this.log.error(`schema: ${e?.message || e}`);
    }
  }

  /* ----------------------------------------------------------------- slots */

  async settings(center: number): Promise<Settings> {
    const r = await this.one(`SELECT enabled, days_ahead::int, notice_minutes::int, remind_minutes::int, max_active::int FROM support_settings WHERE center_id = :c`, { c: center });
    return (r as Settings) ?? { enabled: false, days_ahead: 7, notice_minutes: 30, remind_minutes: 30, max_active: 2 };
  }

  private rules(center: number, teacher?: number, t?: Transaction): Promise<Rule[]> {
    return this.q<Rule>(
      `SELECT id::int AS id, teacher_id::int AS teacher_id, days::int[] AS days, start_min::int, end_min::int, slot_minutes::int, capacity::int
         FROM support_rules WHERE center_id = :c ${teacher ? 'AND teacher_id = :t' : ''} ORDER BY teacher_id, start_min, id`,
      { c: center, t: teacher ?? 0 },
      t,
    );
  }

  /** `${teacher}|${day}`, or `0|${day}` when the whole center is closed. */
  private async offDays(center: number, t?: Transaction) {
    const rows = await this.q(`SELECT COALESCE(teacher_id, 0)::int AS t, to_char(day, 'YYYY-MM-DD') AS d FROM support_days_off WHERE center_id = :c AND day >= CURRENT_DATE - 1`, { c: center }, t);
    return new Set(rows.map((r) => `${r.t}|${r.d}`));
  }

  private slotsOf(rules: Rule[], teacher: number, day: string, off: Set<string>): Slot[] {
    if (off.has(`0|${day}`) || off.has(`${teacher}|${day}`)) return [];
    const zero = midnight(day);
    const wd = weekday(day);
    const out: Slot[] = [];
    for (const r of rules) {
      if (r.teacher_id !== teacher || !r.days.includes(wd)) continue;
      for (let m = r.start_min; m + r.slot_minutes <= r.end_min; m += r.slot_minutes) out.push({ at: zero + m * MIN, end: zero + (m + r.slot_minutes) * MIN, capacity: r.capacity });
    }
    return out.sort((a, b) => a.at - b.at);
  }

  private days(n: number, from = Date.now()) {
    return Array.from({ length: n }, (_, i) => dayOf(from + i * DAY));
  }

  /** Whether the section is shown: students while it is on, teachers who have hours or bookings. */
  async availableTo(req: any): Promise<boolean> {
    const { kind, id, centerId } = this.who(req);
    try {
      if (!centerId || (kind !== 'student' && kind !== 'teacher') || !(await this.settings(centerId)).enabled) return false;
      if (kind === 'student') return !!(await this.one(`SELECT 1 AS ok FROM support_rules WHERE center_id = :c LIMIT 1`, { c: centerId }));
      return !!(await this.one(
        `SELECT 1 AS ok WHERE EXISTS (SELECT 1 FROM support_rules WHERE teacher_id = :t) OR EXISTS (SELECT 1 FROM support_bookings WHERE teacher_id = :t)
            OR EXISTS (SELECT 1 FROM teachers WHERE id = :t AND teacher_type::text = 'SUPPORT')`,
        { t: id },
      ));
    } catch {
      return false;
    }
  }

  /* --------------------------------------------------------------- student */

  private student(req: any) {
    const { kind, id, centerId } = this.who(req);
    if (kind !== 'student' || !centerId) throw new ForbiddenException('Faqat o‘quvchilar uchun');
    return { s: id, c: centerId };
  }

  async forStudent(req: any) {
    const { s, c } = this.student(req);
    const set = await this.settings(c);
    if (!set.enabled) return { enabled: false };
    const days = this.days(set.days_ahead);
    const from = midnight(days[0]);
    const to = midnight(days[days.length - 1]) + DAY;
    const [rules, off, busy, mine, teachers] = await Promise.all([
      this.rules(c),
      this.offDays(c),
      this.q(`SELECT teacher_id::int AS t, student_id::int AS s, starts_at, ends_at, status, id::int AS id FROM support_bookings WHERE center_id = :c AND status IN ${LIVE} AND ends_at > :from AND starts_at < :to`, { c, from: new Date(from), to: new Date(to) }),
      this.q(this.listSql(`b.student_id = :s AND b.center_id = :c`, `ORDER BY b.starts_at DESC LIMIT 60`), { s, c }),
      this.q(
        `SELECT t.id::int AS id, t.first_name, t.last_name, t.photo,
                EXISTS (SELECT 1 FROM groups g JOIN group_students gs ON gs.group_id = g.id AND gs.student_id = :s AND gs.left_date IS NULL
                         WHERE g.closed_at IS NULL AND (g.support_teacher_id = t.id OR g.teacher_id = t.id)) AS mine
           FROM teachers t WHERE t.center_id = :c AND EXISTS (SELECT 1 FROM support_rules r WHERE r.teacher_id = t.id)
          ORDER BY mine DESC, t.first_name, t.id`,
        { s, c },
      ),
    ]);
    const live = busy.map((b) => ({ ...b, a: +new Date(b.starts_at), z: +new Date(b.ends_at) }));
    const refused = new Set(mine.filter((m) => m.status === 'rejected').map((m) => `${m.teacher_id}|${+new Date(m.starts_at)}`));
    const open = Date.now() + set.notice_minutes * MIN;
    return {
      enabled: true,
      max_active: set.max_active,
      active: mine.filter((m) => ['pending', 'accepted'].includes(m.status) && +new Date(m.ends_at) > Date.now()).length,
      teachers: teachers.map((t) => ({
        id: t.id,
        name: full(t),
        photo: t.photo,
        mine: t.mine,
        days: days.map((day) => ({
          day,
          slots: this.slotsOf(rules, t.id, day, off)
            .filter((x) => x.at >= open)
            .map((x) => {
              const here = live.filter((b) => b.t === t.id && b.a < x.end && b.z > x.at);
              const own = here.find((b) => b.s === s);
              const clash = !own && live.some((b) => b.s === s && b.a < x.end && b.z > x.at);
              return {
                at: new Date(x.at).toISOString(), start: clock(x.at), end: clock(x.end), capacity: x.capacity, left: Math.max(0, x.capacity - here.length),
                state: own ? own.status : refused.has(`${t.id}|${x.at}`) ? 'refused' : here.length >= x.capacity ? 'full' : clash ? 'clash' : 'free',
              };
            }),
        })),
      })),
      bookings: mine.map((r) => this.shape(r)),
    };
  }

  async book(req: any, body: any) {
    const { s, c } = this.student(req);
    const set = await this.settings(c);
    if (!set.enabled) throw new BadRequestException('Bron qilish hozir yopiq');
    const teacher = int(body?.teacher_id, 'Ustoz', 1);
    const at = Date.parse(String(body?.at ?? ''));
    if (!Number.isFinite(at)) throw new BadRequestException('Vaqtni tanlang');
    const topic = text(body?.topic, 300) || null;
    const day = dayOf(at);
    if (!this.days(set.days_ahead).includes(day)) throw new BadRequestException('Bu kunga hali yoki endi bron qilib bo‘lmaydi');
    if (at < Date.now() + set.notice_minutes * MIN) throw new BadRequestException(at < Date.now() ? 'Bu vaqt o‘tib ketdi' : `Bron kamida ${set.notice_minutes} daqiqa oldin qilinadi`);

    const id = await this.db.transaction(async (t) => {
      // Student first, then teacher: two taps, or two students at the last place, wait for each other.
      for (const k of [`support:s:${s}`, `support:t:${teacher}`]) await this.db.query(`SELECT pg_advisory_xact_lock(hashtext(:k))`, { replacements: { k }, transaction: t });
      const rules = await this.rules(c, teacher, t);
      const slot = this.slotsOf(rules, teacher, day, await this.offDays(c, t)).find((x) => x.at === at);
      if (!slot) throw new BadRequestException('Bu vaqt jadvalda yo‘q. Ro‘yxatni yangilang');
      const p = { s, c, tid: teacher, a: new Date(slot.at), z: new Date(slot.end) };
      const own = await this.q(`SELECT teacher_id::int AS t, starts_at, status FROM support_bookings WHERE student_id = :s AND status IN ('pending', 'accepted', 'rejected') AND ends_at > NOW()`, p, t);
      const live = own.filter((b) => b.status !== 'rejected');
      if (live.some((b) => b.t === teacher && +new Date(b.starts_at) === at)) throw new BadRequestException('Bu vaqtni allaqachon bron qilgansiz');
      if (own.some((b) => b.status === 'rejected' && b.t === teacher && +new Date(b.starts_at) === at)) throw new BadRequestException('Ustoz bu vaqtdagi so‘rovingizni qabul qilmagan. Boshqa vaqtni tanlang');
      if (live.length >= set.max_active) throw new BadRequestException(`Bir vaqtda ${set.max_active} tagacha faol bron bo‘ladi. Avval bittasini bekor qiling yoki tugashini kuting`);
      const clash = await this.one(`SELECT 1 AS ok FROM support_bookings WHERE student_id = :s AND status IN ${LIVE} AND starts_at < :z AND ends_at > :a LIMIT 1`, p, t);
      if (clash) throw new BadRequestException('Bu vaqtda sizda boshqa bron bor');
      const n = await this.one(`SELECT COUNT(*)::int AS n FROM support_bookings WHERE teacher_id = :tid AND status IN ${LIVE} AND starts_at < :z AND ends_at > :a`, p, t);
      if (n!.n >= slot.capacity) throw new BadRequestException('Bu vaqt band bo‘ldi. Boshqa vaqtni tanlang');
      const row = await this.one(
        `INSERT INTO support_bookings (center_id, teacher_id, student_id, starts_at, ends_at, topic) VALUES (:c, :tid, :s, :a, :z, :topic) RETURNING id::int AS id`,
        { ...p, topic },
        t,
      );
      return row!.id as number;
    });
    const b = await this.get(id);
    await this.notices.send('teacher', c, [{ id: teacher, title: `Yangi bron: ${b.student.name}`, text: `${when(+new Date(b.starts_at), +new Date(b.ends_at))}.${topic ? ` Mavzu: ${topic}.` : ''} Qabul qilasizmi?` }], '/support');
    return this.forStudent(req);
  }

  /** The student takes their booking back. */
  async cancelMine(req: any, id: number) {
    const { s, c } = this.student(req);
    const b = await this.close(id, `student_id = :who`, s, 'student', null);
    await this.notices.send('teacher', c, [{ id: b.teacher.id, title: `${b.student.name} bronni bekor qildi`, text: `${when(+new Date(b.starts_at), +new Date(b.ends_at))}. Bu joy yana bo‘sh.` }], '/support');
    return this.forStudent(req);
  }

  /* ---------------------------------------------------------------- shared */

  private listSql(where: string, tail: string) {
    return `SELECT b.id::int AS id, b.teacher_id::int AS teacher_id, b.student_id::int AS student_id, b.starts_at, b.ends_at, b.topic, b.status, b.reason, b.closed_by, b.created_at,
                   s.first_name AS sf, s.last_name AS sl, s.photo AS sp, s.phone_number AS phone, t.first_name AS tf, t.last_name AS tl, t.photo AS tp,
                   (SELECT string_agg(g.name, ', ' ORDER BY g.name) FROM group_students gs JOIN groups g ON g.id = gs.group_id
                     WHERE gs.student_id = b.student_id AND gs.left_date IS NULL AND g.closed_at IS NULL) AS groups
              FROM support_bookings b LEFT JOIN students s ON s.id = b.student_id LEFT JOIN teachers t ON t.id = b.teacher_id
             WHERE ${where} ${tail}`;
  }

  private shape(r: any) {
    return {
      id: r.id as number,
      day: dayOf(+new Date(r.starts_at)),
      start: clock(+new Date(r.starts_at)),
      end: clock(+new Date(r.ends_at)),
      starts_at: r.starts_at,
      ends_at: r.ends_at,
      past: +new Date(r.ends_at) <= Date.now(),
      topic: r.topic || null,
      status: r.status as BookingStatus,
      reason: r.reason || null,
      closed_by: r.closed_by || null,
      created_at: r.created_at,
      student: { id: r.student_id as number, name: full({ first_name: r.sf, last_name: r.sl }) || 'O‘quvchi', photo: r.sp, groups: r.groups || null },
      teacher: { id: r.teacher_id as number, name: full({ first_name: r.tf, last_name: r.tl }) || 'Ustoz', photo: r.tp },
    };
  }

  private async get(id: number) {
    const r = await this.one(this.listSql(`b.id = :id`, ''), { id });
    if (!r) throw new NotFoundException('Bron topilmadi');
    return this.shape(r);
  }

  /** Cancels a live booking that has not ended yet; `mine` limits it to the caller's own. */
  private async close(id: number, mine: string, who: number, by: 'student' | 'teacher' | 'admin', reason: string | null) {
    const row = await this.one(
      `UPDATE support_bookings SET status = 'cancelled', closed_by = :by, reason = :reason, decided_at = NOW()
        WHERE id = :id AND ${mine} AND status IN ${LIVE} AND ends_at > NOW() RETURNING id::int AS id`,
      { id, who, by, reason },
    );
    if (!row) throw new BadRequestException('Bu bron allaqachon yopilgan yoki vaqti o‘tgan');
    return this.get(id);
  }

  /* --------------------------------------------------------------- teacher */

  private teacher(req: any) {
    const { kind, id, centerId } = this.who(req);
    if (kind !== 'teacher' || !centerId) throw new ForbiddenException('Faqat ustozlar uchun');
    return { t: id, c: centerId };
  }

  async forTeacher(req: any) {
    const { t, c } = this.teacher(req);
    const set = await this.settings(c);
    const days = this.days(Math.max(set.days_ahead, 7));
    const [rules, off, rows, past] = await Promise.all([
      this.rules(c, t),
      this.offDays(c),
      this.q(this.listSql(`b.teacher_id = :t AND b.status IN ${LIVE} AND b.ends_at > NOW()`, `ORDER BY b.starts_at, b.id LIMIT 500`), { t }),
      this.q(this.listSql(`b.teacher_id = :t AND (b.status NOT IN ${LIVE} OR b.ends_at <= NOW()) AND b.starts_at > NOW() - INTERVAL '60 days'`, `ORDER BY b.starts_at DESC, b.id LIMIT 100`), { t }),
    ]);
    const list = rows.map((r) => this.shape(r));
    return {
      enabled: set.enabled,
      rules: rules.map((r) => this.ruleShape(r)),
      pending: list.filter((b) => b.status === 'pending').length,
      /** Every coming slot with who is in it; bookings made under an older timetable keep their own time. */
      days: days
        .map((day) => {
          const slots = this.slotsOf(rules, t, day, off)
            .filter((x) => x.end > Date.now())
            .map((x) => ({ start: clock(x.at), end: clock(x.end), capacity: x.capacity, bookings: list.filter((b) => +new Date(b.starts_at) === x.at) }));
          const placed = new Set(slots.flatMap((x) => x.bookings.map((b) => b.id)));
          for (const b of list.filter((y) => y.day === day && !placed.has(y.id))) {
            const same = slots.find((x) => x.start === b.start && x.end === b.end && x.capacity === 0);
            if (same) same.bookings.push(b);
            else slots.push({ start: b.start, end: b.end, capacity: 0, bookings: [b] });
          }
          return { day, slots: slots.sort((a, b) => a.start.localeCompare(b.start)) };
        })
        .filter((d) => d.slots.length),
      later: list.filter((b) => b.day > days[days.length - 1]),
      past: past.map((r) => this.shape(r)),
    };
  }

  async accept(req: any, id: number) {
    const { t, c } = this.teacher(req);
    const row = await this.one(
      `UPDATE support_bookings SET status = 'accepted', decided_at = NOW() WHERE id = :id AND teacher_id = :t AND status = 'pending' AND ends_at > NOW() RETURNING id::int AS id`,
      { id, t },
    );
    if (!row) throw new BadRequestException('Bu so‘rovga allaqachon javob berilgan yoki vaqti o‘tgan');
    const b = await this.get(id);
    await this.notices.send('student', c, [{ id: b.student.id, title: 'Broningiz qabul qilindi', text: `${b.teacher.name} sizni kutadi: ${when(+new Date(b.starts_at), +new Date(b.ends_at))}.` }], '/support');
    return this.forTeacher(req);
  }

  /** Refuses a request, or calls off one already accepted. */
  async refuse(req: any, id: number, body: any) {
    const { t, c } = this.teacher(req);
    const reason = text(body?.reason, 300) || null;
    const was = await this.one(`SELECT status FROM support_bookings WHERE id = :id AND teacher_id = :t`, { id, t });
    if (!was) throw new NotFoundException('Bron topilmadi');
    const pending = await this.one(
      `UPDATE support_bookings SET status = 'rejected', closed_by = 'teacher', reason = :reason, decided_at = NOW() WHERE id = :id AND teacher_id = :t AND status = 'pending' AND ends_at > NOW() RETURNING id`,
      { id, t, reason },
    );
    const b = pending ? await this.get(id) : await this.close(id, `teacher_id = :who`, t, 'teacher', reason);
    await this.notices.send(
      'student',
      c,
      [{
        id: b.student.id,
        title: pending ? 'So‘rovingiz qabul qilinmadi' : 'Ustoz bronni bekor qildi',
        text: `${b.teacher.name}, ${when(+new Date(b.starts_at), +new Date(b.ends_at))}.${reason ? ` Sababi: ${reason}.` : ''} Boshqa vaqtni tanlang.`,
      }],
      '/support',
    );
    return this.forTeacher(req);
  }

  /** After the time: whether the student came. */
  async mark(req: any, id: number, body: any) {
    const { t } = this.teacher(req);
    const row = await this.one(
      `UPDATE support_bookings SET status = :st, decided_at = NOW() WHERE id = :id AND teacher_id = :t AND status IN ('accepted', 'done', 'missed') AND starts_at <= NOW() RETURNING id`,
      { id, t, st: body?.came ? 'done' : 'missed' },
    );
    if (!row) throw new BadRequestException('Belgilash bron vaqti boshlangandan keyin mumkin');
    return this.forTeacher(req);
  }

  /* ----------------------------------------------------------------- admin */

  private ruleShape(r: Rule) {
    return { id: r.id, days: r.days, start: hhmm(r.start_min), end: hhmm(r.end_min), slot_minutes: r.slot_minutes, capacity: r.capacity, slots: Math.floor((r.end_min - r.start_min) / r.slot_minutes) };
  }

  async overview(req: any) {
    const c = this.assertAdmin(req);
    const branch = scopedBranchId() ?? null;
    const [settings, rules, teachers, off, rows] = await Promise.all([
      this.settings(c),
      this.rules(c),
      this.q(
        `SELECT t.id::int AS id, t.first_name, t.last_name, t.photo, t.teacher_type::text = 'SUPPORT' AS support,
                (SELECT string_agg(g.name, ', ' ORDER BY g.name) FROM groups g WHERE g.support_teacher_id = t.id AND g.closed_at IS NULL) AS groups
           FROM teachers t WHERE t.center_id = :c AND (CAST(:b AS BIGINT) IS NULL OR t.branch_id IS NULL OR t.branch_id = :b)
          ORDER BY support DESC, t.first_name, t.id`,
        { c, b: branch },
      ),
      this.q(
        `SELECT o.id::int AS id, o.teacher_id::int AS teacher_id, to_char(o.day, 'YYYY-MM-DD') AS day, o.reason, t.first_name, t.last_name
           FROM support_days_off o LEFT JOIN teachers t ON t.id = o.teacher_id WHERE o.center_id = :c AND o.day >= (NOW() AT TIME ZONE 'Asia/Tashkent')::date ORDER BY o.day, o.id`,
        { c },
      ),
      this.q(this.listSql(`b.center_id = :c AND b.starts_at > NOW() - INTERVAL '30 days'`, `ORDER BY b.starts_at DESC, b.id DESC LIMIT 1000`), { c }),
    ]);
    const visible = new Set(teachers.map((t) => t.id));
    const bookings = rows.map((r) => this.shape(r)).filter((b) => visible.has(b.teacher.id) || !branch);
    return {
      settings,
      teachers: teachers.map((t) => ({
        id: t.id, name: full(t), photo: t.photo, support: t.support, groups: t.groups || null,
        rules: rules.filter((r) => r.teacher_id === t.id).map((r) => this.ruleShape(r)),
        upcoming: bookings.filter((b) => b.teacher.id === t.id && !b.past && ['pending', 'accepted'].includes(b.status)).length,
      })),
      days_off: off.map((o) => ({ id: o.id, day: o.day, reason: o.reason || null, teacher: o.teacher_id ? { id: o.teacher_id, name: full(o) } : null })),
      bookings,
    };
  }

  async save(req: any, body: any) {
    const c = this.assertAdmin(req);
    const old = await this.settings(c);
    const num = (k: 'days_ahead' | 'notice_minutes' | 'remind_minutes' | 'max_active', name: string, min: number, max: number) => (body?.[k] === undefined ? old[k] : int(body[k], name, min, max));
    const v = {
      enabled: body?.enabled === undefined ? old.enabled : !!body.enabled,
      days: num('days_ahead', 'Necha kun oldin', 1, 30),
      notice: num('notice_minutes', 'Eng kam muddat', 0, 1440),
      remind: num('remind_minutes', 'Eslatma vaqti', 0, 1440),
      max: num('max_active', 'Faol bronlar soni', 1, 20),
    };
    await this.exec(
      `INSERT INTO support_settings (center_id, enabled, days_ahead, notice_minutes, remind_minutes, max_active) VALUES (:c, :enabled, :days, :notice, :remind, :max)
       ON CONFLICT (center_id) DO UPDATE SET enabled = EXCLUDED.enabled, days_ahead = EXCLUDED.days_ahead, notice_minutes = EXCLUDED.notice_minutes,
         remind_minutes = EXCLUDED.remind_minutes, max_active = EXCLUDED.max_active, updated_at = NOW()`,
      { c, ...v },
    );
    return this.overview(req);
  }

  /** A new timetable row, or a change of one. Bookings already made stay as they are. */
  async saveRule(req: any, body: any, id?: number) {
    const c = this.assertAdmin(req);
    const days = [...new Set((Array.isArray(body?.days) ? body.days : []).map(Number))].sort() as number[];
    if (!days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 7)) throw new BadRequestException('Hafta kunlarini tanlang');
    const a = minutes(body?.start, 'Boshlanish vaqti');
    const z = minutes(body?.end, 'Tugash vaqti');
    const slot = int(body?.slot_minutes, 'Bitta qabul davomiyligi', 5, 240);
    const cap = int(body?.capacity, 'O‘quvchilar soni', 1, 100);
    if (z <= a) throw new BadRequestException('Tugash vaqti boshlanishidan keyin bo‘lsin');
    if (z - a < slot) throw new BadRequestException(`${hhmm(a)}–${hhmm(z)} orasiga ${slot} daqiqalik bitta qabul ham sig‘maydi`);
    await this.db.transaction(async (t) => {
      const old = id ? await this.one(`SELECT teacher_id::int AS teacher_id FROM support_rules WHERE id = :id AND center_id = :c`, { id, c }, t) : null;
      if (id && !old) throw new NotFoundException('Jadval qatori topilmadi');
      const teacher = old ? old.teacher_id : int(body?.teacher_id, 'Ustoz', 1);
      if (!(await this.one(`SELECT 1 AS ok FROM teachers WHERE id = :t AND center_id = :c`, { t: teacher, c }, t))) throw new NotFoundException('Ustoz topilmadi');
      await this.db.query(`SELECT pg_advisory_xact_lock(hashtext(:k))`, { replacements: { k: `support:t:${teacher}` }, transaction: t });
      const over = (await this.rules(c, teacher, t)).find((r) => r.id !== id && r.start_min < z && r.end_min > a && r.days.some((d) => days.includes(d)));
      if (over) throw new BadRequestException(`Bu vaqt shu ustozning ${hhmm(over.start_min)}–${hhmm(over.end_min)} jadvali bilan ustma-ust tushadi`);
      const v = { c, id: id ?? 0, t: teacher, days: `{${days.join(',')}}`, a, z, slot, cap };
      await this.exec(
        id
          ? `UPDATE support_rules SET days = CAST(:days AS SMALLINT[]), start_min = :a, end_min = :z, slot_minutes = :slot, capacity = :cap WHERE id = :id`
          : `INSERT INTO support_rules (center_id, teacher_id, days, start_min, end_min, slot_minutes, capacity) VALUES (:c, :t, CAST(:days AS SMALLINT[]), :a, :z, :slot, :cap)`,
        v,
        t,
      );
    });
    return this.overview(req);
  }

  async removeRule(req: any, id: number) {
    const c = this.assertAdmin(req);
    await this.exec(`DELETE FROM support_rules WHERE id = :id AND center_id = :c`, { id, c });
    return this.overview(req);
  }

  /** Closes a day for one teacher or everyone; those who had booked it are told. */
  async closeDay(req: any, body: any) {
    const c = this.assertAdmin(req);
    if (!isDay(body?.day)) throw new BadRequestException('Kunni tanlang');
    const day: string = body.day;
    if (day < dayOf(Date.now())) throw new BadRequestException('O‘tgan kunni yopib bo‘lmaydi');
    const teacher = body?.teacher_id ? int(body.teacher_id, 'Ustoz', 1) : null;
    if (teacher && !(await this.one(`SELECT 1 AS ok FROM teachers WHERE id = :t AND center_id = :c`, { t: teacher, c }))) throw new NotFoundException('Ustoz topilmadi');
    const reason = text(body?.reason, 200) || null;
    const from = midnight(day);
    const gone = await this.db.transaction(async (t) => {
      const ts = teacher ? [teacher] : [...new Set((await this.rules(c, undefined, t)).map((r) => r.teacher_id))];
      for (const x of ts) await this.db.query(`SELECT pg_advisory_xact_lock(hashtext(:k))`, { replacements: { k: `support:t:${x}` }, transaction: t });
      await this.exec(`INSERT INTO support_days_off (center_id, teacher_id, day, reason) VALUES (:c, :t, :d, :r) ON CONFLICT (center_id, COALESCE(teacher_id, 0), day) DO UPDATE SET reason = EXCLUDED.reason`, { c, t: teacher, d: day, r: reason }, t);
      return this.q(
        `UPDATE support_bookings SET status = 'cancelled', closed_by = 'admin', reason = :r, decided_at = NOW()
          WHERE center_id = :c AND status IN ${LIVE} AND ends_at > NOW() AND starts_at >= :a AND starts_at < :z ${teacher ? 'AND teacher_id = :t' : ''}
          RETURNING student_id::int AS s, teacher_id::int AS t, starts_at, ends_at`,
        { c, t: teacher, r: reason ?? 'Bu kuni qabul yo‘q', a: new Date(from), z: new Date(from + DAY) },
        t,
      );
    });
    await this.notices.send('student', c, gone.map((b) => ({ id: b.s, title: 'Broningiz bekor qilindi', text: `${when(+new Date(b.starts_at), +new Date(b.ends_at))}.${reason ? ` Sababi: ${reason}.` : ' Bu kuni qabul bo‘lmaydi.'} Boshqa vaqtni tanlang.` })), '/support');
    const told = [...new Set(gone.map((b) => b.t as number))].map((t) => ({ id: t, title: 'Qabul kuni yopildi', text: `${Number(day.slice(8))}-${MONTHS[Number(day.slice(5, 7)) - 1]}: ${gone.filter((b) => b.t === t).length} ta bron bekor qilindi.${reason ? ` Sababi: ${reason}.` : ''} O‘quvchilarga xabar yuborildi.` }));
    await this.notices.send('teacher', c, told, '/support');
    return this.overview(req);
  }

  async openDay(req: any, id: number) {
    const c = this.assertAdmin(req);
    await this.exec(`DELETE FROM support_days_off WHERE id = :id AND center_id = :c`, { id, c });
    return this.overview(req);
  }

  async adminCancel(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    const reason = text(body?.reason, 300) || null;
    const b = await this.close(id, `center_id = :who`, c, 'admin', reason);
    const at = when(+new Date(b.starts_at), +new Date(b.ends_at));
    await this.notices.send('student', c, [{ id: b.student.id, title: 'Broningiz bekor qilindi', text: `${b.teacher.name}, ${at}.${reason ? ` Sababi: ${reason}.` : ''}` }], '/support');
    await this.notices.send('teacher', c, [{ id: b.teacher.id, title: 'Bron bekor qilindi', text: `${b.student.name}, ${at}. Administrator bekor qildi.` }], '/support');
    return this.overview(req);
  }

  /* -------------------------------------------------------------- reminders */

  /** Each minute: requests nobody answered in time are closed, and both sides are reminded before a meeting. */
  @Cron('*/1 * * * *')
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const late = await this.q(
        `UPDATE support_bookings SET status = 'expired', decided_at = NOW() WHERE status = 'pending' AND starts_at <= NOW()
         RETURNING id::int AS id, center_id::int AS c, student_id::int AS s, starts_at, ends_at`,
      );
      for (const b of late) {
        await this.notices.send('student', b.c, [{ id: b.s, title: 'Ustoz javob bera olmadi', text: `${when(+new Date(b.starts_at), +new Date(b.ends_at))}. Boshqa vaqtni tanlab ko‘ring.` }], '/support');
      }
      const soon = await this.q(
        `UPDATE support_bookings b SET reminded = TRUE FROM support_settings x
          WHERE x.center_id = b.center_id AND x.remind_minutes > 0 AND NOT b.reminded AND b.status IN ${LIVE}
            AND b.starts_at > NOW() AND b.starts_at <= NOW() + x.remind_minutes * INTERVAL '1 minute'
         RETURNING b.id::int AS id, b.center_id::int AS c, b.status`,
      );
      // The teacher gets one reminder for a slot, with everyone in it.
      const slots = new Map<string, { c: number; t: number; at: string; names: string[]; waiting: number }>();
      for (const x of soon) {
        const b = await this.get(x.id);
        const at = when(+new Date(b.starts_at), +new Date(b.ends_at));
        if (x.status === 'accepted') await this.notices.send('student', x.c, [{ id: b.student.id, title: 'Qabul vaqti yaqin', text: `${b.teacher.name}, ${at}.` }], '/support');
        const k = `${b.teacher.id}|${b.starts_at}`;
        const e = slots.get(k) || { c: x.c, t: b.teacher.id, at, names: [], waiting: 0 };
        e.names.push(b.student.name);
        if (x.status === 'pending') e.waiting++;
        slots.set(k, e);
      }
      for (const e of slots.values()) {
        const all = e.waiting === e.names.length;
        await this.notices.send('teacher', e.c, [{ id: e.t, title: all ? 'So‘rov javobingizni kutyapti' : 'Qabul vaqti yaqin', text: `${e.at}. ${e.names.slice(0, 5).join(', ')}${e.names.length > 5 ? ` va yana ${e.names.length - 5} ta` : ''}.${e.waiting && !all ? ` ${e.waiting} ta so‘rov javob kutyapti.` : ''}` }], '/support');
      }
    } catch (e: any) {
      this.log.warn(`tick: ${e?.message || e}`);
    } finally {
      this.ticking = false;
    }
  }
}
