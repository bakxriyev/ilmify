import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { QueryTypes } from 'sequelize';
import type Anthropic from '@anthropic-ai/sdk';
import { PaymentService } from '../payments/payment.service';
import { DashboardService } from '../dashboard/dashboard.service';
import { AttendanceService } from '../attendence/attendence.service';
import { dayRange, localDateStr } from '../../common/time';

/**
 * The assistant's tools. Every tool reads through the same services the admin
 * pages use (so numbers match the screens) and always filters by the caller's
 * center from the verified token. Nothing here can write, and no tool returns
 * passwords or tokens. Results are compact JSON to keep token use low.
 */

export interface ToolCtx {
  centerId?: number; // undefined only for a super admin who picked no center
  role?: string;
  permissions?: Record<string, boolean> | null;
}

type Def = Anthropic.Beta.BetaTool & { perm?: string };

const int = (v: unknown, d: number, min: number, max: number) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const str = (v: unknown, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const money = (n: unknown) => Math.round(Number(n) || 0);

const obj = (properties: Record<string, any>, required: string[] = []) => ({
  type: 'object' as const,
  properties,
  required,
  additionalProperties: false,
});

/** Order and wording are fixed on purpose: the tool list is part of the cached prompt prefix. */
const DEFS: Def[] = [
  {
    name: 'center_snapshot',
    description: "Today's overview of the center: totals, today's cash, this month's debt, today's attendance by group status.",
    input_schema: obj({}),
    perm: 'dashboard',
  },
  {
    name: 'find_students',
    description: 'Find students by part of name or phone. Returns id, name, phone, active groups.',
    input_schema: obj({ query: { type: 'string', description: 'Name or phone fragment' }, limit: { type: 'integer' } }, ['query']),
    perm: 'students',
  },
  {
    name: 'student_card',
    description: "One student's full picture: groups, monthly debts and payments, attendance in the last 30 days, parent phone.",
    input_schema: obj({ student_id: { type: 'integer' } }, ['student_id']),
    perm: 'students',
  },
  {
    name: 'list_debtors',
    description: 'Students who owe for a month (default: current month), largest debt first. Same rules as the payments page.',
    input_schema: obj({
      month: { type: 'integer', description: '1-12' },
      year: { type: 'integer' },
      group_id: { type: 'integer' },
      limit: { type: 'integer', description: 'Rows to return, default 20, max 50' },
    }),
    perm: 'payments',
  },
  {
    name: 'payments_summary',
    description: 'Money received between two dates (default today): totals by method (cash, card, click, split) and the latest payments.',
    input_schema: obj({
      date_from: { type: 'string', description: 'YYYY-MM-DD' },
      date_to: { type: 'string', description: 'YYYY-MM-DD' },
      group_id: { type: 'integer' },
    }),
    perm: 'payments',
  },
  {
    name: 'list_groups',
    description: 'Groups with teacher, room, price, student count, last lesson date and today\'s attendance status. Optional name filter.',
    input_schema: obj({ query: { type: 'string' } }),
    perm: 'groups',
  },
  {
    name: 'group_attendance',
    description: 'Attendance of one group for a month (default current): per student present/absent, rate, longest absence streak.',
    input_schema: obj({ group_id: { type: 'integer' }, month: { type: 'integer' }, year: { type: 'integer' } }, ['group_id']),
    perm: 'attendance',
  },
  {
    name: 'absent_today',
    description: 'Students marked absent on a date (default today) with group and parent phone, plus groups whose attendance is not marked yet.',
    input_schema: obj({ date: { type: 'string', description: 'YYYY-MM-DD' } }),
    perm: 'attendance',
  },
  {
    name: 'at_risk_students',
    description: 'Students likely to leave: 3+ absences in a row recently, or debt in both this and last month.',
    input_schema: obj({ limit: { type: 'integer' } }),
    perm: 'students',
  },
  {
    name: 'leads_summary',
    description: 'CRM leads in the last N days (default 30): counts by status and source, and leads not contacted yet.',
    input_schema: obj({ days: { type: 'integer' } }),
    perm: 'crm',
  },
  {
    name: 'teachers_overview',
    description: 'Teachers ranked by number of groups and students.',
    input_schema: obj({}),
    perm: 'teachers',
  },
];

@Injectable()
export class AssistantTools {
  constructor(
    private readonly payments: PaymentService,
    private readonly dashboard: DashboardService,
    private readonly attendance: AttendanceService,
    @InjectConnection() private readonly sequelize: Sequelize,
  ) {}

  /** Tool definitions for the API (without our internal `perm` field). */
  definitions(): Anthropic.Beta.BetaTool[] {
    return DEFS.map(({ perm, ...d }) => d);
  }

  async run(name: string, input: any, ctx: ToolCtx): Promise<unknown> {
    const def = DEFS.find((d) => d.name === name);
    if (!def) return { error: `unknown tool ${name}` };
    if (!this.allowed(def.perm, ctx)) return { error: "Bu bo'lim uchun ruxsatingiz yo'q" };
    const i = input && typeof input === 'object' ? input : {};
    switch (name) {
      case 'center_snapshot': return this.snapshot(ctx);
      case 'find_students': return this.findStudents(ctx, str(i.query), int(i.limit, 10, 1, 25));
      case 'student_card': return this.studentCard(ctx, int(i.student_id, 0, 0, 1e12));
      case 'list_debtors': return this.debtors(ctx, i);
      case 'payments_summary': return this.paymentsSummary(ctx, i);
      case 'list_groups': return this.groups(ctx, str(i.query));
      case 'group_attendance': return this.groupAttendance(ctx, i);
      case 'absent_today': return this.absent(ctx, str(i.date, 10));
      case 'at_risk_students': return this.atRisk(ctx, int(i.limit, 15, 1, 40));
      case 'leads_summary': return this.leads(ctx, int(i.days, 30, 1, 365));
      case 'teachers_overview': return this.teachers(ctx);
    }
    return { error: 'not implemented' };
  }

  private allowed(perm: string | undefined, ctx: ToolCtx) {
    if (!perm || ctx.role === 'director' || ctx.role === 'super_admin') return true;
    if (!ctx.permissions) return true; // legacy admins without a permission map
    return ctx.permissions[perm] === true;
  }

  private q<T = any>(sql: string, replacements: Record<string, unknown>): Promise<T[]> {
    return this.sequelize.query(sql, { replacements, type: QueryTypes.SELECT }) as Promise<T[]>;
  }

  /* ------------------------------------------------------------------------ */

  private async snapshot(ctx: ToolCtx) {
    const today = localDateStr();
    const [stats, cash, debt, status] = await Promise.all([
      this.dashboard.getStats(ctx.centerId),
      this.payments.getTodayStats(ctx.centerId),
      this.payments.getTotalDebt(undefined, undefined, ctx.centerId),
      this.attendance.todayStatus(today, ctx.centerId),
    ]);
    const counts = { marked: 0, partial: 0, unmarked: 0 };
    Object.values(status).forEach((s) => { counts[s] += 1; });
    return {
      date: today,
      students: stats.total_students,
      teachers: stats.total_teachers,
      groups: stats.total_groups,
      today_cash: { total: money(cash.total_amount), cash: money(cash.total_cash), card: money(cash.total_card), payments: cash.total_count },
      month_debt: { total: money(debt.total_debt), debtors: debt.debtors_count, billed_students: debt.total_students },
      today_attendance_groups: counts,
    };
  }

  private async findStudents(ctx: ToolCtx, query: string, limit: number) {
    if (query.length < 2) return { error: "Kamida 2 ta harf yoki raqam yozing" };
    const like = `%${query.replace(/[%_]/g, '')}%`;
    const digits = query.replace(/\D/g, '');
    const rows = await this.q(
      `SELECT s.id, s.first_name, s.last_name, s.phone_number,
              COALESCE(string_agg(DISTINCT g.name, ', ') FILTER (WHERE gs.left_date IS NULL), '') AS groups
         FROM students s
         LEFT JOIN group_students gs ON gs.student_id = s.id
         LEFT JOIN groups g ON g.id = gs.group_id
        WHERE (CAST(:center AS BIGINT) IS NULL OR s.center_id = CAST(:center AS BIGINT))
          AND ((s.first_name || ' ' || s.last_name) ILIKE :like OR (s.last_name || ' ' || s.first_name) ILIKE :like
               OR (:digits <> '' AND regexp_replace(COALESCE(s.phone_number, ''), '\\D', '', 'g') LIKE :digitsLike))
        GROUP BY s.id ORDER BY s.first_name, s.last_name LIMIT :limit`,
      { center: ctx.centerId ?? null, like, digits, digitsLike: `%${digits}%`, limit },
    );
    return { count: rows.length, students: rows.map((r) => ({ id: Number(r.id), name: `${r.first_name} ${r.last_name}`.trim(), phone: r.phone_number, groups: r.groups || null })) };
  }

  private async studentCard(ctx: ToolCtx, id: number) {
    if (!id) return { error: 'student_id kerak' };
    const [s] = await this.q(
      `SELECT s.id, s.first_name, s.last_name, s.phone_number,
              (SELECT p.phone_number FROM parent_students ps JOIN parents p ON p.id = ps.parent_id WHERE ps.student_id = s.id LIMIT 1) AS parent_phone
         FROM students s WHERE s.id = :id AND (CAST(:center AS BIGINT) IS NULL OR s.center_id = CAST(:center AS BIGINT))`,
      { id, center: ctx.centerId ?? null },
    );
    if (!s) return { error: 'Student topilmadi' };
    const [groups, debts, att] = await Promise.all([
      this.q(
        `SELECT g.id, g.name, g.monthly_price, gs.joined_date, gs.left_date
           FROM group_students gs JOIN groups g ON g.id = gs.group_id
          WHERE gs.student_id = :id ORDER BY gs.left_date NULLS FIRST, gs.joined_date DESC`,
        { id },
      ),
      this.payments.getStudentDebts(id, ctx.centerId),
      this.q(
        `SELECT COUNT(*) FILTER (WHERE is_present)::int AS present, COUNT(*) FILTER (WHERE NOT is_present)::int AS absent
           FROM attendances WHERE student_id = :id AND date >= :since`,
        { id, since: localDateStr(new Date(Date.now() - 30 * 86_400_000)) },
      ),
    ]);
    const d: any = debts;
    return {
      id: Number(s.id),
      name: `${s.first_name} ${s.last_name}`.trim(),
      phone: s.phone_number,
      parent_phone: s.parent_phone || null,
      groups: groups.map((g) => ({ id: Number(g.id), name: g.name, price: money(g.monthly_price), joined: g.joined_date, left: g.left_date || null })),
      total_debt: money((d.debts || []).reduce((a: number, x: any) => a + Number(x.amount || 0), 0)),
      debts: (d.debts || []).slice(0, 12).map((x: any) => ({ month: `${x.year}-${String(x.month).padStart(2, '0')}`, group: x.group_name, amount: money(x.amount), status: x.status })),
      last_payments: (d.paid_payments || []).slice(0, 6).map((x: any) => ({ month: `${x.year}-${String(x.month).padStart(2, '0')}`, group: x.group_name, amount: money(x.amount), method: x.payment_type, paid_at: x.paid_at ? localDateStr(new Date(x.paid_at)) : null })),
      attendance_30d: att[0] || { present: 0, absent: 0 },
    };
  }

  private async debtors(ctx: ToolCtx, i: any) {
    const now = new Date();
    const month = int(i.month, now.getMonth() + 1, 1, 12);
    const year = int(i.year, now.getFullYear(), 2020, now.getFullYear() + 1);
    const limit = int(i.limit, 20, 1, 50);
    const groupId = i.group_id ? Number(i.group_id) : null;
    let rows: any[] = await this.payments.getStudentsOverview(month, year, ctx.centerId);
    if (groupId) rows = rows.filter((r) => Number(r.group.id) === groupId);
    const owing = rows.filter((r) => r.debt > 0).sort((a, b) => b.debt - a.debt);
    return {
      month: `${year}-${String(month).padStart(2, '0')}`,
      debtors: owing.length,
      total_debt: money(owing.reduce((a, r) => a + r.debt, 0)),
      billed_students: rows.length,
      fully_paid: rows.filter((r) => r.status === 'paid').length,
      rows: owing.slice(0, limit).map((r) => ({
        student_id: r.student.id,
        name: `${r.student.first_name} ${r.student.last_name}`.trim(),
        phone: r.student.phone_number,
        group: r.group.name,
        price: money(r.effective_price),
        paid: money(r.paid_amount),
        debt: money(r.debt),
        missed_lessons_unpaid: r.overdue_lessons || 0,
      })),
    };
  }

  private async paymentsSummary(ctx: ToolCtx, i: any) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(i.date_from || '') ? i.date_from : localDateStr();
    const to = /^\d{4}-\d{2}-\d{2}$/.test(i.date_to || '') ? i.date_to : from;
    const list: any[] = await this.payments.findAll(
      i.group_id ? Number(i.group_id) : undefined, undefined, undefined, undefined, undefined, undefined, from, to, ctx.centerId,
    );
    const got = list.filter((p) => p.status === 'paid' || p.status === 'partial');
    const by: Record<string, { count: number; amount: number }> = {};
    let cash = 0, card = 0;
    for (const p of got) {
      const t = p.payment_type || 'boshqa';
      const a = Number(p.amount) || 0;
      (by[t] ||= { count: 0, amount: 0 });
      by[t].count += 1; by[t].amount += a;
      if (t === 'yarim_naqt_yarim_karta') { cash += Number(p.cash_amount) || 0; card += Number(p.card_amount) || 0; }
      else if (t === 'karta' || t === 'click') card += a;
      else cash += a;
    }
    return {
      period: from === to ? from : `${from}..${to}`,
      count: got.length,
      total: money(got.reduce((a, p) => a + Number(p.amount || 0), 0)),
      cash: money(cash),
      non_cash: money(card),
      by_method: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { count: v.count, amount: money(v.amount) }])),
      latest: got.slice(0, 10).map((p) => ({
        student: p.student ? `${p.student.first_name} ${p.student.last_name}`.trim() : null,
        group: p.group?.name || null,
        amount: money(p.amount),
        method: p.payment_type,
        for_month: `${p.year}-${String(p.month).padStart(2, '0')}`,
        paid_at: p.paid_at ? new Date(p.paid_at).toISOString().slice(0, 16).replace('T', ' ') : null,
      })),
    };
  }

  private async groups(ctx: ToolCtx, query: string) {
    const rows = await this.q(
      `SELECT g.id, g.name, g.monthly_price, g.closed_at, r.name AS room,
              TRIM(COALESCE(t.first_name, '') || ' ' || COALESCE(t.last_name, '')) AS teacher,
              (SELECT COUNT(*) FROM group_students gs WHERE gs.group_id = g.id AND gs.left_date IS NULL AND gs.is_trial = false)::int AS students,
              (SELECT MAX(l.date) FROM group_lessons l WHERE l.group_id = g.id)::date AS last_lesson
         FROM groups g
         LEFT JOIN rooms r ON r.id = g.room_id
         LEFT JOIN teachers t ON t.id = g.teacher_id
        WHERE (CAST(:center AS BIGINT) IS NULL OR g.center_id = CAST(:center AS BIGINT))
          AND (:q = '' OR g.name ILIKE :like)
        ORDER BY g.name LIMIT 60`,
      { center: ctx.centerId ?? null, q: query, like: `%${query.replace(/[%_]/g, '')}%` },
    );
    const status = await this.attendance.todayStatus(localDateStr(), ctx.centerId);
    const today = localDateStr();
    return {
      count: rows.length,
      groups: rows.map((g) => ({
        id: Number(g.id), name: g.name, teacher: g.teacher || null, room: g.room || null,
        price: money(g.monthly_price), students: g.students,
        last_lesson: g.last_lesson, schedule_ended: !!g.last_lesson && String(g.last_lesson) < today, closed: !!g.closed_at,
        today: status[String(g.id)] || 'no_lesson',
      })),
    };
  }

  private async groupAttendance(ctx: ToolCtx, i: any) {
    const groupId = int(i.group_id, 0, 0, 1e12);
    const [g] = await this.q(
      `SELECT id, name FROM groups WHERE id = :id AND (CAST(:center AS BIGINT) IS NULL OR center_id = CAST(:center AS BIGINT))`,
      { id: groupId, center: ctx.centerId ?? null },
    );
    if (!g) return { error: 'Guruh topilmadi' };
    const now = new Date();
    const month = int(i.month, now.getMonth() + 1, 1, 12);
    const year = int(i.year, now.getFullYear(), 2020, now.getFullYear() + 1);
    const grid: any = await this.attendance.monthlyGrid(groupId, year, month);
    const students = await this.q(
      `SELECT s.id, s.first_name, s.last_name FROM group_students gs JOIN students s ON s.id = gs.student_id
        WHERE gs.group_id = :id AND gs.left_date IS NULL ORDER BY s.first_name`,
      { id: groupId },
    );
    const lessons = [...(grid.lessons || [])].sort((a: any, b: any) => String(a.date).localeCompare(String(b.date)));
    const today = localDateStr();
    const past = lessons.filter((l: any) => String(l.date).slice(0, 10) <= today);
    return {
      group: g.name,
      month: `${year}-${String(month).padStart(2, '0')}`,
      lessons_total: lessons.length,
      lessons_held: past.length,
      students: students.map((s) => {
        let present = 0, absent = 0, streak = 0, maxStreak = 0;
        for (const l of past) {
          const c = grid.attendance?.[l.id]?.[s.id];
          if (!c) continue;
          if (c.is_present) { present++; streak = 0; } else { absent++; streak++; maxStreak = Math.max(maxStreak, streak); }
        }
        const marked = present + absent;
        return { name: `${s.first_name} ${s.last_name}`.trim(), present, absent, rate: marked ? Math.round((present / marked) * 100) : null, absence_streak: maxStreak };
      }),
    };
  }

  private async absent(ctx: ToolCtx, date: string) {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : localDateStr();
    const { start, end } = dayRange(day);
    const rows = await this.q(
      `SELECT s.first_name, s.last_name, g.name AS group_name, a.reason,
              (SELECT p.phone_number FROM parent_students ps JOIN parents p ON p.id = ps.parent_id WHERE ps.student_id = s.id LIMIT 1) AS parent_phone
         FROM attendances a
         JOIN group_lessons l ON l.id = a.lesson_id
         JOIN groups g ON g.id = l.group_id
         JOIN students s ON s.id = a.student_id
        WHERE a.is_present = false AND l.date >= :start AND l.date < :end
          AND (CAST(:center AS BIGINT) IS NULL OR g.center_id = CAST(:center AS BIGINT))
        ORDER BY g.name, s.first_name LIMIT 80`,
      { start, end, center: ctx.centerId ?? null },
    );
    const status = await this.attendance.todayStatus(day, ctx.centerId);
    const unmarkedIds = Object.entries(status).filter(([, v]) => v === 'unmarked').map(([k]) => Number(k));
    const unmarked = unmarkedIds.length
      ? await this.q(`SELECT name FROM groups WHERE id IN (:ids) ORDER BY name`, { ids: unmarkedIds })
      : [];
    return {
      date: day,
      absent: rows.map((r) => ({ name: `${r.first_name} ${r.last_name}`.trim(), group: r.group_name, reason: r.reason || null, parent_phone: r.parent_phone || null })),
      groups_not_marked: unmarked.map((g) => g.name),
    };
  }

  private async atRisk(ctx: ToolCtx, limit: number) {
    const since = localDateStr(new Date(Date.now() - 60 * 86_400_000));
    const rows = await this.q(
      `SELECT a.student_id, s.first_name, s.last_name, g.name AS group_name, a.is_present, l.date
         FROM attendances a
         JOIN group_lessons l ON l.id = a.lesson_id
         JOIN groups g ON g.id = l.group_id
         JOIN students s ON s.id = a.student_id
         JOIN group_students gs ON gs.student_id = a.student_id AND gs.group_id = g.id AND gs.left_date IS NULL
        WHERE l.date >= :since AND (CAST(:center AS BIGINT) IS NULL OR g.center_id = CAST(:center AS BIGINT))
        ORDER BY a.student_id, g.id, l.date DESC`,
      { since, center: ctx.centerId ?? null },
    );
    // Current absence streak per student and group (most recent lessons first).
    const streaks = new Map<string, { id: number; name: string; group: string; streak: number; open: boolean }>();
    for (const r of rows) {
      const key = `${r.student_id}:${r.group_name}`;
      let e = streaks.get(key);
      if (!e) { e = { id: Number(r.student_id), name: `${r.first_name} ${r.last_name}`.trim(), group: r.group_name, streak: 0, open: true }; streaks.set(key, e); }
      if (!e.open) continue;
      if (r.is_present) e.open = false; else e.streak++;
    }
    const absent = [...streaks.values()].filter((e) => e.streak >= 3).sort((a, b) => b.streak - a.streak);

    const now = new Date();
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const [cur, last] = await Promise.all([
      this.payments.getStudentsOverview(now.getMonth() + 1, now.getFullYear(), ctx.centerId),
      this.payments.getStudentsOverview(prev.getMonth() + 1, prev.getFullYear(), ctx.centerId),
    ]);
    const lastDebt = new Map<number, number>();
    for (const r of last as any[]) if (r.debt > 0) lastDebt.set(r.student.id, (lastDebt.get(r.student.id) || 0) + r.debt);
    const twoMonths = new Map<number, { id: number; name: string; debt: number }>();
    for (const r of cur as any[]) {
      if (r.debt > 0 && lastDebt.has(r.student.id)) {
        const e = twoMonths.get(r.student.id) || { id: r.student.id, name: `${r.student.first_name} ${r.student.last_name}`.trim(), debt: lastDebt.get(r.student.id)! };
        e.debt += r.debt;
        twoMonths.set(r.student.id, e);
      }
    }
    return {
      absent_in_a_row: absent.slice(0, limit).map(({ open, ...e }) => e),
      debt_two_months: [...twoMonths.values()].sort((a, b) => b.debt - a.debt).slice(0, limit).map((e) => ({ ...e, debt: money(e.debt) })),
    };
  }

  private async leads(ctx: ToolCtx, days: number) {
    const since = new Date(Date.now() - days * 86_400_000);
    const p = { since, center: ctx.centerId ?? null };
    const where = `l.created_at >= :since AND (CAST(:center AS BIGINT) IS NULL OR l.center_id = CAST(:center AS BIGINT))`;
    const [byStatus, bySource, waiting] = await Promise.all([
      this.q(`SELECT l.status, COUNT(*)::int AS n FROM leads l WHERE ${where} GROUP BY l.status ORDER BY n DESC`, p),
      this.q(`SELECT COALESCE(src.name, l.source_platform, 'nomaʼlum') AS source, COUNT(*)::int AS n,
                     COUNT(*) FILTER (WHERE l.status = 'enrolled')::int AS enrolled
                FROM leads l LEFT JOIN lead_sources src ON src.id = l.source_id WHERE ${where} GROUP BY 1 ORDER BY n DESC LIMIT 10`, p),
      this.q(`SELECT l.first_name, l.last_name, l.phone_number, l.created_at::date AS created FROM leads l
               WHERE ${where} AND l.status = 'new' ORDER BY l.created_at LIMIT 15`, p),
    ]);
    const total = byStatus.reduce((a, r) => a + r.n, 0);
    return {
      days, total,
      by_status: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
      by_source: bySource,
      not_contacted: waiting.map((w) => ({ name: `${w.first_name || ''} ${w.last_name || ''}`.trim(), phone: w.phone_number, since: w.created })),
    };
  }

  private async teachers(ctx: ToolCtx) {
    const [byGroups, byStudents] = await Promise.all([
      this.dashboard.getTopTeachersByGroups(10, ctx.centerId),
      this.dashboard.getTopTeachersByStudents(10, ctx.centerId),
    ]);
    const name = (t: any) => `${t.first_name} ${t.last_name}`.trim();
    return {
      by_groups: (byGroups as any[]).map((t) => ({ name: name(t), groups: t.total_groups, main: t.main_groups, support: t.support_groups })),
      by_students: (byStudents as any[]).map((t) => ({ name: name(t), students: t.total_students, groups: t.total_groups })),
    };
  }
}
