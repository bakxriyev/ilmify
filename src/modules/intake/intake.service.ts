import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { randomInt } from 'crypto';
import { Sequelize } from 'sequelize-typescript';
import { SqlService } from '../../common/sql-service';
import { scopedBranchId } from '../../common/tenant-context';
import { DIGITS9, LeadFlowService } from '../leads/lead-flow.service';
import { ReferralService } from '../referrals/referral.service';

export type TrialStatus = 'pending' | 'accepted' | 'rejected';
const STATUSES: TrialStatus[] = ['pending', 'accepted', 'rejected'];

/** Today in Tashkent as YYYY-MM-DD: a trial can be decided from its lesson day on. */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent' }).format(new Date());
const NAME = (r: { first_name?: string; last_name?: string | null }) => [r.first_name, r.last_name].filter((x) => x && x !== '-').join(' ');
const isDay = (v: any) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
/** +998 and nine digits, from whatever the admin typed. */
function phone(raw: any): string {
  const d = String(raw ?? '').replace(/\D/g, '').replace(/^998(?=\d{9}$)/, '');
  if (d.length !== 9) throw new BadRequestException('Telefon raqam 9 ta raqam bo‘lsin: 90 123 45 67');
  return `+998${d}`;
}

/**
 * New students: the admin books a trial lesson in a group, the group's teacher accepts or rejects the
 * student on that lesson (a rejection carries a reason), and the admin sees both lists and sends a
 * rejected student on to another group.
 *
 * A trial is a group_students row with is_trial = true. Accepting turns it into an ordinary member
 * (is_trial = false); rejecting closes it (left_date) and keeps it for the admin's list.
 *
 * This is the only place where trials are written: the leads page, the call center, the referral list
 * and the teacher's journal all come here, and LeadFlowService then moves the lead and the reward.
 */
