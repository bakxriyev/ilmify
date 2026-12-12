import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize';
import { int, SqlService, text } from '../../common/sql-service';
import { FamilyService } from '../telegram-bot/family.service';
import { CoinsService } from '../coins/coins.service';
import { FeaturesService } from '../features/features.service';

export interface Attachment {
  name: string;
  url: string;
  type: string;
  size: number;
}

const toAttachments = (files?: Express.Multer.File[]): Attachment[] =>
  (files || []).map((f) => ({
    name: Buffer.from(f.originalname || 'fayl', 'latin1').toString('utf8').slice(0, 160),
    url: `uploads/homework/${f.filename}`,
    type: f.mimetype,
    size: f.size,
  }));

/**
 * Homework, mode 1 ("simple"): the teacher writes a task for a lesson and attaches files;
 * each student answers with text and files; the teacher grades or sends it back.
 */
@Injectable()
export class HomeworkService extends SqlService implements OnModuleInit {
  constructor(
    @InjectConnection() db: Sequelize,
    private readonly features: FeaturesService,
    private readonly coins: CoinsService,
    @Optional() private readonly family?: FamilyService,
  ) {
    super(db);
  }

  async onModuleInit() {
    const sql = [
      `CREATE TABLE IF NOT EXISTS hw_assignments (
        id SERIAL PRIMARY KEY,
        center_id INTEGER NOT NULL,
        group_id INTEGER NOT NULL,
        lesson_id INTEGER,
        teacher_id INTEGER,
        created_by_kind VARCHAR(16),
        title VARCHAR(200) NOT NULL,
        body TEXT,
        attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
        due_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS hw_assignments_group ON hw_assignments (group_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS hw_assignments_lesson ON hw_assignments (lesson_id)`,
      `CREATE TABLE IF NOT EXISTS hw_submissions (
        id SERIAL PRIMARY KEY,
        center_id INTEGER NOT NULL,
        assignment_id INTEGER NOT NULL REFERENCES hw_assignments(id) ON DELETE CASCADE,
        student_id BIGINT NOT NULL,
        text TEXT,
        attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
        status VARCHAR(16) NOT NULL DEFAULT 'submitted',
        grade INTEGER,
        feedback TEXT,
        submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        reviewed_at TIMESTAMPTZ,
        reviewed_by INTEGER,
        UNIQUE (assignment_id, student_id)
      )`,
    ];
    for (const s of sql) await this.exec(s);
  }

  private shapeA(a: any) {
    return {
      id: Number(a.id),
      group_id: Number(a.group_id),
      lesson_id: a.lesson_id ? Number(a.lesson_id) : null,
      title: a.title,
      body: a.body || '',
      attachments: a.attachments || [],
      due_at: a.due_at,
      created_at: a.created_at,
      updated_at: a.updated_at,
      ...(a.lesson_date !== undefined ? { lesson_date: a.lesson_date } : {}),
      ...(a.group_name !== undefined ? { group_name: a.group_name } : {}),
      ...(a.teacher_first !== undefined ? { teacher: [a.teacher_first, a.teacher_last].filter(Boolean).join(' ') || null } : {}),
      ...(a.submitted !== undefined ? { stats: { submitted: Number(a.submitted) || 0, reviewed: Number(a.reviewed) || 0, students: Number(a.students) || 0 } } : {}),
    };
  }

  private shapeS(s: any) {
    if (!s) return null;
    return {
      id: Number(s.id),
      assignment_id: Number(s.assignment_id),
      student_id: Number(s.student_id),
      text: s.text || '',
      attachments: s.attachments || [],
      status: s.status as 'submitted' | 'reviewed' | 'returned',
      grade: s.grade === null || s.grade === undefined ? null : Number(s.grade),
      feedback: s.feedback || null,
      submitted_at: s.submitted_at,
      reviewed_at: s.reviewed_at,
      ...(s.first_name !== undefined ? { student: { id: Number(s.student_id), first_name: s.first_name, last_name: s.last_name, photo: s.photo || null } } : {}),
    };
  }

  private async assignment(id: number) {
    const a = await this.one(
      `SELECT a.*, l.date AS lesson_date, g.name AS group_name, t.first_name AS teacher_first, t.last_name AS teacher_last
         FROM hw_assignments a
         LEFT JOIN group_lessons l ON l.id = a.lesson_id
         LEFT JOIN groups g ON g.id = a.group_id
         LEFT JOIN teachers t ON t.id = a.teacher_id
        WHERE a.id = :id`,
      { id },
    );
    if (!a) throw new NotFoundException('Uy ishi topilmadi');
    return a;
  }

