import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize';
import { int, SqlService, text } from '../../common/sql-service';
import { BotRuntimeService } from '../telegram-bot/bot-runtime.service';
import { NotificationService } from '../notification/notification.service';
import { SmsService } from '../sms/sms.service';
import {
  bandValue,
  cleanGroup,
  criteriaBand,
  gradeGroup,
  keysOf,
  listeningBand,
  MOCK_TYPES,
  MockType,
  overallBand,
  publicGroup,
  readingBand,
  showAnswer,
  writingBand, groupOptions, questionOf, type ReviewOption } from './mock-grader';

export const SKILL_ORDER = ['listening', 'reading', 'writing'] as const;
type Skill = (typeof SKILL_ORDER)[number];
const PARTS: Record<Skill, number> = { listening: 4, reading: 3, writing: 2 };
const PREFIX: Record<string, string> = { listening: 'L', reading: 'R' };

/** Seconds of grace after a section's end in which a late autosave is still accepted. */
export const GRACE_SEC = 20;

export const phoneKey = (v: any) => String(v ?? '').replace(/\D/g, '').slice(-9);

export interface Timeline {
  start: number;
  lEnd: number;
  rEnd: number;
  wEnd: number;
}

export interface LoadedGroup {
  id: number;
  type: MockType;
  instructions: string;
  content: any;
  count: number;
  from: number; // first question number (0 for writing)
  sort: number;
}
export interface LoadedPart {
  id: number;
  skill: Skill;
  part: number;
  title: string;
  instructions: string;
  passage: string;
  audio: string | null;
  image: string | null;
  min_words: number;
  groups: LoadedGroup[];
}
export interface LoadedTest {
  id: number;
  center_id: number | null;
  title: string;
  description: string;
  listening_minutes: number;
  review_minutes: number;
  reading_minutes: number;
  writing_minutes: number;
  parts: LoadedPart[];
  totals: { listening: number; reading: number };
}

const num = (v: any) => (v === null || v === undefined ? null : Number(v));

