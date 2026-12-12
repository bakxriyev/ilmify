import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize';
import { localDateStr } from '../../common/time';
import { int, SqlService, text } from '../../common/sql-service';
import { FeaturesService } from '../features/features.service';
import { DAY_TYPES, LmsService, LOCAL_DAY } from './lms.service';
import { MockService } from '../mock/mock.service';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

const monthRange = (month?: string) => {
  const m = /^\d{4}-\d{2}$/.test(String(month || '')) ? String(month) : localDateStr().slice(0, 7);
  const [y, mo] = m.split('-').map(Number);
  const next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  return { month: m, from: `${m}-01`, to: `${next}-01` };
};

/** Lesson days of a group (holiday, exam, which unit) and the marks grid. */
@Injectable()
export class ScheduleService extends SqlService {
  constructor(
    @InjectConnection() db: Sequelize,
    private readonly features: FeaturesService,
    private readonly lms: LmsService,
    private readonly mock: MockService,
  ) {
    super(db);
  }

  private shapeLesson(l: any) {
    return {
      id: Number(l.id),
      date: typeof l.day === 'string' ? l.day : localDateStr(new Date(l.day)),
      start_time: l.start_time ? String(l.start_time).slice(0, 5) : l.time ? String(l.time).slice(0, 5) : null,
      end_time: l.end_time ? String(l.end_time).slice(0, 5) : null,
      day_type: l.day_type || 'lesson',
      note: l.day_note || null,
      unit: l.lms_unit_id ? { id: Number(l.lms_unit_id), code: l.unit_code || '', title: l.unit_title || '', theme: l.unit_theme || 'green' } : null,
      attendance: Number(l.att) || 0,
      homework: Number(l.hw) || 0,
    };
  }

  private lessonsSql(where: string) {
    return `SELECT l.*, to_char(${LOCAL_DAY('l.date')}, 'YYYY-MM-DD') AS day, u.code AS unit_code, u.title AS unit_title, u.theme AS unit_theme,
                   (SELECT COUNT(*) FROM attendances a WHERE a.lesson_id = l.id) AS att,
                   (SELECT COUNT(*) FROM hw_assignments h WHERE h.lesson_id = l.id) AS hw
              FROM group_lessons l LEFT JOIN lms_units u ON u.id = l.lms_unit_id
             WHERE ${where}
             ORDER BY l.date, l.start_time NULLS LAST, l.id`;
  }

  /** A month of a group's lesson days. Staff read; the admin edits. */
  async month(req: any, groupId: number, monthRaw?: string) {
    this.assertStaff(req);
    const g = await this.assertGroup(req, groupId);
    const { month, from, to } = monthRange(monthRaw);
    const rows = await this.q(
      this.lessonsSql(`l.group_id = :g AND ${LOCAL_DAY('l.date')} >= CAST(:from AS DATE) AND ${LOCAL_DAY('l.date')} < CAST(:to AS DATE)`),
      { g: groupId, from, to },
    );
    const f = await this.features.get(Number(g.center_id));
    const counts = { lesson: 0, holiday: 0, exam: 0, revision: 0 } as Record<string, number>;
    for (const r of rows) counts[r.day_type || 'lesson'] = (counts[r.day_type || 'lesson'] || 0) + 1;
    return {
      group: { id: Number(g.id), name: g.name },
      month,
      homework_mode: f.homework_mode,
      counts,
      lessons: rows.map((l) => this.shapeLesson(l)),
    };
  }

  private async lessonOf(req: any, id: number) {
    const l = await this.one(`SELECT * FROM group_lessons WHERE id = :id`, { id });
    if (!l) throw new NotFoundException('Dars topilmadi');
    await this.assertGroup(req, Number(l.group_id));
    return l;
  }