  private async requireMode(centerId: number) {
    const f = await this.features.get(centerId);
    if (f.homework_mode !== 'simple') throw new ForbiddenException('Bu markazda oddiy uy ishi rejimi yoqilmagan');
  }

  /* ----------------------------------------------------------------- staff */

  async create(req: any, body: any, files?: Express.Multer.File[]) {
    const centerId = this.assertStaff(req);
    await this.requireMode(centerId);
    const lessonId = int(body?.lesson_id, 'lesson_id', 1);
    const lesson = await this.one(`SELECT id, group_id, date FROM group_lessons WHERE id = :id`, { id: lessonId });
    if (!lesson) throw new NotFoundException('Dars topilmadi');
    await this.assertGroup(req, Number(lesson.group_id));
    const title = text(body?.title, 200);
    if (!title) throw new BadRequestException('Uy ishi sarlavhasini yozing');
    const { kind, id } = this.who(req);
    let teacherId = kind === 'teacher' ? id : null;
    if (!teacherId) {
      const g = await this.one(`SELECT teacher_id FROM groups WHERE id = :g`, { g: lesson.group_id });
      teacherId = Number(g?.teacher_id) || null;
    }
    const a = await this.one(
      `INSERT INTO hw_assignments (center_id, group_id, lesson_id, teacher_id, created_by_kind, title, body, attachments, due_at)
       VALUES (:c, :g, :l, :t, :k, :title, :body, CAST(:att AS JSONB), :due) RETURNING id`,
      {
        c: centerId,
        g: Number(lesson.group_id),
        l: lessonId,
        t: teacherId,
        k: kind,
        title,
        body: text(body?.body, 20000) || null,
        att: JSON.stringify(toAttachments(files)),
        due: this.due(body?.due_at),
      },
    );
    void this.family?.homeworkAssigned(Number(a.id));
    return this.detail(req, Number(a.id));
  }

  private due(v: any) {
    if (v === undefined || v === null || v === '') return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new BadRequestException('Muddat sanasi noto‘g‘ri');
    return d.toISOString();
  }

  async update(req: any, id: number, body: any, files?: Express.Multer.File[]) {
    this.assertStaff(req);
    const a = await this.assignment(id);
    await this.assertGroup(req, Number(a.group_id));
    const sets: string[] = [];
    const r: any = { id };
    if ('title' in (body || {})) {
      r.title = text(body.title, 200);
      if (!r.title) throw new BadRequestException('Uy ishi sarlavhasini yozing');
      sets.push('title = :title');
    }
    if ('body' in (body || {})) {
      r.body = text(body.body, 20000) || null;
      sets.push('body = :body');
    }
    if ('due_at' in (body || {})) {
      r.due = this.due(body.due_at);
      sets.push('due_at = :due');
    }
    let att: Attachment[] = a.attachments || [];
    if (body?.remove_files) {
      let remove: string[] = [];
      try {
        remove = Array.isArray(body.remove_files) ? body.remove_files : JSON.parse(body.remove_files);
      } catch {
        remove = [];
      }
      att = att.filter((x) => !remove.includes(x.url));
    }
    att = [...att, ...toAttachments(files)];
    if (att.length > 10) throw new BadRequestException('Ko‘pi bilan 10 ta fayl');
    r.att = JSON.stringify(att);
    sets.push('attachments = CAST(:att AS JSONB)');
    await this.exec(`UPDATE hw_assignments SET ${sets.join(', ')}, updated_at = NOW() WHERE id = :id`, r);
    return this.detail(req, id);
  }

  async remove(req: any, id: number) {
    this.assertStaff(req);
    const a = await this.assignment(id);
    await this.assertGroup(req, Number(a.group_id));
    const n = await this.one(`SELECT COUNT(*) AS n FROM hw_submissions WHERE assignment_id = :id`, { id });
    if (Number(n?.n) > 0 && body(req)?.force !== true) {
      throw new BadRequestException(`Bu uy ishiga ${n.n} ta javob kelgan. Baribir o‘chirish uchun yana bir marta tasdiqlang.`);
    }
    await this.exec(`DELETE FROM hw_assignments WHERE id = :id`, { id });
    return { deleted: true };
  }