@Injectable()
export class MockService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('Mock');

  constructor(
    @InjectConnection() db: Sequelize,
    private readonly notifications: NotificationService,
    private readonly sms: SmsService,
    @Optional() private readonly tgBot?: BotRuntimeService,
  ) {
    super(db);
  }

  async onModuleInit() {
    const sql = [
      `CREATE TABLE IF NOT EXISTS mock_tests (
        id SERIAL PRIMARY KEY, center_id INTEGER, title VARCHAR(200) NOT NULL, description TEXT,
        listening_minutes INTEGER NOT NULL DEFAULT 30, review_minutes INTEGER NOT NULL DEFAULT 2,
        reading_minutes INTEGER NOT NULL DEFAULT 60, writing_minutes INTEGER NOT NULL DEFAULT 60,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE INDEX IF NOT EXISTS mock_tests_center ON mock_tests (center_id)`,
      `CREATE TABLE IF NOT EXISTS mock_parts (
        id SERIAL PRIMARY KEY, test_id INTEGER NOT NULL REFERENCES mock_tests(id) ON DELETE CASCADE,
        skill VARCHAR(10) NOT NULL, part SMALLINT NOT NULL, title VARCHAR(300), instructions TEXT, passage TEXT,
        audio VARCHAR(300), image VARCHAR(300), min_words INTEGER NOT NULL DEFAULT 0, UNIQUE (test_id, skill, part))`,
      `CREATE TABLE IF NOT EXISTS mock_groups (
        id SERIAL PRIMARY KEY, part_id INTEGER NOT NULL REFERENCES mock_parts(id) ON DELETE CASCADE,
        type VARCHAR(16) NOT NULL, instructions TEXT, content JSONB NOT NULL, q_count INTEGER NOT NULL DEFAULT 1,
        sort INTEGER NOT NULL DEFAULT 0)`,
      `CREATE INDEX IF NOT EXISTS mock_groups_part ON mock_groups (part_id)`,
      `CREATE TABLE IF NOT EXISTS mock_sessions (
        id SERIAL PRIMARY KEY, center_id INTEGER NOT NULL, test_id INTEGER NOT NULL REFERENCES mock_tests(id),
        title VARCHAR(200) NOT NULL, starts_at TIMESTAMPTZ NOT NULL, seats INTEGER NOT NULL DEFAULT 20,
        price INTEGER NOT NULL DEFAULT 0, outsiders BOOLEAN NOT NULL DEFAULT false, is_active BOOLEAN NOT NULL DEFAULT true,
        status VARCHAR(12) NOT NULL DEFAULT 'scheduled', started_at TIMESTAMPTZ, l_sec INTEGER, r_sec INTEGER, w_sec INTEGER,
        results_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE INDEX IF NOT EXISTS mock_sessions_center ON mock_sessions (center_id, starts_at)`,
      `CREATE TABLE IF NOT EXISTS mock_bookings (
        id SERIAL PRIMARY KEY, session_id INTEGER NOT NULL REFERENCES mock_sessions(id) ON DELETE CASCADE,
        center_id INTEGER NOT NULL, student_id BIGINT, guest_name VARCHAR(120), guest_phone VARCHAR(20),
        phone_key VARCHAR(9) NOT NULL DEFAULT '', status VARCHAR(12) NOT NULL DEFAULT 'booked',
        paid BOOLEAN NOT NULL DEFAULT false, paid_at TIMESTAMPTZ, paid_by INTEGER, seat INTEGER,
        kiosk_token VARCHAR(64), waiting_at TIMESTAMPTZ, admitted_at TIMESTAMPTZ,
        answers JSONB NOT NULL DEFAULT '{}'::jsonb, writing JSONB NOT NULL DEFAULT '{}'::jsonb, saved_at TIMESTAMPTZ,
        submitted_at TIMESTAMPTZ, violations INTEGER NOT NULL DEFAULT 0, listening_raw INTEGER, reading_raw INTEGER,
        writing_checker_id INTEGER, notified_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE INDEX IF NOT EXISTS mock_bookings_session ON mock_bookings (session_id)`,
      `CREATE INDEX IF NOT EXISTS mock_bookings_student ON mock_bookings (student_id)`,
      `CREATE INDEX IF NOT EXISTS mock_bookings_phone ON mock_bookings (center_id, phone_key)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS mock_bookings_token ON mock_bookings (kiosk_token) WHERE kiosk_token IS NOT NULL`,
      `CREATE UNIQUE INDEX IF NOT EXISTS mock_bookings_one_student ON mock_bookings (session_id, student_id) WHERE status <> 'cancelled' AND student_id IS NOT NULL`,
      `CREATE UNIQUE INDEX IF NOT EXISTS mock_bookings_one_guest ON mock_bookings (session_id, phone_key) WHERE status <> 'cancelled' AND student_id IS NULL`,
      `CREATE TABLE IF NOT EXISTS mock_writing_scores (
        booking_id INTEGER NOT NULL REFERENCES mock_bookings(id) ON DELETE CASCADE, task SMALLINT NOT NULL,
        ta NUMERIC(3,1) NOT NULL, cc NUMERIC(3,1) NOT NULL, lr NUMERIC(3,1) NOT NULL, gra NUMERIC(3,1) NOT NULL,
        band NUMERIC(3,1) NOT NULL, feedback TEXT, teacher_id INTEGER, kind VARCHAR(12), scored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (booking_id, task))`,
      `CREATE TABLE IF NOT EXISTS mock_speaking_slots (
        id SERIAL PRIMARY KEY, center_id INTEGER NOT NULL, starts_at TIMESTAMPTZ NOT NULL, minutes INTEGER NOT NULL DEFAULT 15,
        examiner_id INTEGER, room VARCHAR(60), is_active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE INDEX IF NOT EXISTS mock_speaking_slots_center ON mock_speaking_slots (center_id, starts_at)`,
      `CREATE TABLE IF NOT EXISTS mock_speaking (
        id SERIAL PRIMARY KEY, slot_id INTEGER NOT NULL UNIQUE REFERENCES mock_speaking_slots(id) ON DELETE CASCADE,
        booking_id INTEGER NOT NULL UNIQUE REFERENCES mock_bookings(id) ON DELETE CASCADE,
        fc NUMERIC(3,1), lr NUMERIC(3,1), gra NUMERIC(3,1), p NUMERIC(3,1), band NUMERIC(3,1), feedback TEXT,
        examiner_id INTEGER, kind VARCHAR(12), scored_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      // Each candidate gets their own test, drawn when the exam starts; a session no longer names one.
      `ALTER TABLE mock_bookings ADD COLUMN IF NOT EXISTS test_id INTEGER REFERENCES mock_tests(id)`,
      `CREATE INDEX IF NOT EXISTS mock_bookings_test ON mock_bookings (test_id)`,
      `ALTER TABLE mock_sessions ALTER COLUMN test_id DROP NOT NULL`,
      // A candidate may end listening or reading early and move on (the next section then gets its full time).
      `ALTER TABLE mock_bookings ADD COLUMN IF NOT EXISTS l_done_at TIMESTAMPTZ`,
      `ALTER TABLE mock_bookings ADD COLUMN IF NOT EXISTS r_done_at TIMESTAMPTZ`,
    ];
    for (const s of sql) await this.exec(s);
  }

  /* ======================================================== question bank */

  /**
   * The center whose bank the caller works in. A super admin outside any center (the super admin
   * panel) gets null: they see and build only the shared bank.
   */
  bankCenter(req: any): number | null {
    const { kind, centerId } = this.who(req);
    if (kind === 'super_admin' && !centerId) return null;
    return this.assertAdmin(req);
  }

  /** A test the caller may read: their center's own or the shared bank. */
  private async readableTest(req: any, id: number) {
    const c = this.bankCenter(req);
    const t = await this.one(`SELECT * FROM mock_tests WHERE id = :id AND (center_id = :c OR center_id IS NULL)`, { id, c });
    if (!t) throw new NotFoundException('Test topilmadi');
    return t;
  }

  /** A test the caller may change: their own, or (super admin) the shared bank; never one already used in an exam. */
  private async editableTest(req: any, id: number) {
    const t = await this.readableTest(req, id);
    if (t.center_id === null && this.who(req).kind !== 'super_admin') throw new ForbiddenException('Umumiy bazadagi testni faqat super admin o‘zgartiradi. Nusxa oling.');
    const used = await this.testUsed(id);
    if (used) throw new BadRequestException('Bu test imtihonda ishlatilgan, natijalar buzilmasligi uchun o‘zgartirib bo‘lmaydi. Nusxa oling.');
    return t;
  }

  /** Used in an exam: named by a started session, or drawn for a candidate. */
  private testUsed(id: number) {
    return this.one(
      `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM mock_sessions WHERE test_id = :id AND started_at IS NOT NULL)
          OR EXISTS (SELECT 1 FROM mock_bookings WHERE test_id = :id)`,
      { id },
    );
  }

  /** Complete tests a center may draw from: its own and the shared bank (40 listening, 40 reading, two writing tasks). */
  private readyTestsSql = `
    SELECT t.id FROM mock_tests t
     WHERE (t.center_id = :c OR t.center_id IS NULL)
       AND (SELECT COALESCE(SUM(g.q_count), 0) FROM mock_groups g JOIN mock_parts p ON p.id = g.part_id WHERE p.test_id = t.id AND p.skill = 'listening') = 40
       AND (SELECT COALESCE(SUM(g.q_count), 0) FROM mock_groups g JOIN mock_parts p ON p.id = g.part_id WHERE p.test_id = t.id AND p.skill = 'reading') = 40
       AND (SELECT COUNT(*) FROM mock_parts p WHERE p.test_id = t.id AND p.skill = 'writing' AND COALESCE(p.instructions, '') <> '') = 2`;

  async readyTestCount(centerId: number) {
    const r = await this.one(`SELECT COUNT(*) AS n FROM (${this.readyTestsSql}) x`, { c: centerId });
    return Number(r?.n) || 0;
  }

  /**
   * Draws a test for one candidate at random from the center's complete tests, leaving out the ones
   * this person (same student, or same phone for a guest) already sat; if they sat them all, the one
   * they sat least often. A session made before random tests keeps its own test.
   */
  async drawTest(bookingId: number): Promise<number> {
    const b = await this.one(
      `SELECT b.id, b.test_id, b.student_id, b.phone_key, b.center_id, s.test_id AS s_test FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id WHERE b.id = :id`,
      { id: bookingId },
    );
    if (!b) throw new NotFoundException('Yozilish topilmadi');
    if (b.test_id) return Number(b.test_id);
    let testId = b.s_test ? Number(b.s_test) : 0;
    if (!testId) {
      const pick = await this.one(
        `WITH ready AS (${this.readyTestsSql}),
              mine AS (
                SELECT COALESCE(o.test_id, os.test_id) AS test_id, COUNT(*) AS n
                  FROM mock_bookings o JOIN mock_sessions os ON os.id = o.session_id
                 WHERE o.id <> :b AND o.status <> 'cancelled' AND COALESCE(o.test_id, os.test_id) IS NOT NULL
                   AND (o.admitted_at IS NOT NULL OR o.submitted_at IS NOT NULL OR o.test_id IS NOT NULL)
                   AND ((CAST(:st AS bigint) IS NOT NULL AND o.student_id = CAST(:st AS bigint))
                        OR (:pk <> '' AND o.phone_key = :pk))
                 GROUP BY 1)
         SELECT r.id FROM ready r LEFT JOIN mine m ON m.test_id = r.id
          ORDER BY COALESCE(m.n, 0), random() LIMIT 1`,
        { c: Number(b.center_id), b: bookingId, st: b.student_id ?? null, pk: b.phone_key || '' },
      );
      if (!pick) throw new BadRequestException('Bazada to‘liq test yo‘q: kamida bitta testda 40 listening, 40 reading va ikki writing task bo‘lsin');
      testId = Number(pick.id);
    }
    // Only the first draw sticks, so two computers asking at once agree.
    await this.exec(`UPDATE mock_bookings SET test_id = :t WHERE id = :id AND test_id IS NULL`, { t: testId, id: bookingId });
    const cur = await this.one(`SELECT test_id FROM mock_bookings WHERE id = :id`, { id: bookingId });
    return Number(cur.test_id);
  }

  /** Draws a test for every admitted candidate of a session that has none yet. */
  async drawTests(sessionId: number) {
    const rows = await this.q(
      `SELECT id FROM mock_bookings WHERE session_id = :id AND status <> 'cancelled' AND admitted_at IS NOT NULL AND test_id IS NULL`,
      { id: sessionId },
    );
    for (const r of rows) await this.drawTest(Number(r.id));
  }

  async listTests(req: any) {
    const c = this.bankCenter(req);
    const rows = await this.q(
      `SELECT t.*, (SELECT COUNT(DISTINCT s.id) FROM mock_sessions s WHERE s.center_id = :c AND (s.test_id = t.id OR EXISTS (SELECT 1 FROM mock_bookings b WHERE b.session_id = s.id AND b.test_id = t.id))) AS sessions,
              (SELECT COALESCE(SUM(g.q_count), 0) FROM mock_groups g JOIN mock_parts p ON p.id = g.part_id WHERE p.test_id = t.id AND p.skill = 'listening') AS lq,
              (SELECT COALESCE(SUM(g.q_count), 0) FROM mock_groups g JOIN mock_parts p ON p.id = g.part_id WHERE p.test_id = t.id AND p.skill = 'reading') AS rq,
              (SELECT COUNT(*) FROM mock_parts p WHERE p.test_id = t.id AND p.skill = 'writing' AND COALESCE(p.instructions, '') <> '') AS wq
         FROM mock_tests t WHERE t.center_id = :c OR t.center_id IS NULL ORDER BY t.center_id NULLS LAST, t.id DESC`,
      { c },
    );
    return rows.map((t) => ({
      id: Number(t.id),
      title: t.title,
      description: t.description || '',
      shared: t.center_id === null,
      sessions: Number(t.sessions),
      listening_questions: Number(t.lq),
      reading_questions: Number(t.rq),
      writing_tasks: Number(t.wq),
      ready: Number(t.lq) === 40 && Number(t.rq) === 40 && Number(t.wq) === 2,
      updated_at: t.updated_at,
    }));
  }

  async createTest(req: any, b: any) {
    const c = this.bankCenter(req);
    const title = text(b?.title, 200);
    if (!title) throw new BadRequestException('Test nomini yozing');
    const shared = !!b?.shared || c === null;
    if (shared) this.assertSuper(req);
    const row = await this.one(
      `INSERT INTO mock_tests (center_id, title, description) VALUES (:c, :title, :d) RETURNING id`,
      { c: shared ? null : c, title, d: text(b?.description, 2000) },
    );
    const id = Number(row.id);
    for (const skill of SKILL_ORDER)
      for (let p = 1; p <= PARTS[skill]; p++)
        await this.exec(`INSERT INTO mock_parts (test_id, skill, part, min_words) VALUES (:id, :skill, :p, :mw)`, {
          id,
          skill,
          p,
          mw: skill === 'writing' ? (p === 1 ? 150 : 250) : 0,
        });
    return this.getTest(req, id);
  }

  async updateTest(req: any, id: number, b: any) {
    const t = await this.readableTest(req, id);
    if (t.center_id === null && this.who(req).kind !== 'super_admin') throw new ForbiddenException('Umumiy bazadagi testni faqat super admin o‘zgartiradi');
    const mins = (v: any, d: number, name: string) => (v === undefined ? d : int(v, name, 1, 180));
    await this.exec(
      `UPDATE mock_tests SET title = :title, description = :d, listening_minutes = :l, review_minutes = :rv, reading_minutes = :r,
         writing_minutes = :w, updated_at = NOW() WHERE id = :id`,
      {
        id,
        title: b?.title !== undefined ? text(b.title, 200) || t.title : t.title,
        d: b?.description !== undefined ? text(b.description, 2000) : t.description,
        l: mins(b?.listening_minutes, t.listening_minutes, 'Listening vaqti'),
        rv: b?.review_minutes === undefined ? t.review_minutes : int(b.review_minutes, 'Tekshirish vaqti', 0, 15),
        r: mins(b?.reading_minutes, t.reading_minutes, 'Reading vaqti'),
        w: mins(b?.writing_minutes, t.writing_minutes, 'Writing vaqti'),
      },
    );
    return this.getTest(req, id);
  }

  async deleteTest(req: any, id: number) {
    const t = await this.readableTest(req, id);
    if (t.center_id === null && this.who(req).kind !== 'super_admin') throw new ForbiddenException('Umumiy bazadagi testni faqat super admin o‘chiradi');
    const used = await this.one(
      `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM mock_sessions WHERE test_id = :id) OR EXISTS (SELECT 1 FROM mock_bookings WHERE test_id = :id)`,
      { id },
    );
    if (used) throw new BadRequestException('Bu test imtihonda ishlatilgan, o‘chirib bo‘lmaydi.');
    await this.exec(`DELETE FROM mock_tests WHERE id = :id`, { id });
    return { ok: true };
  }

  /** Copies a test (own or shared) into the caller's center, with every part and question. */
  async copyTest(req: any, id: number) {
    const c = this.assertAdmin(req);
    const t = await this.readableTest(req, id);
    return this.db.transaction(async (tx) => {
      const row = await this.one(
        `INSERT INTO mock_tests (center_id, title, description, listening_minutes, review_minutes, reading_minutes, writing_minutes)
         VALUES (:c, :title, :d, :l, :rv, :r, :w) RETURNING id`,
        { c, title: `${t.title} (nusxa)`.slice(0, 200), d: t.description, l: t.listening_minutes, rv: t.review_minutes, r: t.reading_minutes, w: t.writing_minutes },
        tx,
      );
      const parts = await this.q(`SELECT * FROM mock_parts WHERE test_id = :id`, { id }, tx);
      for (const p of parts) {
        const np = await this.one(
          `INSERT INTO mock_parts (test_id, skill, part, title, instructions, passage, audio, image, min_words)
           VALUES (:t, :skill, :part, :title, :ins, :passage, :audio, :image, :mw) RETURNING id`,
          { t: row.id, skill: p.skill, part: p.part, title: p.title, ins: p.instructions, passage: p.passage, audio: p.audio, image: p.image, mw: p.min_words },
          tx,
        );
        await this.exec(
          `INSERT INTO mock_groups (part_id, type, instructions, content, q_count, sort)
           SELECT :np, type, instructions, content, q_count, sort FROM mock_groups WHERE part_id = :op`,
          { np: np.id, op: p.id },
          tx,
        );
      }
      return { id: Number(row.id) };
    });
  }

  /** The whole test in order, with question numbers. */
  async loadTest(id: number): Promise<LoadedTest> {
    const t = await this.one(`SELECT * FROM mock_tests WHERE id = :id`, { id });
    if (!t) throw new NotFoundException('Test topilmadi');
    const parts = await this.q(`SELECT * FROM mock_parts WHERE test_id = :id`, { id });
    const groups = await this.q(
      `SELECT g.* FROM mock_groups g JOIN mock_parts p ON p.id = g.part_id WHERE p.test_id = :id ORDER BY g.sort, g.id`,
      { id },
    );
    parts.sort((a, b) => SKILL_ORDER.indexOf(a.skill) - SKILL_ORDER.indexOf(b.skill) || a.part - b.part);
    const counter: Record<string, number> = { listening: 0, reading: 0 };
    const out: LoadedPart[] = parts.map((p) => {
      const gs = groups
        .filter((g) => Number(g.part_id) === Number(p.id))
        .map((g) => {
          const count = Number(g.q_count) || 0;
          const from = p.skill === 'writing' ? 0 : counter[p.skill] + 1;
          if (p.skill !== 'writing') counter[p.skill] += count;
          return { id: Number(g.id), type: g.type, instructions: g.instructions || '', content: g.content, count, from, sort: Number(g.sort) };
        });
      return {
        id: Number(p.id),
        skill: p.skill,
        part: Number(p.part),
        title: p.title || '',
        instructions: p.instructions || '',
        passage: p.passage || '',
        audio: p.audio || null,
        image: p.image || null,
        min_words: Number(p.min_words) || 0,
        groups: gs,
      };
    });
    return {
      id: Number(t.id),
      center_id: num(t.center_id),
      title: t.title,
      description: t.description || '',
      listening_minutes: Number(t.listening_minutes),
      review_minutes: Number(t.review_minutes),
      reading_minutes: Number(t.reading_minutes),
      writing_minutes: Number(t.writing_minutes),
      parts: out,
      totals: { listening: counter.listening, reading: counter.reading },
    };
  }

  async getTest(req: any, id: number) {
    const t = await this.readableTest(req, id);
    const loaded = await this.loadTest(Number(t.id));
    const used = await this.testUsed(id);
    return {
      ...loaded,
      shared: loaded.center_id === null,
      locked: !!used || (loaded.center_id === null && this.who(req).kind !== 'super_admin'),
      types: MOCK_TYPES,
    };
  }

  private async editablePart(req: any, partId: number) {
    const p = await this.one(`SELECT * FROM mock_parts WHERE id = :id`, { id: partId });
    if (!p) throw new NotFoundException('Bo‘lim topilmadi');
    await this.editableTest(req, Number(p.test_id));
    return p;
  }

  async updatePart(req: any, partId: number, b: any) {
    const p = await this.editablePart(req, partId);
    const pick = (k: string, max: number) => (b?.[k] !== undefined ? text(b[k], max) || null : p[k]);
    await this.exec(
      `UPDATE mock_parts SET title = :title, instructions = :ins, passage = :passage, audio = :audio, image = :image, min_words = :mw WHERE id = :id`,
      {
        id: partId,
        title: pick('title', 300),
        ins: pick('instructions', 8000),
        passage: b?.passage !== undefined ? String(b.passage ?? '').slice(0, 60000) : p.passage,
        audio: pick('audio', 300),
        image: pick('image', 300),
        mw: b?.min_words !== undefined ? int(b.min_words, 'So‘zlar soni', 0, 1000) : p.min_words,
      },
    );
    await this.exec(`UPDATE mock_tests SET updated_at = NOW() WHERE id = :t`, { t: p.test_id });
    return { ok: true };
  }

  async saveGroup(req: any, partId: number | null, groupId: number | null, b: any) {
    let part: any;
    let existing: any = null;
    if (groupId) {
      existing = await this.one(`SELECT * FROM mock_groups WHERE id = :id`, { id: groupId });
      if (!existing) throw new NotFoundException('Savollar guruhi topilmadi');
      part = await this.editablePart(req, Number(existing.part_id));
    } else {
      part = await this.editablePart(req, Number(partId));
    }
    if (part.skill === 'writing') throw new BadRequestException('Writing bo‘limiga savol guruhi qo‘shilmaydi');
    const type = String(b?.type ?? existing?.type ?? '');
    if (!MOCK_TYPES.includes(type as MockType)) throw new BadRequestException('Savol turini tanlang');
    if (part.skill === 'reading' && type === 'map') throw new BadRequestException('Xarita turi faqat listening uchun');
    if (part.skill === 'listening' && type === 'ynng') throw new BadRequestException('Yes/No/Not Given faqat reading uchun');
    const { content, count } = cleanGroup(type, b?.content ?? existing?.content);
    const instructions = b?.instructions !== undefined ? text(b.instructions, 4000) : existing?.instructions || '';
    // Each skill holds exactly 40 questions in IELTS; the bank refuses more.
    const other = await this.one(
      `SELECT COALESCE(SUM(g.q_count), 0) AS n FROM mock_groups g JOIN mock_parts p ON p.id = g.part_id
        WHERE p.test_id = :t AND p.skill = :skill AND g.id <> :gid`,
      { t: part.test_id, skill: part.skill, gid: groupId || 0 },
    );
    if (Number(other.n) + count > 40) throw new BadRequestException(`${part.skill === 'listening' ? 'Listening' : 'Reading'}da jami 40 ta savol bo‘ladi (hozir ${Number(other.n)} ta bor)`);
    if (groupId) {
      await this.exec(
        `UPDATE mock_groups SET type = :type, instructions = :ins, content = CAST(:content AS jsonb), q_count = :n, sort = :sort WHERE id = :id`,
        { id: groupId, type, ins: instructions, content: JSON.stringify(content), n: count, sort: b?.sort !== undefined ? int(b.sort, 'Tartib', 0, 1000) : existing.sort },
      );
    } else {
      const last = await this.one(`SELECT COALESCE(MAX(sort), 0) AS m FROM mock_groups WHERE part_id = :p`, { p: part.id });
      const row = await this.one(
        `INSERT INTO mock_groups (part_id, type, instructions, content, q_count, sort) VALUES (:p, :type, :ins, CAST(:content AS jsonb), :n, :sort) RETURNING id`,
        { p: part.id, type, ins: instructions, content: JSON.stringify(content), n: count, sort: Number(last.m) + 1 },
      );
      groupId = Number(row.id);
    }
    await this.exec(`UPDATE mock_tests SET updated_at = NOW() WHERE id = :t`, { t: part.test_id });
    return { id: groupId, count };
  }

  async deleteGroup(req: any, groupId: number) {
    const g = await this.one(`SELECT * FROM mock_groups WHERE id = :id`, { id: groupId });
    if (!g) throw new NotFoundException('Savollar guruhi topilmadi');
    await this.editablePart(req, Number(g.part_id));
    await this.exec(`DELETE FROM mock_groups WHERE id = :id`, { id: groupId });
    return { ok: true };
  }

  async moveGroup(req: any, groupId: number, dir: number) {
    const g = await this.one(`SELECT * FROM mock_groups WHERE id = :id`, { id: groupId });
    if (!g) throw new NotFoundException('Savollar guruhi topilmadi');
    await this.editablePart(req, Number(g.part_id));
    const list = await this.q(`SELECT id FROM mock_groups WHERE part_id = :p ORDER BY sort, id`, { p: g.part_id });
    const i = list.findIndex((x) => Number(x.id) === groupId);
    const j = i + (dir < 0 ? -1 : 1);
    if (j < 0 || j >= list.length) return { ok: true };
    [list[i], list[j]] = [list[j], list[i]];
    for (let k = 0; k < list.length; k++) await this.exec(`UPDATE mock_groups SET sort = :k WHERE id = :id`, { k, id: list[k].id });
    return { ok: true };
  }

  /** The candidate's copy of a test: every answer removed. */
  paperOf(t: LoadedTest) {
    return {
      title: t.title,
      totals: t.totals,
      parts: t.parts.map((p) => ({
        skill: p.skill,
        part: p.part,
        title: p.title,
        instructions: p.instructions,
        passage: p.skill === 'reading' ? p.passage : '',
        audio: p.skill === 'listening' ? p.audio : null,
        image: p.image,
        min_words: p.min_words,
        groups: p.groups.map((g) => ({ type: g.type, instructions: g.instructions, from: g.from, count: g.count, content: publicGroup(g.type, g.content) })),
      })),
    };
  }

  /* ======================================================== marking */

  /** Raw scores and a per-question review of an answer sheet. */
  mark(t: LoadedTest, answers: Record<string, any>) {
    const items: Array<{ skill: string; n: number; given: string; correct: string; ok: boolean; part: number; g: number; text: string; options?: ReviewOption[] }> = [];
    const groups: Array<{ skill: string; part: number; from: number; to: number; type: string; instructions: string; options: ReviewOption[]; image: string | null; word_limit: string }> = [];
    const raw = { listening: 0, reading: 0 };
    for (const p of t.parts) {
      if (p.skill === 'writing') continue;
      const pre = PREFIX[p.skill];
      for (const g of p.groups) {
        const gi = groups.length;
        groups.push({
          skill: p.skill,
          part: p.part,
          from: g.from,
          to: g.from + g.count - 1,
          type: g.type,
          instructions: g.instructions || '',
          options: groupOptions(g.type, g.content),
          image: g.type === 'map' ? g.content?.image || null : null,
          word_limit: g.content?.word_limit || '',
        });
        const local: Record<string, any> = {};
        if (g.type === 'mcq_multi') local['0'] = answers[`${pre}${g.from}`];
        else for (let i = 0; i < g.count; i++) local[String(i)] = answers[`${pre}${g.from + i}`];
        const res = gradeGroup(g.type, g.content, local);
        const keys = keysOf(g.type, g.content);
        keys.forEach((k, i) => {
          const ok = !!res[k.local];
          if (ok) raw[p.skill as 'listening' | 'reading']++;
          const given = g.type === 'mcq_multi' ? (i === 0 ? showAnswer(g.type, g.content, local['0']) : '') : showAnswer(g.type, g.content, local[k.local]);
          items.push({ skill: p.skill, part: p.part, n: g.from + i, given, correct: k.correct, ok, g: gi, ...questionOf(g.type, g.content, i) });
        });
      }
    }
    return { raw, items, groups };
  }

  timeline(s: any): Timeline | null {
    if (!s?.started_at) return null;
    const start = new Date(s.started_at).getTime();
    const lEnd = start + Number(s.l_sec) * 1000;
    const rEnd = lEnd + Number(s.r_sec) * 1000;
    const wEnd = rEnd + Number(s.w_sec) * 1000;
    return { start, lEnd, rEnd, wEnd };
  }

  /* ======================================================== sessions (admin) */

  private parseMoment(v: any, what: string): Date {
    const d = new Date(String(v ?? ''));
    if (!v || Number.isNaN(d.getTime())) throw new BadRequestException(`${what} noto‘g‘ri`);
    return d;
  }

  private async ownSession(req: any, id: number) {
    const c = this.assertAdmin(req);
    const s = await this.one(`SELECT * FROM mock_sessions WHERE id = :id AND center_id = :c`, { id, c });
    if (!s) throw new NotFoundException('Mock topilmadi');
    return s;
  }

  shapeSession(s: any) {
    const tl = this.timeline(s);
    return {
      id: Number(s.id),
      test_id: s.test_id ? Number(s.test_id) : null,
      test_title: s.test_title || null,
      title: s.title,
      starts_at: s.starts_at,
      seats: Number(s.seats),
      price: Number(s.price),
      outsiders: !!s.outsiders,
      is_active: !!s.is_active,
      status: s.status,
      started_at: s.started_at,
      ends_at: tl ? new Date(tl.wEnd).toISOString() : null,
      results_at: s.results_at,
      booked: s.booked !== undefined ? Number(s.booked) : undefined,
      waiting: s.waiting !== undefined ? Number(s.waiting) : undefined,
      admitted: s.admitted !== undefined ? Number(s.admitted) : undefined,
    };
  }

  async listSessions(req: any, from?: string, to?: string) {
    const c = this.assertStaff(req);
    const f = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null;
    const tt = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : null;
    const rows = await this.q(
      `SELECT s.*, t.title AS test_title,
              (SELECT COUNT(*) FROM mock_bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled') AS booked,
              (SELECT COUNT(*) FROM mock_bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled' AND b.waiting_at IS NOT NULL AND b.admitted_at IS NULL) AS waiting,
              (SELECT COUNT(*) FROM mock_bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled' AND b.admitted_at IS NOT NULL) AS admitted
         FROM mock_sessions s LEFT JOIN mock_tests t ON t.id = s.test_id
        WHERE s.center_id = :c
          AND (CAST(:f AS date) IS NULL OR (s.starts_at AT TIME ZONE 'Asia/Tashkent')::date >= CAST(:f AS date))
          AND (CAST(:t AS date) IS NULL OR (s.starts_at AT TIME ZONE 'Asia/Tashkent')::date <= CAST(:t AS date))
        ORDER BY s.starts_at DESC LIMIT 300`,
      { c, f, t: tt },
    );
    return rows.map((s) => this.shapeSession(s));
  }

  async saveSession(req: any, id: number | null, b: any) {
    const c = this.assertAdmin(req);
    const cur = id ? await this.ownSession(req, id) : null;
    if (cur && cur.started_at) {
      // A running or finished exam: only the result date, activity and price may change.
      const results_at = b?.results_at !== undefined ? (b.results_at ? this.parseMoment(b.results_at, 'Natija sanasi') : null) : cur.results_at;
      await this.exec(`UPDATE mock_sessions SET results_at = :r, is_active = :a, price = :p WHERE id = :id`, {
        id,
        r: results_at,
        a: b?.is_active !== undefined ? !!b.is_active : cur.is_active,
        p: b?.price !== undefined ? int(b.price, 'Narx', 0, 100_000_000) : cur.price,
      });
      return this.getSession(req, id!);
    }
    // Tests are drawn per candidate when the exam starts. An explicit test is still accepted from old clients.
    const testId = b?.test_id ? int(b.test_id, 'Test', 1) : cur?.test_id ? Number(cur.test_id) : null;
    let t: LoadedTest | null = null;
    if (testId) {
      t = await this.loadTest(testId);
      if (t.center_id !== null && t.center_id !== c) throw new NotFoundException('Test topilmadi');
      const ready = t.totals.listening === 40 && t.totals.reading === 40 && t.parts.filter((p) => p.skill === 'writing' && p.instructions).length === 2;
      if (!ready) throw new BadRequestException(`Test to‘liq emas: listening ${t.totals.listening}/40, reading ${t.totals.reading}/40, writing ikki task kerak`);
    } else if (!(await this.readyTestCount(c))) {
      throw new BadRequestException('Bazada to‘liq test yo‘q. Avval kamida bitta test tayyorlang (40 listening, 40 reading, 2 writing).');
    }
    const v = {
      test_id: testId,
      title: b?.title !== undefined ? text(b.title, 200) : cur?.title || '',
      starts_at: b?.starts_at !== undefined ? this.parseMoment(b.starts_at, 'Boshlanish vaqti') : cur?.starts_at,
      seats: b?.seats !== undefined ? int(b.seats, 'Kompyuterlar soni', 1, 500) : Number(cur?.seats ?? 20),
      price: b?.price !== undefined ? int(b.price, 'Narx', 0, 100_000_000) : Number(cur?.price ?? 0),
      outsiders: b?.outsiders !== undefined ? !!b.outsiders : !!cur?.outsiders,
      is_active: b?.is_active !== undefined ? !!b.is_active : cur ? !!cur.is_active : true,
      results_at: b?.results_at !== undefined ? (b.results_at ? this.parseMoment(b.results_at, 'Natija sanasi') : null) : cur?.results_at ?? null,
    };
    if (!v.title) v.title = t?.title || 'IELTS Mock';
    if (!v.starts_at) throw new BadRequestException('Sana va vaqtni tanlang');
    if (v.results_at && new Date(v.results_at).getTime() < new Date(v.starts_at).getTime())
      throw new BadRequestException('Natija sanasi imtihondan keyin bo‘lsin');
    if (cur) {
      const booked = await this.one(`SELECT COUNT(*) AS n FROM mock_bookings WHERE session_id = :id AND status <> 'cancelled'`, { id });
      if (Number(booked.n) > v.seats) throw new BadRequestException(`${Number(booked.n)} kishi yozilgan, joylar soni undan kam bo‘lmasin`);
      await this.exec(
        `UPDATE mock_sessions SET test_id = :test_id, title = :title, starts_at = :starts_at, seats = :seats, price = :price,
           outsiders = :outsiders, is_active = :is_active, results_at = :results_at WHERE id = :id`,
        { ...v, id },
      );
      return this.getSession(req, id!);
    }
    const row = await this.one(
      `INSERT INTO mock_sessions (center_id, test_id, title, starts_at, seats, price, outsiders, is_active, results_at)
       VALUES (:c, :test_id, :title, :starts_at, :seats, :price, :outsiders, :is_active, :results_at) RETURNING id`,
      { ...v, c },
    );
    return this.getSession(req, Number(row.id));
  }

  async deleteSession(req: any, id: number) {
    const s = await this.ownSession(req, id);
    if (s.started_at) throw new BadRequestException('Boshlangan mockni o‘chirib bo‘lmaydi');
    const booked = await this.one(`SELECT COUNT(*) AS n FROM mock_bookings WHERE session_id = :id AND status <> 'cancelled'`, { id });
    if (Number(booked.n) > 0) {
      await this.exec(`UPDATE mock_sessions SET status = 'cancelled', is_active = false WHERE id = :id`, { id });
      await this.exec(`UPDATE mock_bookings SET status = 'cancelled' WHERE session_id = :id`, { id });
      return { ok: true, cancelled: true };
    }
    await this.exec(`DELETE FROM mock_sessions WHERE id = :id`, { id });
    return { ok: true };
  }

  private bookingName(b: any) {
    return b.student_id ? `${b.first_name || ''} ${b.last_name || ''}`.trim() || `#${b.student_id}` : b.guest_name || 'Mehmon';
  }

  async getSession(req: any, id: number) {
    const s = await this.ownSession(req, id);
    const test = s.test_id ? await this.one(`SELECT title FROM mock_tests WHERE id = :t`, { t: s.test_id }) : null;
    const rows = await this.q(
      `SELECT b.*, st.first_name, st.last_name, st.phone_number, bt.title AS test_title,
              t.first_name AS checker_first, t.last_name AS checker_last,
              sp.id AS speaking_id, sl.starts_at AS speaking_at, sp.band AS speaking_band,
              (SELECT COUNT(*) FROM mock_writing_scores w WHERE w.booking_id = b.id) AS w_scored,
              (SELECT AVG(w.band) FROM mock_writing_scores w WHERE w.booking_id = b.id) AS w_avg
         FROM mock_bookings b
         LEFT JOIN students st ON st.id = b.student_id
         LEFT JOIN teachers t ON t.id = b.writing_checker_id
         LEFT JOIN mock_tests bt ON bt.id = b.test_id
         LEFT JOIN mock_speaking sp ON sp.booking_id = b.id
         LEFT JOIN mock_speaking_slots sl ON sl.id = sp.slot_id
        WHERE b.session_id = :id ORDER BY b.status = 'cancelled', b.created_at`,
      { id },
    );
    const now = Date.now();
    const tl = this.timeline(s);
    const results = await this.resultsFor(rows.map((r) => Number(r.id)));
    return {
      ...this.shapeSession({ ...s, test_title: test?.title }),
      server_now: new Date(now).toISOString(),
      section: tl ? this.sectionAt(tl, now) : null,
      timeline: tl,
      bookings: rows.map((b) => {
        const answered = Object.values(b.answers || {}).filter((v) => v !== '' && v !== null && !(Array.isArray(v) && !v.length)).length;
        const r = results.get(Number(b.id));
        return {
          id: Number(b.id),
          student_id: num(b.student_id),
          name: this.bookingName(b),
          phone: b.student_id ? b.phone_number || '' : b.guest_phone || '',
          guest: !b.student_id,
          status: b.status,
          paid: !!b.paid,
          seat: num(b.seat),
          test_id: num(b.test_id),
          test_title: b.test_title || test?.title || null,
          waiting: !!b.waiting_at && !b.admitted_at,
          admitted: !!b.admitted_at,
          saved_at: b.saved_at,
          answered,
          violations: Number(b.violations) || 0,
          submitted: !!b.submitted_at,
          writing_checker_id: num(b.writing_checker_id),
          writing_checker: b.checker_first ? `${b.checker_first} ${b.checker_last || ''}`.trim() : null,
          writing_scored: Number(b.w_scored) || 0,
          speaking_id: num(b.speaking_id),
          speaking_at: b.speaking_at || null,
          result: r || null,
        };
      }),
    };
  }

  sectionAt(tl: Timeline, now: number): 'countdown' | 'listening' | 'reading' | 'writing' | 'finished' {
    if (now < tl.start) return 'countdown';
    if (now < tl.lEnd) return 'listening';
    if (now < tl.rEnd) return 'reading';
    if (now < tl.wEnd) return 'writing';
    return 'finished';
  }

  /** Starts the exam for everyone at once, `delay` seconds from now, so every computer counts down together. */
  async startSession(req: any, id: number, b: any) {
    const s = await this.ownSession(req, id);
    if (s.started_at) throw new BadRequestException('Mock allaqachon boshlangan');
    if (s.status === 'cancelled') throw new BadRequestException('Mock bekor qilingan');
    const admitted = await this.one(`SELECT COUNT(*) AS n FROM mock_bookings WHERE session_id = :id AND status <> 'cancelled' AND admitted_at IS NOT NULL`, { id });
    if (!Number(admitted.n)) throw new BadRequestException('Hali hech kimga ruxsat berilmagan');
    const delay = b?.delay !== undefined ? int(b.delay, 'Kutish', 5, 300) : 15;
    // One clock for the room, so every candidate keeps the standard lengths whatever test they drew.
    const t = s.test_id
      ? await this.one(`SELECT * FROM mock_tests WHERE id = :t`, { t: s.test_id })
      : { listening_minutes: 30, review_minutes: 2, reading_minutes: 60, writing_minutes: 60 };
    if (!s.test_id && !(await this.readyTestCount(Number(s.center_id)))) throw new BadRequestException('Bazada to‘liq test yo‘q');
    await this.exec(
      `UPDATE mock_sessions SET status = 'live', started_at = NOW() + make_interval(secs => :d), l_sec = :l, r_sec = :r, w_sec = :w WHERE id = :id AND started_at IS NULL`,
      {
        id,
        d: delay,
        l: (Number(t.listening_minutes) + Number(t.review_minutes)) * 60,
        r: Number(t.reading_minutes) * 60,
        w: Number(t.writing_minutes) * 60,
      },
    );
    await this.drawTests(id);
    return this.getSession(req, id);
  }

  /** Ends a running exam now (emergency); answers saved so far are marked. */
  async finishSession(req: any, id: number) {
    const s = await this.ownSession(req, id);
    if (!s.started_at || s.status !== 'live') throw new BadRequestException('Mock hozir ketayotgani yo‘q');
    const tl = this.timeline(s)!;
    const now = Date.now();
    // Shrink the remaining sections so the exam ends now; elapsed ones keep their length.
    const elapsed = Math.max(0, Math.floor((now - tl.start) / 1000));
    const l = Math.min(Number(s.l_sec), elapsed);
    const r = Math.min(Number(s.r_sec), Math.max(0, elapsed - l));
    const w = Math.max(0, elapsed - l - r);
    await this.exec(`UPDATE mock_sessions SET l_sec = :l, r_sec = :r, w_sec = :w WHERE id = :id`, { id, l, r, w });
    await this.finalize(id);
    return this.getSession(req, id);
  }

  /** Lets candidates who are waiting at a computer in (all, or the given bookings). */
  async admit(req: any, id: number, b: any) {
    const s = await this.ownSession(req, id);
    if (s.status === 'finished' || s.status === 'cancelled') throw new BadRequestException('Mock tugagan');
    const ids: number[] = Array.isArray(b?.booking_ids) ? b.booking_ids.map((x: any) => int(x, 'booking')) : [];
    const rows = await this.q(
      `SELECT id, paid FROM mock_bookings WHERE session_id = :id AND status <> 'cancelled' AND waiting_at IS NOT NULL AND admitted_at IS NULL
         ${ids.length ? 'AND id IN (:ids)' : ''}`,
      { id, ids },
    );
    const unpaid = Number(s.price) > 0 ? rows.filter((r) => !r.paid) : [];
    const ok = rows.filter((r) => !unpaid.includes(r));
    if (ok.length) await this.exec(`UPDATE mock_bookings SET admitted_at = NOW() WHERE id IN (:ids)`, { ids: ok.map((r) => r.id) });
    if (ok.length && s.started_at) await this.drawTests(id);
    return { admitted: ok.length, unpaid: unpaid.length };
  }

  /** Takes a computer's access back (wrong person, moved seat). The candidate can join again. */
  async revoke(req: any, bookingId: number) {
    const b = await this.ownBooking(req, bookingId);
    if (b.submitted_at) throw new BadRequestException('Imtihon topshirilgan');
    await this.exec(`UPDATE mock_bookings SET admitted_at = NULL, waiting_at = NULL, kiosk_token = NULL WHERE id = :id`, { id: bookingId });
    return { ok: true };
  }

  /* ======================================================== bookings */

  private async ownBooking(req: any, id: number) {
    const c = this.assertAdmin(req);
    const b = await this.one(`SELECT * FROM mock_bookings WHERE id = :id AND center_id = :c`, { id, c });
    if (!b) throw new NotFoundException('Yozilish topilmadi');
    return b;
  }

  /** Free seats, inside a transaction holding the session row. */
  private async takeSeat(sessionId: number, tx: any) {
    const s = await this.one(`SELECT * FROM mock_sessions WHERE id = :id FOR UPDATE`, { id: sessionId }, tx);
    if (!s) throw new NotFoundException('Mock topilmadi');
    if (!s.is_active || s.status === 'cancelled') throw new BadRequestException('Bu mockga yozilish yopiq');
    if (s.started_at) throw new BadRequestException('Mock boshlangan');
    const n = await this.one(`SELECT COUNT(*) AS n FROM mock_bookings WHERE session_id = :id AND status <> 'cancelled'`, { id: sessionId }, tx);
    if (Number(n.n) >= Number(s.seats)) throw new BadRequestException('Bo‘sh joy qolmadi');
    return s;
  }

  private async insertBooking(s: any, v: { student_id: number | null; guest_name: string | null; guest_phone: string | null; phone_key: string; paid: boolean }, tx: any) {
    try {
      const row = await this.one(
        `INSERT INTO mock_bookings (session_id, center_id, student_id, guest_name, guest_phone, phone_key, paid, paid_at)
         VALUES (:s, :c, :student_id, :guest_name, :guest_phone, :phone_key, :paid, CASE WHEN :paid THEN NOW() ELSE NULL END) RETURNING id`,
        { s: s.id, c: s.center_id, ...v },
        tx,
      );
      return Number(row.id);
    } catch (e: any) {
      if (/unique|duplicate/i.test(`${e?.name} ${e?.message} ${e?.parent?.message}`)) throw new BadRequestException('Bu mockga allaqachon yozilgan');
      throw e;
    }
  }

  /** Admin books a center student or a walk-in guest. */
  async addBooking(req: any, sessionId: number, b: any) {
    const c = this.assertAdmin(req);
    await this.ownSession(req, sessionId);
    return this.db.transaction(async (tx) => {
      const s = await this.takeSeat(sessionId, tx);
      if (b?.student_id) {
        const st = await this.one(`SELECT id, phone_number FROM students WHERE id = :id AND center_id = :c`, { id: int(b.student_id, 'O‘quvchi', 1), c }, tx);
        if (!st) throw new NotFoundException('O‘quvchi topilmadi');
        const id = await this.insertBooking(s, { student_id: Number(st.id), guest_name: null, guest_phone: null, phone_key: phoneKey(st.phone_number), paid: Number(s.price) === 0 || !!b?.paid }, tx);
        return { id };
      }
      const name = text(b?.guest_name, 120);
      const phone = text(b?.guest_phone, 20);
      if (!name || phoneKey(phone).length < 9) throw new BadRequestException('Ism va telefon raqamini to‘liq yozing');
      const id = await this.insertBooking(s, { student_id: null, guest_name: name, guest_phone: phone, phone_key: phoneKey(phone), paid: !!b?.paid }, tx);
      return { id };
    });
  }

  async updateBooking(req: any, id: number, body: any) {
    const b = await this.ownBooking(req, id);
    const sets: string[] = [];
    const rep: Record<string, any> = { id };
    if (body?.paid !== undefined) {
      sets.push(`paid = :paid, paid_at = CASE WHEN :paid THEN NOW() ELSE NULL END, paid_by = :by`);
      rep.paid = !!body.paid;
      rep.by = this.who(req).id || null;
    }
    if (body?.seat !== undefined) {
      sets.push(`seat = :seat`);
      rep.seat = body.seat === null || body.seat === '' ? null : int(body.seat, 'Kompyuter raqami', 1, 999);
    }
    if (body?.writing_checker_id !== undefined) {
      const tid = body.writing_checker_id ? int(body.writing_checker_id, 'Tekshiruvchi', 1) : null;
      if (tid) {
        const t = await this.one(`SELECT id FROM teachers WHERE id = :t AND center_id = :c`, { t: tid, c: b.center_id });
        if (!t) throw new NotFoundException('Ustoz topilmadi');
      }
      sets.push(`writing_checker_id = :tid`);
      rep.tid = tid;
    }
    if (body?.status === 'cancelled') {
      if (b.admitted_at || b.submitted_at) throw new BadRequestException('Imtihonga kirgan o‘quvchini bekor qilib bo‘lmaydi');
      sets.push(`status = 'cancelled', kiosk_token = NULL`);
      await this.exec(`DELETE FROM mock_speaking WHERE booking_id = :id`, { id });
    }
    if (!sets.length) return { ok: true };
    await this.exec(`UPDATE mock_bookings SET ${sets.join(', ')} WHERE id = :id`, rep);
    return { ok: true };
  }

  /** Spreads the session's unassigned writing scripts among the given teachers, round robin. */
  async assignCheckers(req: any, sessionId: number, b: any) {
    const s = await this.ownSession(req, sessionId);
    const ids: number[] = Array.isArray(b?.teacher_ids) ? [...new Set<number>(b.teacher_ids.map((x: any) => int(x, 'Ustoz', 1)))] : [];
    if (!ids.length) throw new BadRequestException('Kamida bitta ustozni tanlang');
    const ok = await this.q(`SELECT id FROM teachers WHERE id IN (:ids) AND center_id = :c`, { ids, c: s.center_id });
    if (ok.length !== ids.length) throw new NotFoundException('Ustoz topilmadi');
    const rows = await this.q(
      `SELECT id FROM mock_bookings WHERE session_id = :id AND status <> 'cancelled' ${b?.all ? '' : 'AND writing_checker_id IS NULL'} ORDER BY id`,
      { id: sessionId },
    );
    for (let i = 0; i < rows.length; i++) await this.exec(`UPDATE mock_bookings SET writing_checker_id = :t WHERE id = :id`, { t: ids[i % ids.length], id: rows[i].id });
    return { assigned: rows.length };
  }

  /** Sessions a student (or parent for a child) can book, with their own booking if any. */
  async openSessions(req: any, studentIdRaw?: any) {
    const { studentId, centerId } = await this.resolveStudent(req, studentIdRaw);
    const rows = await this.q(
      `SELECT s.*, (SELECT COUNT(*) FROM mock_bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled') AS booked,
              (SELECT b.id FROM mock_bookings b WHERE b.session_id = s.id AND b.student_id = :st AND b.status <> 'cancelled' LIMIT 1) AS mine
         FROM mock_sessions s
        WHERE s.center_id = :c AND s.is_active AND s.status = 'scheduled' AND s.started_at IS NULL AND s.starts_at > NOW()
        ORDER BY s.starts_at LIMIT 100`,
      { c: centerId, st: studentId },
    );
    return rows.map((s) => ({
      ...this.shapeSession(s),
      left: Math.max(0, Number(s.seats) - Number(s.booked)),
      my_booking_id: num(s.mine),
    }));
  }

  async bookSelf(req: any, sessionId: number, studentIdRaw?: any) {
    const { studentId, centerId } = await this.resolveStudent(req, studentIdRaw);
    if (!['student', 'parent', 'admin', 'super_admin'].includes(this.who(req).kind)) throw new ForbiddenException('Ruxsat yo‘q');
    return this.db.transaction(async (tx) => {
      const s = await this.takeSeat(sessionId, tx);
      if (Number(s.center_id) !== centerId) throw new NotFoundException('Mock topilmadi');
      if (new Date(s.starts_at).getTime() <= Date.now()) throw new BadRequestException('Bu mock vaqti o‘tgan');
      const st = await this.one(`SELECT phone_number FROM students WHERE id = :id`, { id: studentId }, tx);
      const id = await this.insertBooking(s, { student_id: studentId, guest_name: null, guest_phone: null, phone_key: phoneKey(st?.phone_number), paid: Number(s.price) === 0 }, tx);
      return { id, price: Number(s.price) };
    });
  }

  async cancelSelf(req: any, bookingId: number) {
    const b = await this.one(`SELECT b.*, s.started_at, s.starts_at FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id WHERE b.id = :id`, { id: bookingId });
    if (!b || !b.student_id) throw new NotFoundException('Yozilish topilmadi');
    await this.resolveStudent(req, b.student_id);
    if (!['student', 'parent'].includes(this.who(req).kind)) throw new ForbiddenException('Ruxsat yo‘q');
    if (b.started_at || new Date(b.starts_at).getTime() <= Date.now()) throw new BadRequestException('Mock boshlangan, bekor qilib bo‘lmaydi');
    if (b.paid && Number(b.paid_by)) throw new BadRequestException('To‘lov qilingan; bekor qilish uchun administratorga murojaat qiling');
    await this.exec(`UPDATE mock_bookings SET status = 'cancelled', kiosk_token = NULL WHERE id = :id`, { id: bookingId });
    await this.exec(`DELETE FROM mock_speaking WHERE booking_id = :id`, { id: bookingId });
    return { ok: true };
  }

  /* --------------------------------------------- walk-ins (public, no account) */

  async publicSessions(centerId: number) {
    const center = await this.one(`SELECT id, name FROM education_centers WHERE id = :c`, { c: centerId });
    if (!center) throw new NotFoundException('Markaz topilmadi');
    const rows = await this.q(
      `SELECT s.id, s.title, s.starts_at, s.price, s.seats,
              (SELECT COUNT(*) FROM mock_bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled') AS booked
         FROM mock_sessions s
        WHERE s.center_id = :c AND s.is_active AND s.outsiders AND s.status = 'scheduled' AND s.started_at IS NULL AND s.starts_at > NOW()
        ORDER BY s.starts_at LIMIT 50`,
      { c: centerId },
    );
    return {
      center: { id: Number(center.id), name: center.name },
      sessions: rows.map((s) => ({ id: Number(s.id), title: s.title, starts_at: s.starts_at, price: Number(s.price), left: Math.max(0, Number(s.seats) - Number(s.booked)) })),
    };
  }

  async publicBook(centerId: number, b: any) {
    const name = text(b?.name, 120);
    const phone = text(b?.phone, 20);
    if (name.length < 3 || phoneKey(phone).length < 9) throw new BadRequestException('Ism-familiya va telefon raqamini to‘liq yozing');
    const sessionId = int(b?.session_id, 'Mock', 1);
    return this.db.transaction(async (tx) => {
      const s = await this.takeSeat(sessionId, tx);
      if (Number(s.center_id) !== centerId || !s.outsiders) throw new NotFoundException('Mock topilmadi');
      if (new Date(s.starts_at).getTime() <= Date.now()) throw new BadRequestException('Bu mock vaqti o‘tgan');
      // A center student uses their own account instead.
      const own = await this.one(`SELECT id FROM students WHERE center_id = :c AND RIGHT(regexp_replace(COALESCE(phone_number, ''), '\\D', '', 'g'), 9) = :k LIMIT 1`, { c: centerId, k: phoneKey(phone) }, tx);
      if (own) throw new BadRequestException('Bu raqam markaz o‘quvchisiga tegishli. Ilmify ilovasi orqali yoziling.');
      const id = await this.insertBooking(s, { student_id: null, guest_name: name, guest_phone: phone, phone_key: phoneKey(phone), paid: Number(s.price) === 0 }, tx);
      return { id, title: s.title, starts_at: s.starts_at, price: Number(s.price) };
    });
  }

  /** Students matching a search (for adding a booking) and the center's teachers (checkers, examiners). */
  async people(req: any, q?: string) {
    const c = this.assertAdmin(req);
    const term = text(q, 60);
    const digits = term.replace(/\D/g, '');
    const students = term.length >= 2
      ? await this.q(
          `SELECT id, first_name, last_name, phone_number FROM students
            WHERE center_id = :c AND ((first_name || ' ' || COALESCE(last_name, '')) ILIKE :like OR (COALESCE(last_name, '') || ' ' || first_name) ILIKE :like
                  OR (:d <> '' AND regexp_replace(COALESCE(phone_number, ''), '\\D', '', 'g') LIKE :dl))
            ORDER BY first_name, last_name LIMIT 20`,
          { c, like: `%${term}%`, d: digits.length >= 3 ? digits : '', dl: `%${digits}%` },
        )
      : [];
    const teachers = await this.q(`SELECT id, first_name, last_name FROM teachers WHERE center_id = :c ORDER BY first_name, last_name LIMIT 300`, { c });
    return {
      students: students.map((s) => ({ id: Number(s.id), name: `${s.first_name || ''} ${s.last_name || ''}`.trim(), phone: s.phone_number || '' })),
      teachers: teachers.map((t) => ({ id: Number(t.id), name: `${t.first_name || ''} ${t.last_name || ''}`.trim() })),
    };
  }

  /* ======================================================== speaking */

  async listSlots(req: any, from?: string, to?: string) {
    const c = this.assertStaff(req);
    const rows = await this.q(
      `SELECT sl.*, t.first_name AS ex_first, t.last_name AS ex_last, sp.id AS sp_id, sp.booking_id, sp.band,
              b.student_id, b.guest_name, st.first_name, st.last_name, ms.title AS session_title
         FROM mock_speaking_slots sl
         LEFT JOIN teachers t ON t.id = sl.examiner_id
         LEFT JOIN mock_speaking sp ON sp.slot_id = sl.id
         LEFT JOIN mock_bookings b ON b.id = sp.booking_id
         LEFT JOIN students st ON st.id = b.student_id
         LEFT JOIN mock_sessions ms ON ms.id = b.session_id
        WHERE sl.center_id = :c
          AND (CAST(:f AS date) IS NULL OR (sl.starts_at AT TIME ZONE 'Asia/Tashkent')::date >= CAST(:f AS date))
          AND (CAST(:t AS date) IS NULL OR (sl.starts_at AT TIME ZONE 'Asia/Tashkent')::date <= CAST(:t AS date))
        ORDER BY sl.starts_at LIMIT 1000`,
      { c, f: from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : null, t: to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : null },
    );
    return rows.map((r) => this.shapeSlot(r));
  }

  private shapeSlot(r: any) {
    return {
      id: Number(r.id),
      starts_at: r.starts_at,
      minutes: Number(r.minutes),
      room: r.room || '',
      is_active: !!r.is_active,
      examiner_id: num(r.examiner_id),
      examiner: r.ex_first ? `${r.ex_first} ${r.ex_last || ''}`.trim() : null,
      speaking_id: num(r.sp_id),
      booking_id: num(r.booking_id),
      candidate: r.booking_id ? this.bookingName(r) : null,
      session_title: r.session_title || null,
      band: num(r.band),
    };
  }

  /** Creates slots every `minutes` from `from` to `to` on a day, for one examiner. */
  async createSlots(req: any, b: any) {
    const c = this.assertAdmin(req);
    const day = String(b?.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new BadRequestException('Sanani tanlang');
    const hm = (v: any, what: string) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(v || ''));
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new BadRequestException(`${what} noto‘g‘ri`);
      return Number(m[1]) * 60 + Number(m[2]);
    };
    const from = hm(b?.from, 'Boshlanish');
    const to = hm(b?.to, 'Tugash');
    const minutes = int(b?.minutes ?? 15, 'Davomiyligi', 5, 60);
    if (to <= from) throw new BadRequestException('Tugash vaqti boshlanishdan keyin bo‘lsin');
    const examiner = b?.examiner_id ? int(b.examiner_id, 'Imtihonchi', 1) : null;
    if (examiner) {
      const t = await this.one(`SELECT id FROM teachers WHERE id = :t AND center_id = :c`, { t: examiner, c });
      if (!t) throw new NotFoundException('Ustoz topilmadi');
    }
    const [y, mo, d] = day.split('-').map(Number);
    let made = 0;
    for (let m = from; m + minutes <= to; m += minutes) {
      // Wall-clock time in Tashkent (UTC+5, no DST), whatever the server's own zone is.
      const at = new Date(Date.UTC(y, mo - 1, d) + (m - 300) * 60_000);
      const clash = examiner
        ? await this.one(`SELECT 1 AS x FROM mock_speaking_slots WHERE center_id = :c AND examiner_id = :e AND starts_at = :at`, { c, e: examiner, at })
        : null;
      if (clash) continue;
      await this.exec(`INSERT INTO mock_speaking_slots (center_id, starts_at, minutes, examiner_id, room) VALUES (:c, :at, :m, :e, :room)`, {
        c,
        at,
        m: minutes,
        e: examiner,
        room: text(b?.room, 60) || null,
      });
      made++;
    }
    return { created: made };
  }

  async updateSlot(req: any, id: number, b: any) {
    const c = this.assertAdmin(req);
    const sl = await this.one(`SELECT * FROM mock_speaking_slots WHERE id = :id AND center_id = :c`, { id, c });
    if (!sl) throw new NotFoundException('Speaking vaqti topilmadi');
    const examiner = b?.examiner_id !== undefined ? (b.examiner_id ? int(b.examiner_id, 'Imtihonchi', 1) : null) : sl.examiner_id;
    if (examiner && b?.examiner_id !== undefined) {
      const t = await this.one(`SELECT id FROM teachers WHERE id = :t AND center_id = :c`, { t: examiner, c });
      if (!t) throw new NotFoundException('Ustoz topilmadi');
    }
    await this.exec(`UPDATE mock_speaking_slots SET examiner_id = :e, is_active = :a, room = :room WHERE id = :id`, {
      id,
      e: examiner,
      a: b?.is_active !== undefined ? !!b.is_active : sl.is_active,
      room: b?.room !== undefined ? text(b.room, 60) || null : sl.room,
    });
    return { ok: true };
  }

  async deleteSlot(req: any, id: number) {
    const c = this.assertAdmin(req);
    const sp = await this.one(`SELECT sp.id FROM mock_speaking sp JOIN mock_speaking_slots sl ON sl.id = sp.slot_id WHERE sl.id = :id AND sl.center_id = :c`, { id, c });
    if (sp) throw new BadRequestException('Bu vaqtga o‘quvchi yozilgan. Avval bronni bekor qiling.');
    await this.exec(`DELETE FROM mock_speaking_slots WHERE id = :id AND center_id = :c`, { id, c });
    return { ok: true };
  }

  /** Free speaking slots from now on (for a student choosing a time). */
  async openSlots(req: any, studentIdRaw?: any) {
    const { centerId } = await this.resolveStudent(req, studentIdRaw);
    const rows = await this.q(
      `SELECT sl.* FROM mock_speaking_slots sl
        WHERE sl.center_id = :c AND sl.is_active AND sl.starts_at > NOW()
          AND NOT EXISTS (SELECT 1 FROM mock_speaking sp WHERE sp.slot_id = sl.id)
        ORDER BY sl.starts_at LIMIT 300`,
      { c: centerId },
    );
    return rows.map((r) => ({ id: Number(r.id), starts_at: r.starts_at, minutes: Number(r.minutes), room: r.room || '' }));
  }

  /** Books (or moves) the speaking test of a mock booking onto a slot. */
  async bookSpeaking(req: any, slotId: number, b: any) {
    const bookingId = int(b?.booking_id, 'Mock yozilishi', 1);
    const bk = await this.one(`SELECT * FROM mock_bookings WHERE id = :id AND status <> 'cancelled'`, { id: bookingId });
    if (!bk) throw new NotFoundException('Mock yozilishi topilmadi');
    const kind = this.who(req).kind;
    if (kind === 'admin' || kind === 'super_admin') {
      if (Number(bk.center_id) !== this.assertAdmin(req)) throw new NotFoundException('Mock yozilishi topilmadi');
    } else {
      if (!bk.student_id || !['student', 'parent'].includes(kind)) throw new ForbiddenException('Ruxsat yo‘q');
      await this.resolveStudent(req, bk.student_id);
    }
    return this.db.transaction(async (tx) => {
      const sl = await this.one(`SELECT * FROM mock_speaking_slots WHERE id = :id AND center_id = :c FOR UPDATE`, { id: slotId, c: bk.center_id }, tx);
      if (!sl || !sl.is_active) throw new NotFoundException('Speaking vaqti topilmadi');
      if (new Date(sl.starts_at).getTime() <= Date.now() && !this.isAdmin(req)) throw new BadRequestException('Bu vaqt o‘tib ketgan');
      const taken = await this.one(`SELECT booking_id FROM mock_speaking WHERE slot_id = :id`, { id: slotId }, tx);
      if (taken && Number(taken.booking_id) !== bookingId) throw new BadRequestException('Bu vaqt band');
      const mine = await this.one(`SELECT * FROM mock_speaking WHERE booking_id = :b`, { b: bookingId }, tx);
      if (mine?.scored_at) throw new BadRequestException('Speaking allaqachon baholangan');
      if (mine) await this.exec(`UPDATE mock_speaking SET slot_id = :s WHERE id = :id`, { s: slotId, id: mine.id }, tx);
      else await this.exec(`INSERT INTO mock_speaking (slot_id, booking_id) VALUES (:s, :b)`, { s: slotId, b: bookingId }, tx);
      return { ok: true };
    });
  }

  async cancelSpeaking(req: any, speakingId: number) {
    const sp = await this.one(`SELECT sp.*, b.student_id, b.center_id FROM mock_speaking sp JOIN mock_bookings b ON b.id = sp.booking_id WHERE sp.id = :id`, { id: speakingId });
    if (!sp) throw new NotFoundException('Speaking bron topilmadi');
    if (this.isAdmin(req)) {
      if (Number(sp.center_id) !== this.assertAdmin(req)) throw new NotFoundException('Speaking bron topilmadi');
    } else {
      if (!['student', 'parent'].includes(this.who(req).kind)) throw new ForbiddenException('Ruxsat yo‘q');
      await this.resolveStudent(req, sp.student_id);
    }
    if (sp.scored_at) throw new BadRequestException('Baholangan speakingni bekor qilib bo‘lmaydi');
    await this.exec(`DELETE FROM mock_speaking WHERE id = :id`, { id: speakingId });
    return { ok: true };
  }

  /* ======================================================== grading (teachers, admins) */

  /** Writing scripts and speaking tests waiting for this teacher (admins: everyone's). */
  async reviewQueue(req: any) {
    const c = this.assertStaff(req);
    const { kind, id } = this.who(req);
    const teacher = kind === 'teacher' ? id : null;
    const writing = await this.q(
      `SELECT b.id, b.student_id, b.guest_name, st.first_name, st.last_name, s.title, s.starts_at, b.writing_checker_id,
              (SELECT COUNT(*) FROM mock_writing_scores w WHERE w.booking_id = b.id) AS scored
         FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id LEFT JOIN students st ON st.id = b.student_id
        WHERE b.center_id = :c AND b.status <> 'cancelled' AND b.submitted_at IS NOT NULL
          AND (CAST(:t AS integer) IS NULL OR b.writing_checker_id = :t)
        ORDER BY (SELECT COUNT(*) FROM mock_writing_scores w WHERE w.booking_id = b.id) >= 2, s.starts_at DESC LIMIT 300`,
      { c, t: teacher },
    );
    const speaking = await this.q(
      `SELECT sp.id, sp.booking_id, sp.band, sp.scored_at, sl.starts_at, sl.room, sl.examiner_id, b.student_id, b.guest_name, st.first_name, st.last_name, s.title
         FROM mock_speaking sp JOIN mock_speaking_slots sl ON sl.id = sp.slot_id JOIN mock_bookings b ON b.id = sp.booking_id
         JOIN mock_sessions s ON s.id = b.session_id LEFT JOIN students st ON st.id = b.student_id
        WHERE b.center_id = :c AND b.status <> 'cancelled' AND (CAST(:t AS integer) IS NULL OR sl.examiner_id = :t)
        ORDER BY sp.scored_at IS NOT NULL, sl.starts_at LIMIT 300`,
      { c, t: teacher },
    );
    return {
      writing: writing.map((w) => ({
        booking_id: Number(w.id),
        name: this.bookingName(w),
        session: w.title,
        date: w.starts_at,
        scored: Number(w.scored),
        done: Number(w.scored) >= 2,
        checker_id: num(w.writing_checker_id),
      })),
      speaking: speaking.map((s) => ({
        id: Number(s.id),
        booking_id: Number(s.booking_id),
        name: this.bookingName(s),
        session: s.title,
        at: s.starts_at,
        room: s.room || '',
        band: num(s.band),
        done: !!s.scored_at,
      })),
    };
  }

  /** A booking a staff member may grade: admins any in the center, teachers the scripts assigned to them. */
  private async gradable(req: any, bookingId: number, what: 'writing' | 'speaking') {
    const c = this.assertStaff(req);
    const b = await this.one(`SELECT * FROM mock_bookings WHERE id = :id AND center_id = :c AND status <> 'cancelled'`, { id: bookingId, c });
    if (!b) throw new NotFoundException('Yozilish topilmadi');
    const { kind, id } = this.who(req);
    if (kind === 'teacher') {
      if (what === 'writing' && Number(b.writing_checker_id) !== id) throw new ForbiddenException('Bu ish sizga biriktirilmagan');
      if (what === 'speaking') {
        const sp = await this.one(`SELECT sl.examiner_id FROM mock_speaking sp JOIN mock_speaking_slots sl ON sl.id = sp.slot_id WHERE sp.booking_id = :b`, { b: bookingId });
        if (!sp || Number(sp.examiner_id) !== id) throw new ForbiddenException('Bu speaking sizga biriktirilmagan');
      }
    }
    return b;
  }

  async scoreWriting(req: any, bookingId: number, body: any) {
    const b = await this.gradable(req, bookingId, 'writing');
    if (!b.submitted_at) throw new BadRequestException('Imtihon hali tugamagan');
    const task = int(body?.task, 'Task', 1, 2);
    const ta = bandValue(body?.ta, task === 1 ? 'Task Achievement' : 'Task Response');
    const cc = bandValue(body?.cc, 'Coherence and Cohesion');
    const lr = bandValue(body?.lr, 'Lexical Resource');
    const gra = bandValue(body?.gra, 'Grammatical Range and Accuracy');
    const band = criteriaBand(ta, cc, lr, gra);
    const { kind, id } = this.who(req);
    await this.exec(
      `INSERT INTO mock_writing_scores (booking_id, task, ta, cc, lr, gra, band, feedback, teacher_id, kind)
       VALUES (:b, :task, :ta, :cc, :lr, :gra, :band, :fb, :t, :k)
       ON CONFLICT (booking_id, task) DO UPDATE SET ta = :ta, cc = :cc, lr = :lr, gra = :gra, band = :band, feedback = :fb, teacher_id = :t, kind = :k, scored_at = NOW()`,
      { b: bookingId, task, ta, cc, lr, gra, band, fb: text(body?.feedback, 8000) || null, t: id || null, k: kind },
    );
    return { band };
  }

  async scoreSpeaking(req: any, speakingId: number, body: any) {
    const sp = await this.one(`SELECT * FROM mock_speaking WHERE id = :id`, { id: speakingId });
    if (!sp) throw new NotFoundException('Speaking topilmadi');
    await this.gradable(req, Number(sp.booking_id), 'speaking');
    const fc = bandValue(body?.fc, 'Fluency and Coherence');
    const lr = bandValue(body?.lr, 'Lexical Resource');
    const gra = bandValue(body?.gra, 'Grammatical Range and Accuracy');
    const p = bandValue(body?.p, 'Pronunciation');
    const band = criteriaBand(fc, lr, gra, p);
    const { kind, id } = this.who(req);
    await this.exec(
      `UPDATE mock_speaking SET fc = :fc, lr = :lr, gra = :gra, p = :p, band = :band, feedback = :fb, examiner_id = :t, kind = :k, scored_at = NOW() WHERE id = :id`,
      { id: speakingId, fc, lr, gra, p, band, fb: text(body?.feedback, 8000) || null, t: id || null, k: kind },
    );
    return { band };
  }

  /* ======================================================== results */

  /** Section and overall bands for bookings (null where not yet known). */
  async resultsFor(ids: number[]) {
    const out = new Map<number, any>();
    if (!ids.length) return out;
    const rows = await this.q(
      `SELECT b.id, b.listening_raw, b.reading_raw, b.submitted_at, sp.band AS sp_band,
              (SELECT band FROM mock_writing_scores w WHERE w.booking_id = b.id AND w.task = 1) AS w1,
              (SELECT band FROM mock_writing_scores w WHERE w.booking_id = b.id AND w.task = 2) AS w2
         FROM mock_bookings b LEFT JOIN mock_speaking sp ON sp.booking_id = b.id WHERE b.id IN (:ids)`,
      { ids },
    );
    for (const r of rows) {
      if (!r.submitted_at) continue;
      const l = r.listening_raw === null ? null : listeningBand(Number(r.listening_raw));
      const rd = r.reading_raw === null ? null : readingBand(Number(r.reading_raw));
      const w = writingBand(num(r.w1), num(r.w2));
      const s = num(r.sp_band);
      out.set(Number(r.id), {
        listening_raw: num(r.listening_raw),
        reading_raw: num(r.reading_raw),
        listening: l,
        reading: rd,
        writing: w,
        writing_task1: num(r.w1),
        writing_task2: num(r.w2),
        speaking: s,
        overall: l !== null && rd !== null && w !== null && s !== null ? overallBand(l, rd, w, s) : null,
      });
    }
    return out;
  }

  /** Bookings of a student with session info, speaking time and (when published) the result. */
  async myExams(req: any, studentIdRaw?: any) {
    const { studentId } = await this.resolveStudent(req, studentIdRaw);
    const staff = ['admin', 'super_admin', 'teacher'].includes(this.who(req).kind);
    const rows = await this.q(
      `SELECT b.*, s.title, s.starts_at, s.status AS s_status, s.started_at, s.l_sec, s.r_sec, s.w_sec, s.results_at, s.price,
              sp.id AS sp_id, sl.starts_at AS sp_at, sl.room AS sp_room
         FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id
         LEFT JOIN mock_speaking sp ON sp.booking_id = b.id LEFT JOIN mock_speaking_slots sl ON sl.id = sp.slot_id
        WHERE b.student_id = :st AND b.status <> 'cancelled' ORDER BY s.starts_at DESC LIMIT 100`,
      { st: studentId },
    );
    const res = await this.resultsFor(rows.map((r) => Number(r.id)));
    return rows.map((r) => {
      const published = this.isPublished(r);
      const result = res.get(Number(r.id)) || null;
      return {
        booking_id: Number(r.id),
        title: r.title,
        starts_at: r.starts_at,
        status: r.s_status,
        paid: !!r.paid,
        price: Number(r.price),
        speaking: r.sp_id ? { id: Number(r.sp_id), at: r.sp_at, room: r.sp_room || '' } : null,
        results_at: r.results_at,
        submitted: !!r.submitted_at,
        published,
        result: published || staff ? result : null,
      };
    });
  }

  private isPublished(r: any) {
    return !!(r.submitted_at && r.results_at && new Date(r.results_at).getTime() <= Date.now());
  }

  /** The full result of one mock: every question, the writing with its scores, the speaking scores. */
  async examDetail(req: any, bookingId: number) {
    const b = await this.one(
      `SELECT b.*, s.title, s.starts_at, COALESCE(b.test_id, s.test_id) AS test_id, s.results_at, s.center_id AS s_center FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id WHERE b.id = :id AND b.status <> 'cancelled'`,
      { id: bookingId },
    );
    if (!b) throw new NotFoundException('Natija topilmadi');
    const { kind, id: me, centerId } = this.who(req);
    const staff = ['admin', 'super_admin', 'teacher'].includes(kind);
    if (staff) {
      if (Number(b.center_id) !== centerId) throw new NotFoundException('Natija topilmadi');
      // A teacher sees their own groups' students and the scripts or speaking tests given to them.
      if (kind === 'teacher' && Number(b.writing_checker_id) !== me) {
        const examiner = await this.one(
          `SELECT 1 AS x FROM mock_speaking sp JOIN mock_speaking_slots sl ON sl.id = sp.slot_id WHERE sp.booking_id = :b AND sl.examiner_id = :t`,
          { b: bookingId, t: me },
        );
        if (!examiner) {
          if (!b.student_id) throw new ForbiddenException('Bu natijaga ruxsat yo‘q');
          await this.resolveStudent(req, b.student_id);
        }
      }
    } else {
      if (!b.student_id) throw new NotFoundException('Natija topilmadi');
      await this.resolveStudent(req, b.student_id);
    }
    if (!staff && !this.isPublished(b)) throw new ForbiddenException('Natija hali e’lon qilinmagan');
    if (!b.submitted_at) throw new BadRequestException('Imtihon hali tugamagan');
    const t = await this.loadTest(Number(b.test_id));
    const marked = this.mark(t, b.answers || {});
    const res = (await this.resultsFor([bookingId])).get(bookingId);
    const ws = await this.q(`SELECT * FROM mock_writing_scores WHERE booking_id = :id ORDER BY task`, { id: bookingId });
    const sp = await this.one(`SELECT sp.*, sl.starts_at FROM mock_speaking sp JOIN mock_speaking_slots sl ON sl.id = sp.slot_id WHERE sp.booking_id = :id`, { id: bookingId });
    const st = b.student_id ? await this.one(`SELECT first_name, last_name FROM students WHERE id = :id`, { id: b.student_id }) : null;
    const writingParts = t.parts.filter((p) => p.skill === 'writing');
    return {
      booking_id: bookingId,
      name: st ? `${st.first_name || ''} ${st.last_name || ''}`.trim() : b.guest_name,
      title: b.title,
      starts_at: b.starts_at,
      results_at: b.results_at,
      published: this.isPublished(b),
      result: res,
      questions: marked.items,
      groups: marked.groups,
      parts: t.parts
        .filter((p) => p.skill !== 'writing')
        .map((p) => ({ skill: p.skill, part: p.part, title: p.title, passage: p.skill === 'reading' ? p.passage : '', audio: p.skill === 'listening' ? p.audio : null })),
      writing: writingParts.map((p) => {
        const sc = ws.find((w) => Number(w.task) === p.part);
        const answer = String((b.writing || {})[String(p.part)] || '');
        return {
          task: p.part,
          prompt: p.instructions,
          image: p.image,
          min_words: p.min_words,
          answer,
          words: answer.trim() ? answer.trim().split(/\s+/).length : 0,
          score: sc
            ? { ta: Number(sc.ta), cc: Number(sc.cc), lr: Number(sc.lr), gra: Number(sc.gra), band: Number(sc.band), feedback: sc.feedback || '' }
            : null,
        };
      }),
      speaking: sp
        ? {
            id: Number(sp.id),
            at: sp.starts_at,
            score: sp.scored_at ? { fc: Number(sp.fc), lr: Number(sp.lr), gra: Number(sp.gra), p: Number(sp.p), band: Number(sp.band), feedback: sp.feedback || '' } : null,
          }
        : null,
      violations: staff ? Number(b.violations) || 0 : undefined,
    };
  }

  /** Results list for staff, filterable by session and minimum overall band. */
  async results(req: any, sessionId?: any, minBand?: any) {
    const c = this.assertStaff(req);
    const { kind, id } = this.who(req);
    const sid = sessionId ? int(sessionId, 'Mock', 1) : null;
    const rows = await this.q(
      `SELECT b.id, b.student_id, b.guest_name, b.guest_phone, st.first_name, st.last_name, st.phone_number, s.id AS session_id, s.title, s.starts_at, s.results_at, b.submitted_at
         FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id LEFT JOIN students st ON st.id = b.student_id
        WHERE b.center_id = :c AND b.status <> 'cancelled' AND b.submitted_at IS NOT NULL AND (CAST(:sid AS integer) IS NULL OR s.id = :sid)
          AND (:kind <> 'teacher' OR b.writing_checker_id = :t OR EXISTS (
                SELECT 1 FROM group_students gs JOIN groups g ON g.id = gs.group_id
                 WHERE gs.student_id = b.student_id AND gs.left_date IS NULL AND (g.teacher_id = :t OR g.support_teacher_id = :t)))
        ORDER BY s.starts_at DESC, b.id LIMIT 2000`,
      { c, sid, kind, t: id },
    );
    const res = await this.resultsFor(rows.map((r) => Number(r.id)));
    const min = minBand !== undefined && minBand !== '' ? Number(minBand) : null;
    return rows
      .map((r) => ({
        booking_id: Number(r.id),
        student_id: num(r.student_id),
        name: this.bookingName(r),
        phone: r.student_id ? r.phone_number || '' : r.guest_phone || '',
        session_id: Number(r.session_id),
        session: r.title,
        date: r.starts_at,
        results_at: r.results_at,
        published: this.isPublished(r),
        ...(res.get(Number(r.id)) || {}),
      }))
      .filter((r: any) => min === null || (r.overall !== null && r.overall !== undefined && r.overall >= min));
  }

  /** Mock results of students, by day, for the journal: { [student_id]: [{ date, overall, ... }] }. */
  /** IELTS mocks of these students between `from` (inclusive) and `to` (exclusive), for the journal. */
  async journalMocks(studentIds: number[], from: string, to: string, staff: boolean) {
    if (!studentIds.length) return {};
    const rows = await this.q(
      `SELECT b.id, b.student_id, b.submitted_at, s.results_at, s.title, to_char(s.starts_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day
         FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id
        WHERE b.student_id IN (:ids) AND b.status <> 'cancelled' AND s.status <> 'cancelled' AND b.submitted_at IS NOT NULL
          AND (s.starts_at AT TIME ZONE 'Asia/Tashkent')::date >= CAST(:f AS date) AND (s.starts_at AT TIME ZONE 'Asia/Tashkent')::date < CAST(:t AS date)`,
      { ids: studentIds, f: from, t: to },
    );
    const res = await this.resultsFor(rows.map((r) => Number(r.id)));
    const out: Record<number, any[]> = {};
    for (const r of rows) {
      const published = this.isPublished(r);
      const x = res.get(Number(r.id));
      (out[Number(r.student_id)] ||= []).push({
        booking_id: Number(r.id),
        date: r.day,
        title: r.title,
        overall: published || staff ? x?.overall ?? null : null,
        listening: published || staff ? x?.listening ?? null : null,
        reading: published || staff ? x?.reading ?? null : null,
        writing: published || staff ? x?.writing ?? null : null,
        speaking: published || staff ? x?.speaking ?? null : null,
        published,
      });
    }
    return out;
  }

  /* ======================================================== lifecycle */

  /** Marks every submitted answer sheet of a session whose time is over. */
  async finalize(sessionId: number) {
    const s = await this.one(`SELECT * FROM mock_sessions WHERE id = :id`, { id: sessionId });
    if (!s?.started_at) return;
    // Anyone let in without a drawn test (never opened the paper) still gets one, so their sheet can be marked.
    await this.drawTests(sessionId).catch(() => undefined);
    const rows = await this.q(
      `SELECT id, answers, COALESCE(test_id, CAST(:st AS integer)) AS test_id FROM mock_bookings WHERE session_id = :id AND status <> 'cancelled' AND admitted_at IS NOT NULL`,
      { id: sessionId, st: s.test_id ?? null },
    );
    const tests = new Map<number, LoadedTest>();
    for (const r of rows) {
      if (!r.test_id) continue;
      const tid = Number(r.test_id);
      if (!tests.has(tid)) tests.set(tid, await this.loadTest(tid));
      const { raw } = this.mark(tests.get(tid)!, r.answers || {});
      await this.exec(
        `UPDATE mock_bookings SET listening_raw = :l, reading_raw = :r, submitted_at = COALESCE(submitted_at, NOW()), kiosk_token = NULL WHERE id = :id`,
        { id: r.id, l: raw.listening, r: raw.reading },
      );
    }
    await this.exec(`UPDATE mock_sessions SET status = 'finished' WHERE id = :id`, { id: sessionId });
  }

  @Cron('*/20 * * * * *')
  async tick() {
    try {
      const due = await this.q(
        `SELECT id FROM mock_sessions WHERE status = 'live' AND started_at IS NOT NULL
           AND started_at + make_interval(secs => l_sec + r_sec + w_sec + :g) <= NOW()`,
        { g: GRACE_SEC },
      );
      for (const s of due) await this.finalize(Number(s.id));
      await this.publishDue();
    } catch (e: any) {
      this.log.error(`tick: ${e?.message || e}`);
    }
  }

  /** Sends the result to everyone whose result date has come and whose writing and speaking are graded. */
  async publishDue() {
    const rows = await this.q(
      `SELECT b.id, b.student_id, b.guest_phone, b.center_id, s.title FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id
        WHERE b.notified_at IS NULL AND b.submitted_at IS NOT NULL AND b.status <> 'cancelled'
          AND s.results_at IS NOT NULL AND s.results_at <= NOW()
          AND (SELECT COUNT(*) FROM mock_writing_scores w WHERE w.booking_id = b.id) >= 2
          AND EXISTS (SELECT 1 FROM mock_speaking sp WHERE sp.booking_id = b.id AND sp.scored_at IS NOT NULL)
        LIMIT 200`,
    );
    if (!rows.length) return;
    const res = await this.resultsFor(rows.map((r) => Number(r.id)));
    for (const r of rows) {
      await this.exec(`UPDATE mock_bookings SET notified_at = NOW() WHERE id = :id`, { id: r.id });
      // The result card as a PDF to the student's and parents' Telegram chats.
      void this.tgBot?.mockPublished(Number(r.id));
      const ov = res.get(Number(r.id))?.overall;
      const overall = ov === null || ov === undefined ? '' : Number(ov).toFixed(1);
      const title = `IELTS mock natijasi: ${overall ?? ''}`.trim();
      const description = `${r.title} natijangiz e’lon qilindi. Umumiy ball: ${overall}. Har bir bo‘lim va xatolarni “Imtihonlar” bo‘limida ko‘ring.`;
      try {
        if (r.student_id) {
          await this.notifications.send({ student_ids: [Number(r.student_id)], title, description, link: `/exams/${r.id}`, center_id: Number(r.center_id), sender_type: 'system' } as any);
        } else if (r.guest_phone) {
          await this.sms.sendSms(String(r.guest_phone), `${r.title}: IELTS mock natijangiz ${overall}. Batafsil ma'lumot uchun markazga murojaat qiling.`, undefined, Number(r.center_id));
        }
      } catch (e: any) {
        this.log.warn(`notify booking ${r.id}: ${e?.message || e}`);
      }
    }
  }
}