  private async checkUnit(centerId: number, unitId: any) {
    if (unitId === null || unitId === '' || unitId === undefined) return null;
    const id = int(unitId, 'Unit', 1);
    const u = await this.one(`SELECT id FROM lms_units WHERE id = :id AND center_id = :c`, { id, c: centerId });
    if (!u) throw new BadRequestException('Unit topilmadi');
    return id;
  }

  /** Change one day: its kind (lesson / holiday / exam / revision), unit, note, date or time. */
  async updateLesson(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    await this.lessonOf(req, id);
    const sets: string[] = [];
    const r: any = { id };
    if (body && 'day_type' in body) {
      if (!(DAY_TYPES as readonly string[]).includes(body.day_type)) throw new BadRequestException('Kun turi noto‘g‘ri');
      r.dt = body.day_type;
      sets.push('day_type = :dt');
      // A holiday teaches nothing.
      if (body.day_type === 'holiday') sets.push('lms_unit_id = NULL');
    }
    if (body && 'lms_unit_id' in body && body.day_type !== 'holiday') {
      r.u = await this.checkUnit(c, body.lms_unit_id);
      sets.push('lms_unit_id = :u');
    }
    if (body && 'note' in body) {
      r.n = text(body.note, 200) || null;
      sets.push('day_note = :n');
    }
    if (body && 'date' in body) {
      if (!DAY_RE.test(String(body.date))) throw new BadRequestException('Sana noto‘g‘ri');
      r.d = body.date;
      sets.push(`date = (CAST(:d AS DATE)::timestamp AT TIME ZONE 'UTC')`);
    }
    for (const k of ['start_time', 'end_time'] as const) {
      if (body && k in body) {
        const v = body[k] ? String(body[k]) : null;
        if (v && !TIME_RE.test(v)) throw new BadRequestException('Vaqt noto‘g‘ri (SS:DD)');
        r[k] = v;
        sets.push(`${k} = :${k}`);
        if (k === 'start_time' && v) sets.push('time = :start_time');
      }
    }
    if (!sets.length) throw new BadRequestException('O‘zgartirish yo‘q');
    await this.exec(`UPDATE group_lessons SET ${sets.join(', ')} WHERE id = :id`, r);
    const row = await this.one(this.lessonsSql('l.id = :id'), { id });
    return this.shapeLesson(row);
  }

  /** Several days at once, e.g. a week of holidays. */
  async bulk(req: any, body: any) {
    this.assertAdmin(req);
    const ids = (Array.isArray(body?.ids) ? body.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 200);
    if (!ids.length) throw new BadRequestException('Kunlarni tanlang');
    const patch: any = {};
    for (const k of ['day_type', 'note', 'lms_unit_id']) if (body && k in body) patch[k] = body[k];
    const out: any[] = [];
    for (const id of ids) out.push(await this.updateLesson(req, id, patch));
    return out;
  }

  /** An extra lesson day (make-up class, exam on a free day). */
  async addLesson(req: any, groupId: number, body: any) {
    const c = this.assertAdmin(req);
    const g = await this.assertGroup(req, groupId);
    if (!DAY_RE.test(String(body?.date))) throw new BadRequestException('Sanani tanlang');
    const dayType = (DAY_TYPES as readonly string[]).includes(body?.day_type) ? body.day_type : 'lesson';
    const unitId = dayType === 'holiday' ? null : await this.checkUnit(c, body?.lms_unit_id);
    const tpl = await this.one(
      `SELECT time, start_time, end_time, parity, weekdays, room_id FROM group_lessons WHERE group_id = :g ORDER BY date DESC LIMIT 1`,
      { g: groupId },
    );
    const start = body?.start_time ? String(body.start_time) : tpl?.start_time || tpl?.time || '09:00';
    const end = body?.end_time ? String(body.end_time) : tpl?.end_time || null;
    if (!TIME_RE.test(String(start)) || (end && !TIME_RE.test(String(end)))) throw new BadRequestException('Vaqt noto‘g‘ri (SS:DD)');
    const row = await this.one(
      `INSERT INTO group_lessons (group_id, date, time, start_time, end_time, parity, weekdays, room_id, day_type, lms_unit_id, day_note)
       VALUES (:g, (CAST(:d AS DATE)::timestamp AT TIME ZONE 'UTC'), :t, :t, :e, :p, :w, :room, :dt, :u, :n) RETURNING id`,
      {
        g: groupId,
        d: body.date,
        t: start,
        e: end,
        p: tpl?.parity || g.parity || 'everyday',
        w: tpl?.weekdays || null,
        room: tpl?.room_id || g.room_id || null,
        dt: dayType,
        u: unitId,
        n: text(body?.note, 200) || null,
      },
    );
    const l = await this.one(this.lessonsSql('l.id = :id'), { id: row.id });
    return this.shapeLesson(l);
  }