@Injectable()
export class IntakeService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('Intake');

  constructor(@InjectConnection() db: Sequelize, private readonly referrals: ReferralService, private readonly flow: LeadFlowService) {
    super(db);
  }

  async onModuleInit() {
    for (const sql of [
      `ALTER TABLE group_students ADD COLUMN IF NOT EXISTS trial_status VARCHAR(10)`,
      `ALTER TABLE group_students ADD COLUMN IF NOT EXISTS trial_note TEXT`,
      `ALTER TABLE group_students ADD COLUMN IF NOT EXISTS trial_decided_at TIMESTAMPTZ`,
      `ALTER TABLE group_students ADD COLUMN IF NOT EXISTS trial_decided_by VARCHAR(40)`,
      `ALTER TABLE group_students ADD COLUMN IF NOT EXISTS trial_redirect_id BIGINT`,
      `ALTER TABLE group_students ADD COLUMN IF NOT EXISTS trial_admin_note TEXT`,
      // Trials booked before this existed, still open, are waiting for the teacher.
      `UPDATE group_students SET trial_status = 'pending' WHERE is_trial = true AND left_date IS NULL AND trial_status IS NULL`,
      `CREATE INDEX IF NOT EXISTS group_students_trial ON group_students (trial_status) WHERE trial_status IS NOT NULL`,
    ]) {
      try {
        await this.exec(sql);
      } catch (e: any) {
        this.log.error(`schema: ${e?.message || e}`);
      }
    }
  }

  /* ------------------------------------------------------------------ reads */

  private rowSql(where: string) {
    return `
      SELECT gs.id, gs.student_id, gs.group_id, to_char(gs.joined_date AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS date,
             COALESCE(gs.trial_status, CASE WHEN gs.is_trial AND gs.left_date IS NULL THEN 'pending' END) AS status,
             gs.trial_note AS note, gs.trial_admin_note AS admin_note, gs.trial_decided_at AS decided_at, gs.trial_decided_by AS decided_by,
             gs.trial_redirect_id AS redirect_id,
             s.first_name, s.last_name, s.phone_number, s.photo,
             g.name AS group_name, g.parity, g.closed_at,
             lv.name AS level,
             t.first_name AS teacher_first, t.last_name AS teacher_last,
             rg.name AS redirect_group,
             rb.by_id, rb.by_name,
             (SELECT to_char(l.start_time, 'HH24:MI') FROM group_lessons l WHERE l.group_id = g.id AND l.start_time IS NOT NULL ORDER BY l.date DESC LIMIT 1) AS time
        FROM group_students gs
        JOIN students s ON s.id = gs.student_id
        JOIN groups g ON g.id = gs.group_id
        LEFT JOIN levels lv ON lv.id = g.level_id
        LEFT JOIN teachers t ON t.id = g.teacher_id
        LEFT JOIN group_students r ON r.id = gs.trial_redirect_id
        LEFT JOIN groups rg ON rg.id = r.group_id
        LEFT JOIN LATERAL (
          SELECT b.id::int AS by_id, TRIM(CONCAT(b.first_name, ' ', NULLIF(b.last_name, '-'))) AS by_name
            FROM referrals rf JOIN students b ON b.id = rf.referrer_id
           WHERE rf.student_id = gs.student_id AND rf.center_id = g.center_id ORDER BY rf.id DESC LIMIT 1
        ) rb ON TRUE
       WHERE ${where}`;
  }

  private shape(r: any) {
    return {
      id: Number(r.id),
      status: r.status as TrialStatus,
      date: r.date,
      time: r.time || null,
      note: r.note || '',
      admin_note: r.admin_note || '',
      decided_at: r.decided_at,
      decided_by: r.decided_by || '',
      student: { id: Number(r.student_id), first_name: r.first_name, last_name: r.last_name === '-' ? '' : r.last_name, phone_number: r.phone_number, photo: r.photo },
      group: { id: Number(r.group_id), name: r.group_name, level: r.level || null, closed: !!r.closed_at, teacher: [r.teacher_first, r.teacher_last].filter(Boolean).join(' ') },
      /** The student who invited this one. */
      referrer: r.by_id ? { id: Number(r.by_id), name: r.by_name } : null,
      redirect: r.redirect_id ? { id: Number(r.redirect_id), group: r.redirect_group || '' } : null,
    };
  }

  /** The admin's lists: waiting, accepted, rejected, with counts for the tabs. */
  async list(req: any, statusRaw?: string, search?: string) {
    const c = this.assertAdmin(req);
    const status = STATUSES.includes(statusRaw as TrialStatus) ? (statusRaw as TrialStatus) : 'pending';
    const cond =
      status === 'pending'
        ? `gs.is_trial = true AND gs.left_date IS NULL`
        : `gs.trial_status = :st`;
    const s = String(search || '').trim().slice(0, 60);
    const b = scopedBranchId() ?? null;
    const inBranch = `(CAST(:b AS BIGINT) IS NULL OR g.branch_id IS NULL OR g.branch_id = :b)`;
    const rows = await this.q(
      this.rowSql(`g.center_id = :c AND ${inBranch} AND ${cond}${s ? ` AND (s.first_name ILIKE :s OR s.last_name ILIKE :s OR s.phone_number ILIKE :s OR g.name ILIKE :s)` : ''}`) +
        ` ORDER BY ${status === 'pending' ? 'gs.joined_date ASC' : 'gs.trial_decided_at DESC NULLS LAST'}, gs.id DESC LIMIT 300`,
      { c, b, st: status, s: `%${s}%` },
    );
    // Leads marked "trial lesson" by hand, before a group was asked for: they wait here for one.
    const noGroup = await this.q(
      `SELECT l.id::int AS id, l.first_name, l.last_name, l.phone_number, l.courses, l.created_at FROM leads l
        WHERE l.center_id = :c AND (CAST(:b AS BIGINT) IS NULL OR l.branch_id IS NULL OR l.branch_id = :b) AND l.status = 'trial_registered'
          AND NOT EXISTS (SELECT 1 FROM group_students gs WHERE gs.student_id = l.student_id AND gs.left_date IS NULL)
          ${s ? `AND (l.first_name ILIKE :s OR l.last_name ILIKE :s OR l.phone_number ILIKE :s)` : ''}
        ORDER BY l.created_at DESC, l.id DESC LIMIT 300`,
      { c, b, s: `%${s}%` },
    );
    const by = await this.referrals.referrers(c, 'lead_id', noGroup.map((l) => l.id));
    const counts = await this.one(
      `SELECT COUNT(*) FILTER (WHERE gs.is_trial AND gs.left_date IS NULL)::int AS pending,
              COUNT(*) FILTER (WHERE gs.trial_status = 'accepted')::int AS accepted,
              COUNT(*) FILTER (WHERE gs.trial_status = 'rejected')::int AS rejected,
              COUNT(*) FILTER (WHERE gs.trial_status = 'rejected' AND gs.trial_redirect_id IS NULL)::int AS to_redirect
         FROM group_students gs JOIN groups g ON g.id = gs.group_id WHERE g.center_id = :c AND ${inBranch}`,
      { c, b },
    );
    return {
      status,
      counts: { ...counts, no_group: noGroup.length },
      items: rows.map((r) => this.shape(r)),
      no_group: noGroup.map((l) => ({ id: l.id, first_name: l.first_name, last_name: l.last_name === '-' ? '' : l.last_name, phone_number: l.phone_number, courses: l.courses || null, created_at: l.created_at, referrer: by.get(l.id) || null })),
    };
  }

  /** Open trials of one group, for its teacher's attendance screen. */
  async ofGroup(req: any, groupId: number) {
    await this.assertGroup(req, groupId);
    this.assertStaff(req);
    const rows = await this.q(this.rowSql(`gs.group_id = :g AND gs.is_trial = true AND gs.left_date IS NULL`) + ` ORDER BY gs.joined_date`, { g: groupId });
    return rows.map((r) => ({ ...this.shape(r), can_decide: r.date <= today() }));
  }

  /* ----------------------------------------------------------------- writes */

  private async openGroup(c: number, raw: any) {
    const id = Number(raw) || 0;
    if (!id) throw new BadRequestException('Guruhni tanlang');
    const g = await this.one(`SELECT id::int AS id, name, closed_at FROM groups WHERE id = :g AND center_id = :c`, { g: id, c });
    if (!g) throw new NotFoundException('Guruh topilmadi');
    if (g.closed_at) throw new BadRequestException('Bu guruh yopilgan');
    return g as { id: number; name: string };
  }

  /**
   * The account of the person being booked: the student chosen, the one a lead already became, the one
   * with this phone and name, or a new one. A phone that belongs to somebody else is asked about
   * (409 with `extra.student`), never guessed: a parent's phone may stand for two children.
   */
  private async person(c: number, body: any, lead?: any): Promise<{ id: number; password: string | null; created: boolean }> {
    const old = (id: any) => ({ id: Number(id), password: null, created: false });
    if (Number(body?.student_id)) {
      const s = await this.one(`SELECT id FROM students WHERE id = :s AND center_id = :c`, { s: Number(body.student_id), c });
      if (!s) throw new NotFoundException('O‘quvchi topilmadi');
      return old(s.id);
    }
    if (lead?.student_id) {
      const s = await this.one(`SELECT id FROM students WHERE id = :s AND center_id = :c`, { s: lead.student_id, c });
      if (s) return old(s.id);
    }
    const first = String(body?.first_name ?? lead?.first_name ?? '').trim().slice(0, 60);
    const last = String(body?.last_name ?? (lead?.last_name === '-' ? '' : lead?.last_name) ?? '').trim().slice(0, 60);
    if (first.length < 2) throw new BadRequestException('Ismini kiriting');
    const tel = phone(body?.phone_number ?? lead?.phone_number);
    const same = await this.q(
      `SELECT id::int AS id, first_name, last_name FROM students s WHERE center_id = :c AND ${DIGITS9('s.phone_number')} = :p ORDER BY (LOWER(TRIM(first_name)) = LOWER(:first)) DESC, id LIMIT 1`,
      { c, p: tel.slice(-9), first },
    );
    if (same[0]) {
      if (String(same[0].first_name).trim().toLowerCase() === first.toLowerCase()) return old(same[0].id);
      const who = NAME(same[0]);
      const message = `Bu telefon raqam bazada ${who} nomida bor. Shu o‘quvchi bo‘lsa, uni tanlang, boshqa odam bo‘lsa, boshqa raqam yozing`;
      throw new ConflictException({ message, extra: { student: { id: same[0].id, name: who } } });
    }
    const password = String(randomInt(100000, 1000000));
    const row = await this.one(
      `INSERT INTO students (first_name, last_name, phone_number, password, center_id, "isActive")
       VALUES (:first, :last, :tel, :pw, :c, true) RETURNING id`,
      { first, last, tel, pw: password, c },
    );
    return { id: Number(row!.id), password, created: true };
  }

  private async leadOf(c: number, raw: any) {
    const id = Number(raw) || 0;
    if (!id) return undefined;
    const l = await this.one(`SELECT id::int AS id, first_name, last_name, phone_number, status::text AS status, student_id::int AS student_id FROM leads WHERE id = :id AND center_id = :c`, { id, c });
    if (!l) throw new NotFoundException('Lid topilmadi');
    if (l.status === 'archived') throw new BadRequestException('Arxivdagi lidni avval arxivdan chiqaring');
    return l;
  }

  /** The lead and the student are the same person from now on, whatever was corrected on the way. */
  private async tie(lead: any, student: number) {
    if (lead) await this.exec(`UPDATE leads SET student_id = :s, "updatedAt" = NOW() WHERE id = :l`, { s: student, l: lead.id });
  }

  /** Book a trial lesson: for a lead (`lead_id`), an existing student, or a new person by name and phone. */
  async create(req: any, body: any) {
    const c = this.assertAdmin(req);
    const lead = await this.leadOf(c, body?.lead_id);
    const g = await this.openGroup(c, body?.group_id);
    const date = isDay(body?.date) ? body.date : today();
    if (date < today()) throw new BadRequestException('Sinov darsi sanasi o‘tib ketgan');
    const { id: studentId, password, created } = await this.person(c, body, lead);

    const open = await this.q(
      `SELECT gs.group_id::int AS group_id, COALESCE(gs.is_trial, FALSE) AS is_trial, g.name FROM group_students gs JOIN groups g ON g.id = gs.group_id WHERE gs.student_id = :s AND gs.left_date IS NULL`,
      { s: studentId },
    );
    const here = open.find((x) => x.group_id === g.id);
    if (here) throw new BadRequestException(here.is_trial ? 'Bu o‘quvchi shu guruhga sinov darsiga allaqachon yozilgan' : 'Bu o‘quvchi shu guruhda o‘qiydi');
    const waits = lead && open.find((x) => x.is_trial);
    if (waits) throw new BadRequestException(`Bu lid ${waits.name} guruhida sinov darsini kutmoqda. Boshqa guruhga yozish uchun avval o‘shani bekor qiling`);

    const rel = await this.one(
      `INSERT INTO group_students (group_id, student_id, joined_date, is_trial, trial_status, trial_admin_note)
       VALUES (:g, :s, (CAST(:d AS DATE) + TIME '09:00') AT TIME ZONE 'Asia/Tashkent', true, 'pending', :n) RETURNING id`,
      { g: g.id, s: studentId, d: date, n: String(body?.note ?? '').trim().slice(0, 500) || null },
    );
    await this.tie(lead, studentId);
    await this.flow.moved(c, [studentId]);
    let referral_error: string | null = null;
    if (Number(body?.referrer_id)) {
      // The trial is booked either way; the admin sees why the inviter could not be written.
      await this.referrals.attach(req, { student_id: studentId, referrer_id: body.referrer_id }).catch((e) => (referral_error = e?.message || 'Taklif yozilmadi'));
    } else await this.referrals.sync(c).catch(() => undefined);
    const row = await this.one(this.rowSql(`gs.id = :id`), { id: rel!.id });
    return { ...this.shape(row), password, created, referral_error };
  }

  /** Straight into a group: a lead (or a person) who starts without a trial lesson, or whose trial is over. */
  async enroll(req: any, body: any) {
    const c = this.assertAdmin(req);
    const lead = await this.leadOf(c, body?.lead_id);
    const g = await this.openGroup(c, body?.group_id);
    const date = this.startDay(body?.date);
    const { id: studentId, password, created } = await this.person(c, body, lead);
    const wait = await this.one(
      `SELECT gs.id::int AS id FROM group_students gs JOIN groups g ON g.id = gs.group_id AND g.center_id = :c
        WHERE gs.student_id = :s AND gs.is_trial AND gs.left_date IS NULL ORDER BY (gs.group_id = :g) DESC, gs.id DESC LIMIT 1`,
      { c, s: studentId, g: g.id },
    );
    let id: number;
    if (wait) id = (await this.join(await this.one(this.rowSql(`gs.id = :id`), { id: wait.id }), g.id, date, this.decider(req))).id;
    else id = await this.db.transaction((t) => this.place(studentId, g.id, date, t));
    await this.tie(lead, studentId);
    await this.flow.moved(c, [studentId], true);
    return { ...this.shape(await this.one(this.rowSql(`gs.id = :id`), { id })), password, created };
  }

  /** The first day of study: the one given, or today. It decides from which day the month is paid. */
  private startDay(raw: any) {
    if (raw == null || raw === '') return today();
    if (!isDay(raw)) throw new BadRequestException('O‘qish boshlanadigan sana noto‘g‘ri');
    return raw as string;
  }

  /** An ordinary place in a group; a row the student had there before is used again. */
  private async place(student: number, group: number, date: string, t: any): Promise<number> {
    const at = `(CAST(:d AS DATE) + TIME '09:00') AT TIME ZONE 'Asia/Tashkent'`;
    const had = await this.one(`SELECT id::int AS id, left_date, COALESCE(is_trial, FALSE) AS is_trial FROM group_students WHERE group_id = :g AND student_id = :s ORDER BY (left_date IS NULL) DESC, id DESC LIMIT 1`, { g: group, s: student }, t);
    if (had && !had.left_date && !had.is_trial) throw new BadRequestException('Bu o‘quvchi shu guruhda o‘qiydi');
    let id = had?.id;
    if (id) {
      await this.flow.toMember(id, t);
      await this.exec(`UPDATE group_students SET joined_date = ${at} WHERE id = :id`, { id, d: date }, t);
    } else id = Number((await this.one(`INSERT INTO group_students (group_id, student_id, joined_date, is_trial) VALUES (:g, :s, ${at}, false) RETURNING id`, { g: group, s: student, d: date }, t))!.id);
    await this.exec(`UPDATE students SET group_id = :g, "isActive" = true WHERE id = :s`, { g: group, s: student }, t);
    return id!;
  }

  /** A trial becomes a place in its own group, or in another one the admin chose. */
  private async join(r: any, groupId: number, date: string | null, by: string): Promise<{ id: number }> {
    const id = Number(r.id);
    return this.db.transaction(async (t) => {
      const mine = await this.one(
        `UPDATE group_students SET trial_status = 'accepted', trial_decided_at = NOW(), trial_decided_by = :by, trial_note = NULL WHERE id = :id AND is_trial AND left_date IS NULL RETURNING id`,
        { id, by },
        t,
      );
      if (!mine) throw new BadRequestException('Bu sinov darsi bo‘yicha qaror allaqachon qabul qilingan');
      if (groupId === Number(r.group_id)) {
        await this.exec(
          `UPDATE group_students SET is_trial = false ${date ? `, joined_date = (CAST(:d AS DATE) + TIME '09:00') AT TIME ZONE 'Asia/Tashkent'` : ''} WHERE id = :id`,
          { id, d: date },
          t,
        );
        await this.exec(`UPDATE students SET group_id = COALESCE(group_id, :g), "isActive" = true WHERE id = :s`, { g: groupId, s: r.student_id }, t);
        return { id };
      }
      await this.exec(`UPDATE group_students SET left_date = NOW() WHERE id = :id`, { id }, t);
      const next = await this.place(Number(r.student_id), groupId, date || today(), t);
      await this.exec(`UPDATE group_students SET trial_redirect_id = :n WHERE id = :id`, { n: next, id }, t);
      return { id: next };
    });
  }

  private async relationFor(req: any, id: number) {
    const r = await this.one(this.rowSql(`gs.id = :id`) + ``, { id });
    if (!r) throw new NotFoundException('Sinov darsi topilmadi');
    await this.assertGroup(req, Number(r.group_id)); // teachers: only their own groups
    return r;
  }

  private decider(req: any) {
    const { kind, id } = this.who(req);
    return `${kind}:${id}`;
  }

  private async decidable(req: any, r: any) {
    const { kind } = this.who(req);
    if (!['admin', 'super_admin', 'teacher'].includes(kind)) throw new ForbiddenException('Faqat ustoz yoki admin');
    if (r.status !== 'pending') throw new BadRequestException(r.status === 'accepted' ? 'Bu o‘quvchi allaqachon qabul qilingan' : 'Bu o‘quvchi allaqachon rad etilgan');
    if (kind === 'teacher' && r.date > today()) throw new BadRequestException('Sinov darsi hali bo‘lmagan: qarorni dars kuni qilasiz');
  }

  /** The student stays: in the trial's group, or (admin only) in another one, from the day given. */
  async accept(req: any, id: number, body?: any) {
    const r = await this.relationFor(req, id);
    await this.decidable(req, r);
    const { kind, centerId } = this.who(req);
    const admin = kind !== 'teacher';
    const group = admin && Number(body?.group_id) ? await this.openGroup(centerId, body.group_id) : { id: Number(r.group_id), name: r.group_name };
    const date = admin && body?.date ? this.startDay(body.date) : null;
    const { id: at } = await this.join(r, group.id, date, this.decider(req));
    await this.flow.moved(centerId, [r.student_id], true);
    await this.tellAdmins(req, `✅ ${NAME(r)} qabul qilindi`, `${group.name} guruhiga sinov darsidan keyin qabul qilindi.`);
    return this.shape(await this.one(this.rowSql(`gs.id = :id`), { id: at }));
  }

  async reject(req: any, id: number, body: any) {
    const note = String(body?.note ?? '').trim().slice(0, 1000);
    if (note.length < 3) throw new BadRequestException('Rad etish sababini yozing');
    const r = await this.relationFor(req, id);
    await this.decidable(req, r);
    await this.exec(
      `UPDATE group_students SET trial_status = 'rejected', trial_note = :note, trial_decided_at = NOW(), trial_decided_by = :by, left_date = NOW() WHERE id = :id`,
      { id, note, by: this.decider(req) },
    );
    await this.exec(`UPDATE students SET group_id = NULL WHERE id = :s AND group_id = :g`, { g: r.group_id, s: r.student_id });
    await this.flow.moved(this.who(req).centerId, [r.student_id]);
    await this.tellAdmins(req, `❌ ${NAME(r)} rad etildi`, `${r.group_name}: ${note}. Boshqa guruhga yo‘naltiring.`);
    return this.shape(await this.one(this.rowSql(`gs.id = :id`), { id }));
  }

  /** A rejected student gets a trial in another group; the old row points at the new one. */
  async redirect(req: any, id: number, body: any) {
    this.assertAdmin(req);
    const r = await this.relationFor(req, id);
    if (r.status !== 'rejected') throw new BadRequestException('Faqat rad etilgan o‘quvchini yo‘naltirasiz');
    if (Number(body?.group_id) === Number(r.group_id)) throw new BadRequestException('Boshqa guruhni tanlang');
    const next = await this.create(req, { student_id: r.student_id, group_id: body?.group_id, date: body?.date, note: body?.note });
    await this.exec(`UPDATE group_students SET trial_redirect_id = :n WHERE id = :id`, { n: next.id, id });
    return next;
  }

  /** Undo a booking the admin made by mistake (only while it waits). */
  async cancel(req: any, id: number) {
    this.assertAdmin(req);
    const r = await this.relationFor(req, id);
    if (r.status !== 'pending') throw new BadRequestException('Faqat kutilayotgan sinov darsini bekor qilasiz');
    await this.exec(`DELETE FROM group_students WHERE id = :id AND is_trial = true`, { id });
    await this.flow.moved(this.who(req).centerId, [r.student_id]);
    return { ok: true };
  }

  /** The person will not come after all: their open trials close without a word about them to anyone. */
  async drop(center: number, student: number, note: string) {
    await this.exec(
      `UPDATE group_students gs SET trial_status = 'cancelled', trial_note = :note, trial_decided_at = NOW(), left_date = NOW()
         FROM groups g WHERE g.id = gs.group_id AND g.center_id = :c AND gs.student_id = :s AND gs.is_trial AND gs.left_date IS NULL`,
      { c: center, s: student, note: note.slice(0, 1000) },
    );
  }

  private async tellAdmins(req: any, title: string, description: string) {
    const { centerId } = this.who(req);
    try {
      await this.exec(
        `INSERT INTO notifications (role, title, description, link, center_id, sender_type, is_read, "createdAt", "updatedAt")
         VALUES ('admin', :title, :description, '/students/intake', :c, 'system', false, NOW(), NOW())`,
        { title: title.slice(0, 250), description, c: centerId },
      );
    } catch (e: any) {
      this.log.warn(`notify admins: ${e?.message || e}`);
    }
  }
}