  /** Assignments of one group, newest first, with how many students answered. */
  async byGroup(req: any, groupId: number) {
    await this.assertGroup(req, groupId);
    const rows = await this.q(
      `SELECT a.*, l.date AS lesson_date,
              (SELECT COUNT(*) FROM hw_submissions s WHERE s.assignment_id = a.id) AS submitted,
              (SELECT COUNT(*) FROM hw_submissions s WHERE s.assignment_id = a.id AND s.status = 'reviewed') AS reviewed,
              (SELECT COUNT(*) FROM group_students gs WHERE gs.group_id = a.group_id AND gs.left_date IS NULL) AS students
         FROM hw_assignments a LEFT JOIN group_lessons l ON l.id = a.lesson_id
        WHERE a.group_id = :g ORDER BY COALESCE(l.date, a.created_at::date) DESC, a.id DESC LIMIT 200`,
      { g: groupId },
    );
    return rows.map((a) => this.shapeA(a));
  }

  /** Staff: everything that still needs a look, across the caller's groups. */
  async inbox(req: any) {
    const centerId = this.assertStaff(req);
    const { kind, id } = this.who(req);
    const rows = await this.q(
      `SELECT s.*, st.first_name, st.last_name, st.photo, a.title AS assignment_title, g.name AS group_name
         FROM hw_submissions s
         JOIN hw_assignments a ON a.id = s.assignment_id
         JOIN groups g ON g.id = a.group_id
         JOIN students st ON st.id = s.student_id
        WHERE s.center_id = :c AND s.status = 'submitted'
          ${kind === 'teacher' ? 'AND (g.teacher_id = :t OR g.support_teacher_id = :t)' : ''}
        ORDER BY s.submitted_at ASC LIMIT 200`,
      { c: centerId, t: id },
    );
    return rows.map((s) => ({ ...this.shapeS(s), assignment_title: s.assignment_title, group_name: s.group_name }));
  }

  async review(req: any, submissionId: number, body: any) {
    const centerId = this.assertStaff(req);
    const s = await this.one(`SELECT s.*, a.group_id, a.title FROM hw_submissions s JOIN hw_assignments a ON a.id = s.assignment_id WHERE s.id = :id`, { id: submissionId });
    if (!s || Number(s.center_id) !== centerId) throw new NotFoundException('Javob topilmadi');
    await this.assertGroup(req, Number(s.group_id));
    const status = body?.status === 'returned' ? 'returned' : 'reviewed';
    let grade: number | null = null;
    if (body?.grade !== undefined && body?.grade !== null && body?.grade !== '') grade = int(body.grade, 'Baho', 0, 100);
    if (status === 'reviewed' && grade === null) throw new BadRequestException('Baho qo‘ying (0–100)');
    const feedback = text(body?.feedback, 4000) || null;
    if (status === 'returned' && !feedback) throw new BadRequestException('Qaytarish sababini yozing');
    const u = await this.one(
      `UPDATE hw_submissions SET status = :st, grade = :g, feedback = :f, reviewed_at = NOW(), reviewed_by = :r WHERE id = :id RETURNING *`,
      { st: status, g: grade, f: feedback, r: this.who(req).id || null, id: submissionId },
    );
    if (status === 'reviewed' && grade) {
      const f = await this.features.get(centerId);
      await this.coins.award({
        centerId,
        studentId: Number(s.student_id),
        delta: (f.unit_coins * grade) / 100,
        reason: `Uy ishi: ${s.title}`,
        refType: 'hw_simple',
        refId: String(submissionId),
      });
    }
    return this.shapeS(u);
  }

  /* -------------------------------------------------------------- everyone */

  async detail(req: any, id: number) {
    const a = await this.assignment(id);
    await this.assertGroup(req, Number(a.group_id));
    const { kind } = this.who(req);
    const out: any = this.shapeA(a);
    if (kind === 'admin' || kind === 'super_admin' || kind === 'teacher') {
      const subs = await this.q(
        `SELECT gs.student_id AS sid, st.first_name, st.last_name, st.photo, s.*
           FROM group_students gs
           JOIN students st ON st.id = gs.student_id
           LEFT JOIN hw_submissions s ON s.assignment_id = :a AND s.student_id = gs.student_id
          WHERE gs.group_id = :g AND gs.left_date IS NULL
          ORDER BY st.first_name, st.last_name`,
        { a: id, g: a.group_id },
      );
      out.students = subs.map((r) => ({
        student: { id: Number(r.sid), first_name: r.first_name, last_name: r.last_name, photo: r.photo || null },
        submission: r.id ? this.shapeS({ ...r, first_name: undefined }) : null,
      }));
    } else {
      const { studentId } = await this.resolveStudent(req, req.query?.student_id);
      const s = await this.one(`SELECT * FROM hw_submissions WHERE assignment_id = :a AND student_id = :s`, { a: id, s: studentId });
      out.submission = this.shapeS(s);
    }
    return out;
  }