  /** Lesson weekdays of a group (JS getUTCDay numbers): odd Mon/Wed/Fri, even Tue/Thu/Sat, everyday Mon–Fri or Mon–Sat. */
  private static weekdaysOf(parity?: string | null, weekdays?: string | null) {
    if (parity === 'odd') return [1, 3, 5];
    if (parity === 'even') return [2, 4, 6];
    return weekdays === 'mon-fri' ? [1, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6];
  }

  /**
   * One make-up lesson for a lost day: on the group's next lesson weekday after its last lesson, so the
   * month keeps its number of lessons. Returns the new day, or null for a group with no lessons.
   */
  private async appendMakeup(groupId: number, note: string) {
    const last = await this.one(
      `SELECT to_char(${LOCAL_DAY('date')}, 'YYYY-MM-DD') AS day, time, start_time, end_time, parity, weekdays, room_id
         FROM group_lessons WHERE group_id = :g ORDER BY date DESC, id DESC LIMIT 1`,
      { g: groupId },
    );
    if (!last) return null;
    const days = ScheduleService.weekdaysOf(last.parity, last.weekdays);
    const d = new Date(`${last.day}T00:00:00Z`);
    for (let i = 0; i < 14; i++) {
      d.setUTCDate(d.getUTCDate() + 1);
      if (days.includes(d.getUTCDay())) break;
    }
    const day = d.toISOString().slice(0, 10);
    await this.exec(
      `INSERT INTO group_lessons (group_id, date, time, start_time, end_time, parity, weekdays, room_id, day_type, day_note)
       VALUES (:g, (CAST(:d AS DATE)::timestamp AT TIME ZONE 'UTC'), :t, :st, :e, :p, :w, :room, 'lesson', :n)`,
      { g: groupId, d: day, t: last.time || last.start_time, st: last.start_time || last.time, e: last.end_time, p: last.parity, w: last.weekdays, room: last.room_id, n: note.slice(0, 200) || null },
    );
    return day;
  }

  /**
   * A day off for the whole center (a holiday): every open group's lesson on those days becomes a
   * day off. With makeup, each group gets the lost lesson back at the end of its schedule.
   * With undo, those days become lessons again (make-up lessons already added stay; remove them by hand).
   */
  async centerDayOff(req: any, body: any) {
    const c = this.assertAdmin(req);
    const dates: string[] = [...new Set<string>((Array.isArray(body?.dates) ? body.dates : [body?.date]).map(String).filter((d: string) => DAY_RE.test(d)))].slice(0, 31);
    if (!dates.length) throw new BadRequestException('Sanani tanlang');
    const undo = body?.undo === true;
    const note = text(body?.note, 200) || (undo ? '' : 'Dam olish kuni');
    const groupIds = (Array.isArray(body?.group_ids) ? body.group_ids : []).map(Number).filter((n: number) => n > 0);
    const rows = await this.q(
      `UPDATE group_lessons l SET day_type = :dt, day_note = :n${undo ? '' : ', lms_unit_id = NULL'}
         FROM groups g
        WHERE g.id = l.group_id AND g.center_id = :c AND g.closed_at IS NULL
          AND ${LOCAL_DAY('l.date')} = ANY(CAST(:dates AS DATE[]))
          AND l.day_type ${undo ? "= 'holiday'" : "<> 'holiday'"}
          ${groupIds.length ? 'AND l.group_id IN (:gids)' : ''}
      RETURNING l.id, l.group_id, g.name`,
      { c, dt: undo ? 'lesson' : 'holiday', n: note || null, dates: `{${dates.join(',')}}`, gids: groupIds.length ? groupIds : [0] },
    );
    const byGroup = new Map<number, { id: number; name: string; days: number; makeup: string[] }>();
    for (const r of rows) {
      const g = byGroup.get(Number(r.group_id)) || { id: Number(r.group_id), name: r.name, days: 0, makeup: [] };
      g.days++;
      byGroup.set(g.id, g);
    }
    if (!undo && body?.makeup === true) {
      for (const g of byGroup.values()) {
        for (let i = 0; i < g.days; i++) {
          const day = await this.appendMakeup(g.id, `${note} o‘rniga`);
          if (day) g.makeup.push(day);
        }
      }
    }
    return { changed: rows.length, groups: [...byGroup.values()] };
  }

  /** One group's day off with its lesson moved to the end of the schedule. */
  async dayOffWithMakeup(req: any, id: number, body: any) {
    this.assertAdmin(req);
    const l = await this.lessonOf(req, id);
    const before = await this.one(`SELECT day_type FROM group_lessons WHERE id = :id`, { id });
    const updated = await this.updateLesson(req, id, { day_type: 'holiday', note: body?.note });
    let makeup: string | null = null;
    if (before?.day_type !== 'holiday') makeup = await this.appendMakeup(Number(l.group_id), `${text(body?.note, 150) || 'Dam olish'} o‘rniga`);
    return { lesson: updated, makeup };
  }

  async removeLesson(req: any, id: number) {
    this.assertAdmin(req);
    await this.lessonOf(req, id);
    const used = await this.one(
      `SELECT (SELECT COUNT(*) FROM attendances WHERE lesson_id = :id) + (SELECT COUNT(*) FROM hw_assignments WHERE lesson_id = :id) AS n`,
      { id },
    );
    if (Number(used?.n) > 0) throw new BadRequestException('Bu kunda davomat yoki uy ishi bor. O‘chirish o‘rniga “Dam olish” qilib belgilang.');
    await this.exec(`DELETE FROM group_lessons WHERE id = :id`, { id });
    return { deleted: true };
  }

  /**
   * Puts units on lesson days in order: from a date, every "lesson" day without a unit gets the
   * next unit of the chosen level (or the given list).
   */
  async autoUnits(req: any, groupId: number, body: any) {
    const c = this.assertAdmin(req);
    await this.assertGroup(req, groupId);
    const from = DAY_RE.test(String(body?.from)) ? String(body.from) : localDateStr();
    let unitIds: number[] = (Array.isArray(body?.unit_ids) ? body.unit_ids : []).map(Number).filter((n: number) => n > 0);
    if (!unitIds.length) {
      const lv = Number(body?.level_id) || 0;
      if (!lv) throw new BadRequestException('Darajani yoki unitlarni tanlang');
      unitIds = (await this.q(`SELECT id FROM lms_units WHERE center_id = :c AND level_id = :lv ORDER BY sort, id`, { c, lv })).map((r) => Number(r.id));
    } else {
      const own = new Set((await this.q(`SELECT id FROM lms_units WHERE center_id = :c AND id IN (:ids)`, { c, ids: unitIds })).map((r) => Number(r.id)));
      unitIds = unitIds.filter((id) => own.has(id));
    }
    if (!unitIds.length) throw new BadRequestException('Bu darajada unit yo‘q');
    const overwrite = body?.overwrite === true;
    const days = await this.q(
      `SELECT id FROM group_lessons
        WHERE group_id = :g AND day_type IN ('lesson', 'revision') AND ${LOCAL_DAY('date')} >= CAST(:from AS DATE)
          ${overwrite ? '' : 'AND lms_unit_id IS NULL'}
        ORDER BY date, id LIMIT :n`,
      { g: groupId, from, n: unitIds.length },
    );
    for (let i = 0; i < days.length; i++) await this.exec(`UPDATE group_lessons SET lms_unit_id = :u WHERE id = :id`, { u: unitIds[i], id: days[i].id });
    return { assigned: days.length, units: unitIds.length };
  }