  /** A student's homework across their groups (student, parent, or staff looking at one student). */
  async forStudent(req: any, studentIdRaw?: any) {
    const { studentId, centerId } = await this.resolveStudent(req, studentIdRaw);
    const f = await this.features.get(centerId);
    const rows = await this.q(
      `SELECT a.*, l.date AS lesson_date, g.name AS group_name, t.first_name AS teacher_first, t.last_name AS teacher_last,
              s.id AS s_id, s.status AS s_status, s.grade AS s_grade, s.submitted_at AS s_submitted_at
         FROM hw_assignments a
         JOIN group_students gs ON gs.group_id = a.group_id AND gs.student_id = :s
         LEFT JOIN group_lessons l ON l.id = a.lesson_id
         LEFT JOIN groups g ON g.id = a.group_id
         LEFT JOIN teachers t ON t.id = a.teacher_id
         LEFT JOIN hw_submissions s ON s.assignment_id = a.id AND s.student_id = :s
        WHERE (gs.left_date IS NULL OR a.created_at <= gs.left_date)
        ORDER BY COALESCE(l.date, a.created_at::date) DESC, a.id DESC LIMIT 100`,
      { s: studentId },
    );
    return {
      mode: f.homework_mode,
      items: rows.map((a) => ({
        ...this.shapeA(a),
        my: a.s_id ? { id: Number(a.s_id), status: a.s_status, grade: a.s_grade === null ? null : Number(a.s_grade), submitted_at: a.s_submitted_at } : null,
      })),
    };
  }

  async submit(req: any, assignmentId: number, body: any, files?: Express.Multer.File[]) {
    const { kind } = this.who(req);
    if (kind !== 'student') throw new ForbiddenException('Uy ishini o‘quvchi topshiradi');
    const { studentId, centerId } = await this.resolveStudent(req);
    await this.requireMode(centerId);
    const a = await this.assignment(assignmentId);
    await this.assertGroup(req, Number(a.group_id));
    const prev = await this.one(`SELECT * FROM hw_submissions WHERE assignment_id = :a AND student_id = :s`, { a: assignmentId, s: studentId });
    if (prev?.status === 'reviewed') throw new BadRequestException('Bu uy ishi allaqachon baholangan');
    const t = text(body?.text, 20000);
    let att: Attachment[] = prev?.attachments || [];
    if (body?.remove_files) {
      let remove: string[] = [];
      try {
        remove = Array.isArray(body.remove_files) ? body.remove_files : JSON.parse(body.remove_files);
      } catch {
        remove = [];
      }
      att = att.filter((x) => !remove.includes(x.url));
    }
    att = [...att, ...toAttachments(files)];
    if (att.length > 10) throw new BadRequestException('Ko‘pi bilan 10 ta fayl');
    if (!t && !att.length) throw new BadRequestException('Javob yozing yoki fayl biriktiring');
    const s = await this.one(
      `INSERT INTO hw_submissions (center_id, assignment_id, student_id, text, attachments, status, submitted_at)
       VALUES (:c, :a, :s, :t, CAST(:att AS JSONB), 'submitted', NOW())
       ON CONFLICT (assignment_id, student_id) DO UPDATE
         SET text = EXCLUDED.text, attachments = EXCLUDED.attachments, status = 'submitted', submitted_at = NOW(),
             grade = NULL, feedback = hw_submissions.feedback
       RETURNING *`,
      { c: centerId, a: assignmentId, s: studentId, t: t || null, att: JSON.stringify(att) },
    );
    return this.shapeS(s);
  }
}

/** The request body of a DELETE is unusual; the force flag also travels as ?force=1. */
function body(req: any) {
  return { force: req?.query?.force === '1' || req?.body?.force === true };
}