  /* ================================================================ marks */

  /**
   * Students × lesson days of a month. Each cell has attendance and the homework result of that
   * day (the unit's percent in "units" mode, the teacher's grade in "simple" mode).
   */
  /**
   * The month grid of a group: attendance, homework and IELTS mock results by day.
   * `staff` false hides mock bands that are not published yet (the student and parent view).
   */
  async marks(req: any, groupId: number, monthRaw?: string, staff = true) {
    this.assertStaff(req);
    const g = await this.assertGroup(req, groupId);
    const f = await this.features.get(Number(g.center_id));
    const { month, from, to } = monthRange(monthRaw);
    const lessons = await this.q(
      `SELECT l.id, to_char(${LOCAL_DAY('l.date')}, 'YYYY-MM-DD') AS day, l.day_type, l.lms_unit_id, u.code, u.title
         FROM group_lessons l LEFT JOIN lms_units u ON u.id = l.lms_unit_id
        WHERE l.group_id = :g AND ${LOCAL_DAY('l.date')} >= CAST(:from AS DATE) AND ${LOCAL_DAY('l.date')} < CAST(:to AS DATE)
        ORDER BY l.date, l.id`,
      { g: groupId, from, to },
    );
    const students = await this.q(
      `SELECT s.id, s.first_name, s.last_name, s.photo, to_char(gs.joined_date, 'YYYY-MM-DD') AS joined
         FROM group_students gs JOIN students s ON s.id = gs.student_id
        WHERE gs.group_id = :g AND gs.left_date IS NULL AND gs.is_trial = false ORDER BY s.first_name, s.last_name`,
      { g: groupId },
    );
    const sIds = students.map((s) => Number(s.id));
    const lIds = lessons.map((l) => Number(l.id));
    const att = lIds.length && sIds.length
      ? await this.q(`SELECT student_id, lesson_id, is_present FROM attendances WHERE lesson_id IN (:l) AND student_id IN (:s)`, { l: lIds, s: sIds })
      : [];
    const attMap = new Map(att.map((a) => [`${a.student_id}:${a.lesson_id}`, !!a.is_present]));

    const score = new Map<string, number | null>();
    if (f.homework_mode === 'units') {
      const unitIds = [...new Set(lessons.map((l) => Number(l.lms_unit_id)).filter(Boolean))];
      const st = await this.lms.structure(unitIds);
      const agg = await this.lms.answerAgg(sIds, this.lms.allTaskIds(st));
      for (const sid of sIds) for (const uid of unitIds) score.set(`${sid}:u${uid}`, this.lms.unitPct(st.get(uid), sid, agg));
    } else if (f.homework_mode === 'simple' && lIds.length) {
      const hw = await this.q(
        `SELECT a.lesson_id, s.student_id, s.status, s.grade FROM hw_assignments a JOIN hw_submissions s ON s.assignment_id = a.id WHERE a.lesson_id IN (:l)`,
        { l: lIds },
      );
      for (const h of hw) score.set(`${h.student_id}:l${h.lesson_id}`, h.status === 'reviewed' ? Number(h.grade) : -1);
      const withHw = await this.q(`SELECT DISTINCT lesson_id FROM hw_assignments WHERE lesson_id IN (:l)`, { l: lIds });
      for (const w of withHw) for (const sid of sIds) if (!score.has(`${sid}:l${w.lesson_id}`)) score.set(`${sid}:l${w.lesson_id}`, null);
    }

    const mocks = await this.mock.journalMocks(sIds, from, to, staff);
    const today = localDateStr();
    const rows = students.map((s) => {
      const sid = Number(s.id);
      const vals: number[] = [];
      const cells = lessons.map((l) => {
        const present = attMap.has(`${sid}:${l.id}`) ? attMap.get(`${sid}:${l.id}`)! : null;
        let hw: number | null | undefined;
        if (f.homework_mode === 'units' && l.lms_unit_id) hw = l.day <= today ? (score.get(`${sid}:u${l.lms_unit_id}`) ?? null) : undefined;
        else if (f.homework_mode === 'simple' && score.has(`${sid}:l${l.id}`)) hw = score.get(`${sid}:l${l.id}`);
        // Every lesson up to today counts: no result there is a 0, not a blank. Holidays and days
        // before the student joined the group stay blank.
        const counts = f.homework_mode !== 'off' && l.day <= today && l.day_type !== 'holiday' && !(s.joined && l.day < s.joined);
        if (hw === undefined && counts) hw = null;
        if (!counts && hw === null) hw = undefined;
        if (typeof hw === 'number' && hw >= 0) vals.push(hw);
        else if (hw === null) vals.push(0);
        // hw: undefined = nothing to show that day; null = not done (0); -1 = handed in, not graded yet.
        return { lesson_id: Number(l.id), present, hw: hw === undefined ? undefined : hw };
      });
      return {
        student: { id: sid, first_name: s.first_name, last_name: s.last_name, photo: s.photo || null },
        cells,
        avg: vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null,
        mocks: mocks[sid] || [],
      };
    });
    return {
      group: { id: Number(g.id), name: g.name },
      month,
      mode: f.homework_mode,
      unlock_percent: f.unlock_percent,
      lessons: lessons.map((l) => ({
        id: Number(l.id),
        date: l.day,
        day_type: l.day_type,
        unit: l.lms_unit_id ? { id: Number(l.lms_unit_id), code: l.code || '', title: l.title || '' } : null,
        future: l.day > today,
      })),
      rows,
    };
  }

  /** One student's marks across their groups (student / parent view). */
  async studentMarks(req: any, studentIdRaw?: any, monthRaw?: string) {
    const { studentId } = await this.resolveStudent(req, studentIdRaw);
    const groups = await this.q(
      `SELECT g.id, g.name FROM group_students gs JOIN groups g ON g.id = gs.group_id WHERE gs.student_id = :s AND gs.left_date IS NULL ORDER BY gs.id`,
      { s: studentId },
    );
    // Reuse the group grid with staff rights is not possible here, so build a per-student copy.
    const out: any[] = [];
    for (const g of groups) {
      const fake = { ...req, user: { ...req.user, principal: 'admin' } };
      const grid = await this.marks(fake, Number(g.id), monthRaw, false);
      const row = grid.rows.find((r: any) => r.student.id === studentId);
      out.push({
        group: grid.group,
        month: grid.month,
        mode: grid.mode,
        lessons: grid.lessons,
        cells: row?.cells || [],
        avg: row?.avg ?? null,
        // Only the student's own IELTS mocks: classmates' bands stay private.
        mocks: row?.mocks || [],
        // The whole group's homework results: the journal shows everyone's percent, like attendance.
        rows: grid.rows.map((r: any) => ({ student_id: r.student.id, avg: r.avg, cells: r.cells.map((c: any) => ({ lesson_id: c.lesson_id, hw: c.hw })) })),
        group_avg: (() => {
          const v = grid.rows.map((r: any) => r.avg).filter((x: any) => typeof x === 'number');
          return v.length ? Math.round(v.reduce((a: number, b: number) => a + b, 0) / v.length) : null;
        })(),
      });
    }
    return out;
  }
}
