import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize, Transaction } from 'sequelize';
import { localDateStr } from '../../common/time';
import { int, SqlService, text } from '../../common/sql-service';
import { CoinsService } from '../coins/coins.service';
import { FeaturesService } from '../features/features.service';
import { cleanContent, grade, MANUAL, publicContent, questionKeys, TASK_TYPES, TaskType, TYPE_LABEL } from './grader';

export const SKILLS = ['reading', 'listening', 'writing', 'speaking', 'grammar', 'vocabulary'] as const;
export const THEMES = ['green', 'purple', 'navy', 'brown', 'orange', 'teal', 'red', 'blue'] as const;
export const DAY_TYPES = ['lesson', 'holiday', 'exam', 'revision'] as const;

/** Tashkent calendar day of a lesson row (dates are stored as timestamps at local midnight). */
export const LOCAL_DAY = (col: string) => `(${col} AT TIME ZONE 'Asia/Tashkent')::date`;

interface TaskS {
  id: number;
  type: TaskType;
  q: number;
}
interface ExS {
  id: number;
  skill: string;
  tasks: TaskS[];
}
type Structure = Map<number, ExS[]>;
type AnswerAgg = Map<string, { ok: number; score: number | null }>; // key `${student}:${task}`

const r1 = (n: number) => Math.round(n * 10) / 10;

@Injectable()
export class LmsService extends SqlService implements OnModuleInit {
  constructor(
    @InjectConnection() db: Sequelize,
    readonly features: FeaturesService,
    readonly coins: CoinsService,
  ) {
    super(db);
  }

  async onModuleInit() {
    const sql = [
      `CREATE TABLE IF NOT EXISTS lms_levels (
        id SERIAL PRIMARY KEY, center_id INTEGER NOT NULL, name VARCHAR(120) NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE INDEX IF NOT EXISTS lms_levels_center ON lms_levels (center_id)`,
      `CREATE TABLE IF NOT EXISTS lms_units (
        id SERIAL PRIMARY KEY, center_id INTEGER NOT NULL, level_id INTEGER REFERENCES lms_levels(id) ON DELETE SET NULL,
        code VARCHAR(20), title VARCHAR(200) NOT NULL, subtitle VARCHAR(300), theme VARCHAR(16) NOT NULL DEFAULT 'green',
        cover VARCHAR(300), video_url VARCHAR(500), video_title VARCHAR(200), film_url VARCHAR(500), film_title VARCHAR(200),
        sort INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE INDEX IF NOT EXISTS lms_units_center ON lms_units (center_id, level_id)`,
      `CREATE TABLE IF NOT EXISTS lms_words (
        id SERIAL PRIMARY KEY, unit_id INTEGER NOT NULL REFERENCES lms_units(id) ON DELETE CASCADE,
        word VARCHAR(160) NOT NULL, translation VARCHAR(300), definition TEXT, example TEXT, image VARCHAR(300), sort INTEGER NOT NULL DEFAULT 0)`,
      `CREATE INDEX IF NOT EXISTS lms_words_unit ON lms_words (unit_id)`,
      `CREATE TABLE IF NOT EXISTS lms_exercises (
        id SERIAL PRIMARY KEY, unit_id INTEGER NOT NULL REFERENCES lms_units(id) ON DELETE CASCADE,
        title VARCHAR(200) NOT NULL, instructions TEXT, skill VARCHAR(16) NOT NULL DEFAULT 'grammar',
        passage TEXT, audio VARCHAR(300), image VARCHAR(300), sort INTEGER NOT NULL DEFAULT 0)`,
      `CREATE INDEX IF NOT EXISTS lms_exercises_unit ON lms_exercises (unit_id)`,
      `CREATE TABLE IF NOT EXISTS lms_tasks (
        id SERIAL PRIMARY KEY, exercise_id INTEGER NOT NULL REFERENCES lms_exercises(id) ON DELETE CASCADE,
        type VARCHAR(20) NOT NULL, title VARCHAR(300), instructions TEXT, content JSONB NOT NULL, q_count INTEGER NOT NULL DEFAULT 1,
        sort INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE INDEX IF NOT EXISTS lms_tasks_ex ON lms_tasks (exercise_id)`,
      `CREATE TABLE IF NOT EXISTS lms_answers (
        student_id BIGINT NOT NULL, task_id INTEGER NOT NULL REFERENCES lms_tasks(id) ON DELETE CASCADE, q VARCHAR(16) NOT NULL,
        correct BOOLEAN NOT NULL DEFAULT false, answer JSONB, attempts INTEGER NOT NULL DEFAULT 0, first_correct_at TIMESTAMPTZ,
        score INTEGER, feedback TEXT, reviewed_by INTEGER, reviewed_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (student_id, task_id, q))`,
      `CREATE INDEX IF NOT EXISTS lms_answers_task ON lms_answers (task_id)`,
      `CREATE TABLE IF NOT EXISTS lms_word_progress (
        student_id BIGINT NOT NULL, word_id INTEGER NOT NULL REFERENCES lms_words(id) ON DELETE CASCADE, known BOOLEAN NOT NULL DEFAULT true,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (student_id, word_id))`,
      `CREATE TABLE IF NOT EXISTS lms_video_views (
        student_id BIGINT NOT NULL, unit_id INTEGER NOT NULL REFERENCES lms_units(id) ON DELETE CASCADE, watched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (student_id, unit_id))`,
      // Lesson days: what kind of day it is and which unit it teaches.
      `ALTER TABLE group_lessons ADD COLUMN IF NOT EXISTS day_type VARCHAR(12) NOT NULL DEFAULT 'lesson'`,
      `ALTER TABLE group_lessons ADD COLUMN IF NOT EXISTS lms_unit_id INTEGER`,
      `ALTER TABLE group_lessons ADD COLUMN IF NOT EXISTS day_note VARCHAR(200)`,
      `CREATE INDEX IF NOT EXISTS group_lessons_lms_unit ON group_lessons (lms_unit_id)`,
    ];
    for (const s of sql) await this.exec(s);
  }

  /* ======================================================== content (admin) */

  private async ownUnit(centerId: number, unitId: number) {
    const u = await this.one(`SELECT * FROM lms_units WHERE id = :id AND center_id = :c`, { id: unitId, c: centerId });
    if (!u) throw new NotFoundException('Unit topilmadi');
    return u;
  }

  private async ownExercise(centerId: number, exId: number) {
    const e = await this.one(
      `SELECT e.* FROM lms_exercises e JOIN lms_units u ON u.id = e.unit_id WHERE e.id = :id AND u.center_id = :c`,
      { id: exId, c: centerId },
    );
    if (!e) throw new NotFoundException('Mashq topilmadi');
    return e;
  }

  private async ownTask(centerId: number, taskId: number) {
    const t = await this.one(
      `SELECT t.*, e.unit_id FROM lms_tasks t JOIN lms_exercises e ON e.id = t.exercise_id JOIN lms_units u ON u.id = e.unit_id
        WHERE t.id = :id AND u.center_id = :c`,
      { id: taskId, c: centerId },
    );
    if (!t) throw new NotFoundException('Topshiriq topilmadi');
    return t;
  }

  shapeUnit(u: any) {
    return {
      id: Number(u.id),
      level_id: u.level_id ? Number(u.level_id) : null,
      code: u.code || '',
      title: u.title,
      subtitle: u.subtitle || '',
      theme: u.theme || 'green',
      cover: u.cover || null,
      video_url: u.video_url || null,
      video_title: u.video_title || null,
      film_url: u.film_url || null,
      film_title: u.film_title || null,
      sort: Number(u.sort) || 0,
    };
  }

  async levels(req: any) {
    const c = this.assertStaff(req);
    const rows = await this.q(
      `SELECT l.*, (SELECT COUNT(*) FROM lms_units u WHERE u.level_id = l.id) AS units FROM lms_levels l WHERE l.center_id = :c ORDER BY l.sort, l.id`,
      { c },
    );
    const loose = await this.one(`SELECT COUNT(*) AS n FROM lms_units WHERE center_id = :c AND level_id IS NULL`, { c });
    return { levels: rows.map((l) => ({ id: Number(l.id), name: l.name, sort: Number(l.sort), units: Number(l.units) })), unassigned: Number(loose?.n) || 0 };
  }

  async saveLevel(req: any, id: number | null, body: any) {
    const c = this.assertAdmin(req);
    const name = text(body?.name, 120);
    if (!name) throw new BadRequestException('Daraja nomini yozing');
    const sort = body?.sort !== undefined ? int(body.sort, 'Tartib', 0, 9999) : null;
    if (id) {
      const l = await this.one(`UPDATE lms_levels SET name = :name, sort = COALESCE(:sort, sort) WHERE id = :id AND center_id = :c RETURNING *`, { id, c, name, sort });
      if (!l) throw new NotFoundException('Daraja topilmadi');
      return { id: Number(l.id), name: l.name, sort: Number(l.sort) };
    }
    const next = await this.one(`SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM lms_levels WHERE center_id = :c`, { c });
    const l = await this.one(`INSERT INTO lms_levels (center_id, name, sort) VALUES (:c, :name, :sort) RETURNING *`, { c, name, sort: sort ?? Number(next.s) });
    return { id: Number(l.id), name: l.name, sort: Number(l.sort) };
  }

  async deleteLevel(req: any, id: number) {
    const c = this.assertAdmin(req);
    const r = await this.q(`DELETE FROM lms_levels WHERE id = :id AND center_id = :c RETURNING id`, { id, c });
    if (!r.length) throw new NotFoundException('Daraja topilmadi');
    return { deleted: true };
  }

  /** Units of a level (or all), with how much content each has. */
  async units(req: any, levelId?: any) {
    const c = this.assertStaff(req);
    const lv = levelId === 'none' ? 'none' : Number(levelId) || null;
    const rows = await this.q(
      `SELECT u.*,
              (SELECT COUNT(*) FROM lms_words w WHERE w.unit_id = u.id) AS words,
              (SELECT COUNT(*) FROM lms_exercises e WHERE e.unit_id = u.id) AS exercises,
              (SELECT COUNT(*) FROM lms_tasks t JOIN lms_exercises e ON e.id = t.exercise_id WHERE e.unit_id = u.id) AS tasks,
              (SELECT COUNT(*) FROM group_lessons l WHERE l.lms_unit_id = u.id) AS lessons
         FROM lms_units u
        WHERE u.center_id = :c ${lv === 'none' ? 'AND u.level_id IS NULL' : lv ? 'AND u.level_id = :lv' : ''}
        ORDER BY u.sort, u.id`,
      { c, lv },
    );
    return rows.map((u) => ({
      ...this.shapeUnit(u),
      counts: { words: Number(u.words), exercises: Number(u.exercises), tasks: Number(u.tasks), lessons: Number(u.lessons) },
    }));
  }

  private cleanUnit(body: any, partial: boolean) {
    const v: any = {};
    const has = (k: string) => !partial || (body && k in body);
    if (has('title')) {
      v.title = text(body?.title, 200);
      if (!v.title) throw new BadRequestException('Unit nomini yozing');
    }
    if (has('code')) v.code = text(body?.code, 20) || null;
    if (has('subtitle')) v.subtitle = text(body?.subtitle, 300) || null;
    if (has('theme')) v.theme = (THEMES as readonly string[]).includes(body?.theme) ? body.theme : 'green';
    for (const k of ['cover', 'video_url', 'film_url']) if (has(k)) v[k] = text(body?.[k], 500) || null;
    for (const k of ['video_title', 'film_title']) if (has(k)) v[k] = text(body?.[k], 200) || null;
    if (body && 'level_id' in body) v.level_id = body.level_id ? int(body.level_id, 'level_id', 1) : null;
    if (body && 'sort' in body) v.sort = int(body.sort, 'Tartib', 0, 99999);
    return v;
  }

  async createUnit(req: any, body: any) {
    const c = this.assertAdmin(req);
    const v = this.cleanUnit(body, false);
    if (v.level_id) {
      const l = await this.one(`SELECT id FROM lms_levels WHERE id = :id AND center_id = :c`, { id: v.level_id, c });
      if (!l) throw new BadRequestException('Daraja topilmadi');
    }
    if (v.sort === undefined) {
      const n = await this.one(`SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM lms_units WHERE center_id = :c`, { c });
      v.sort = Number(n.s);
    }
    const u = await this.one(
      `INSERT INTO lms_units (center_id, level_id, code, title, subtitle, theme, cover, video_url, video_title, film_url, film_title, sort)
       VALUES (:c, :level_id, :code, :title, :subtitle, :theme, :cover, :video_url, :video_title, :film_url, :film_title, :sort) RETURNING *`,
      { c, level_id: null, cover: null, video_url: null, video_title: null, film_url: null, film_title: null, ...v },
    );
    return this.shapeUnit(u);
  }

  async updateUnit(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    await this.ownUnit(c, id);
    const v = this.cleanUnit(body, true);
    const keys = Object.keys(v);
    if (!keys.length) throw new BadRequestException('O‘zgartirish yo‘q');
    const u = await this.one(`UPDATE lms_units SET ${keys.map((k) => `${k} = :${k}`).join(', ')}, updated_at = NOW() WHERE id = :id RETURNING *`, { ...v, id });
    return this.shapeUnit(u);
  }

  async deleteUnit(req: any, id: number, force: boolean) {
    const c = this.assertAdmin(req);
    await this.ownUnit(c, id);
    const used = await this.one(
      `SELECT COUNT(DISTINCT a.student_id) AS n FROM lms_answers a JOIN lms_tasks t ON t.id = a.task_id JOIN lms_exercises e ON e.id = t.exercise_id WHERE e.unit_id = :id`,
      { id },
    );
    if (Number(used?.n) > 0 && !force) throw new BadRequestException(`${used.n} ta o‘quvchi bu unitni bajargan. O‘chirsangiz natijalari ham o‘chadi.`);
    await this.exec(`UPDATE group_lessons SET lms_unit_id = NULL WHERE lms_unit_id = :id`, { id });
    await this.exec(`DELETE FROM lms_units WHERE id = :id`, { id });
    return { deleted: true };
  }

  /** Copies a unit with its words, exercises and tasks (handy for the next level). */
  async duplicateUnit(req: any, id: number) {
    const c = this.assertAdmin(req);
    const u = await this.ownUnit(c, id);
    return this.db.transaction(async (t) => {
      const n = await this.one(
        `INSERT INTO lms_units (center_id, level_id, code, title, subtitle, theme, cover, video_url, video_title, film_url, film_title, sort)
         SELECT center_id, level_id, code, title || ' (nusxa)', subtitle, theme, cover, video_url, video_title, film_url, film_title, sort + 1
           FROM lms_units WHERE id = :id RETURNING *`,
        { id: u.id },
        t,
      );
      await this.exec(
        `INSERT INTO lms_words (unit_id, word, translation, definition, example, image, sort)
         SELECT :n, word, translation, definition, example, image, sort FROM lms_words WHERE unit_id = :id`,
        { n: n.id, id: u.id },
        t,
      );
      const exs = await this.q(`SELECT * FROM lms_exercises WHERE unit_id = :id ORDER BY sort, id`, { id: u.id }, t);
      for (const e of exs) {
        const ne = await this.one(
          `INSERT INTO lms_exercises (unit_id, title, instructions, skill, passage, audio, image, sort)
           SELECT :n, title, instructions, skill, passage, audio, image, sort FROM lms_exercises WHERE id = :e RETURNING id`,
          { n: n.id, e: e.id },
          t,
        );
        await this.exec(
          `INSERT INTO lms_tasks (exercise_id, type, title, instructions, content, q_count, sort)
           SELECT :ne, type, title, instructions, content, q_count, sort FROM lms_tasks WHERE exercise_id = :e`,
          { ne: ne.id, e: e.id },
          t,
        );
      }
      return this.shapeUnit(n);
    });
  }

  /** Everything inside a unit, answers included (staff only). */
  async unitFull(req: any, id: number) {
    const c = this.assertStaff(req);
    const u = await this.ownUnit(c, id);
    const [words, exs, tasks, lessons] = await Promise.all([
      this.q(`SELECT * FROM lms_words WHERE unit_id = :id ORDER BY sort, id`, { id }),
      this.q(`SELECT * FROM lms_exercises WHERE unit_id = :id ORDER BY sort, id`, { id }),
      this.q(`SELECT t.* FROM lms_tasks t JOIN lms_exercises e ON e.id = t.exercise_id WHERE e.unit_id = :id ORDER BY t.sort, t.id`, { id }),
      this.q(
        `SELECT l.id, l.date, g.id AS group_id, g.name AS group_name FROM group_lessons l JOIN groups g ON g.id = l.group_id
          WHERE l.lms_unit_id = :id ORDER BY l.date LIMIT 50`,
        { id },
      ),
    ]);
    return {
      ...this.shapeUnit(u),
      words: words.map((w) => this.shapeWord(w)),
      exercises: exs.map((e) => ({
        ...this.shapeExercise(e),
        tasks: tasks.filter((t) => Number(t.exercise_id) === Number(e.id)).map((t) => this.shapeTaskFull(t)),
      })),
      lessons: lessons.map((l) => ({ id: Number(l.id), date: localDateStr(new Date(l.date)), group_id: Number(l.group_id), group_name: l.group_name })),
    };
  }

  private shapeWord(w: any) {
    return {
      id: Number(w.id),
      word: w.word,
      translation: w.translation || '',
      definition: w.definition || '',
      example: w.example || '',
      image: w.image || null,
      sort: Number(w.sort) || 0,
    };
  }

  private shapeExercise(e: any) {
    return {
      id: Number(e.id),
      unit_id: Number(e.unit_id),
      title: e.title,
      instructions: e.instructions || '',
      skill: e.skill,
      passage: e.passage || '',
      audio: e.audio || null,
      image: e.image || null,
      sort: Number(e.sort) || 0,
    };
  }

  private shapeTaskFull(t: any) {
    return {
      id: Number(t.id),
      exercise_id: Number(t.exercise_id),
      type: t.type as TaskType,
      type_label: TYPE_LABEL[t.type as TaskType] || t.type,
      title: t.title || '',
      instructions: t.instructions || '',
      content: t.content,
      q_count: Number(t.q_count) || 1,
      sort: Number(t.sort) || 0,
    };
  }

  /* ---- words */
  private cleanWord(body: any) {
    const word = text(body?.word, 160);
    if (!word) throw new BadRequestException('So‘zni yozing');
    return {
      word,
      translation: text(body?.translation, 300) || null,
      definition: text(body?.definition, 2000) || null,
      example: text(body?.example, 2000) || null,
      image: text(body?.image, 300) || null,
    };
  }

  async addWords(req: any, unitId: number, body: any) {
    const c = this.assertAdmin(req);
    await this.ownUnit(c, unitId);
    // Either one word, or many lines "word - translation" pasted at once.
    let items: any[] = [];
    if (typeof body?.bulk === 'string' && body.bulk.trim()) {
      items = body.bulk
        .split('\n')
        .map((line: string) => line.trim())
        .filter(Boolean)
        .map((line: string) => {
          const [word, ...rest] = line.split(/\s+[-–—=:]\s+|\t/);
          return { word, translation: rest.join(' - ') };
        });
      if (items.length > 300) throw new BadRequestException('Bir martada ko‘pi bilan 300 ta so‘z');
    } else items = [body];
    const clean = items.map((i) => this.cleanWord(i));
    const n = await this.one(`SELECT COALESCE(MAX(sort), 0) AS s FROM lms_words WHERE unit_id = :u`, { u: unitId });
    let sort = Number(n.s);
    const out: any[] = [];
    for (const w of clean) {
      sort += 1;
      const row = await this.one(
        `INSERT INTO lms_words (unit_id, word, translation, definition, example, image, sort) VALUES (:u, :word, :translation, :definition, :example, :image, :sort) RETURNING *`,
        { u: unitId, ...w, sort },
      );
      out.push(this.shapeWord(row));
    }
    return out;
  }

  async updateWord(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    const w = await this.one(`SELECT w.* FROM lms_words w JOIN lms_units u ON u.id = w.unit_id WHERE w.id = :id AND u.center_id = :c`, { id, c });
    if (!w) throw new NotFoundException('So‘z topilmadi');
    const v = this.cleanWord({ ...this.shapeWord(w), ...body });
    const row = await this.one(
      `UPDATE lms_words SET word = :word, translation = :translation, definition = :definition, example = :example, image = :image WHERE id = :id RETURNING *`,
      { id, ...v },
    );
    return this.shapeWord(row);
  }

  async deleteWord(req: any, id: number) {
    const c = this.assertAdmin(req);
    const r = await this.q(`DELETE FROM lms_words w USING lms_units u WHERE w.id = :id AND u.id = w.unit_id AND u.center_id = :c RETURNING w.id`, { id, c });
    if (!r.length) throw new NotFoundException('So‘z topilmadi');
    return { deleted: true };
  }

  /* ---- exercises */
  private cleanExercise(body: any, partial: boolean) {
    const v: any = {};
    const has = (k: string) => !partial || (body && k in body);
    if (has('title')) {
      v.title = text(body?.title, 200);
      if (!v.title) throw new BadRequestException('Mashq nomini yozing');
    }
    if (has('instructions')) v.instructions = text(body?.instructions, 4000) || null;
    if (has('skill')) v.skill = (SKILLS as readonly string[]).includes(body?.skill) ? body.skill : 'grammar';
    if (has('passage')) v.passage = text(body?.passage, 30000) || null;
    if (has('audio')) v.audio = text(body?.audio, 300) || null;
    if (has('image')) v.image = text(body?.image, 300) || null;
    if (body && 'sort' in body) v.sort = int(body.sort, 'Tartib', 0, 9999);
    return v;
  }

  async createExercise(req: any, unitId: number, body: any) {
    const c = this.assertAdmin(req);
    await this.ownUnit(c, unitId);
    const v = this.cleanExercise(body, false);
    if (v.sort === undefined) {
      const n = await this.one(`SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM lms_exercises WHERE unit_id = :u`, { u: unitId });
      v.sort = Number(n.s);
    }
    const e = await this.one(
      `INSERT INTO lms_exercises (unit_id, title, instructions, skill, passage, audio, image, sort)
       VALUES (:u, :title, :instructions, :skill, :passage, :audio, :image, :sort) RETURNING *`,
      { u: unitId, ...v },
    );
    return { ...this.shapeExercise(e), tasks: [] };
  }

  async updateExercise(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    await this.ownExercise(c, id);
    const v = this.cleanExercise(body, true);
    const keys = Object.keys(v);
    if (!keys.length) throw new BadRequestException('O‘zgartirish yo‘q');
    const e = await this.one(`UPDATE lms_exercises SET ${keys.map((k) => `${k} = :${k}`).join(', ')} WHERE id = :id RETURNING *`, { ...v, id });
    return this.shapeExercise(e);
  }

  async deleteExercise(req: any, id: number, force: boolean) {
    const c = this.assertAdmin(req);
    await this.ownExercise(c, id);
    const used = await this.one(`SELECT COUNT(*) AS n FROM lms_answers a JOIN lms_tasks t ON t.id = a.task_id WHERE t.exercise_id = :id`, { id });
    if (Number(used?.n) > 0 && !force) throw new BadRequestException('O‘quvchilar bu mashqni bajarishgan. O‘chirsangiz natijalari ham o‘chadi.');
    await this.exec(`DELETE FROM lms_exercises WHERE id = :id`, { id });
    return { deleted: true };
  }

  /** New order of exercises (ids) or of tasks inside an exercise. */
  async reorder(req: any, kind: 'exercises' | 'tasks' | 'units' | 'words', ids: any[]) {
    const c = this.assertAdmin(req);
    const list = (Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
    const owner = {
      units: `SELECT id FROM lms_units WHERE id IN (:ids) AND center_id = :c`,
      words: `SELECT w.id FROM lms_words w JOIN lms_units u ON u.id = w.unit_id WHERE w.id IN (:ids) AND u.center_id = :c`,
      exercises: `SELECT e.id FROM lms_exercises e JOIN lms_units u ON u.id = e.unit_id WHERE e.id IN (:ids) AND u.center_id = :c`,
      tasks: `SELECT t.id FROM lms_tasks t JOIN lms_exercises e ON e.id = t.exercise_id JOIN lms_units u ON u.id = e.unit_id WHERE t.id IN (:ids) AND u.center_id = :c`,
    }[kind];
    const own = new Set((await this.q(owner, { ids: list, c })).map((r) => Number(r.id)));
    const table = { units: 'lms_units', words: 'lms_words', exercises: 'lms_exercises', tasks: 'lms_tasks' }[kind];
    let i = 0;
    for (const id of list) if (own.has(id)) await this.exec(`UPDATE ${table} SET sort = :s WHERE id = :id`, { s: ++i, id });
    return { ok: true };
  }

  /* ---- tasks */
  async createTask(req: any, exerciseId: number, body: any) {
    const c = this.assertAdmin(req);
    await this.ownExercise(c, exerciseId);
    const type = String(body?.type) as TaskType;
    if (!TASK_TYPES.includes(type)) throw new BadRequestException('Savol turini tanlang');
    const { content, count } = cleanContent(type, body?.content || {});
    const n = await this.one(`SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM lms_tasks WHERE exercise_id = :e`, { e: exerciseId });
    const t = await this.one(
      `INSERT INTO lms_tasks (exercise_id, type, title, instructions, content, q_count, sort)
       VALUES (:e, :type, :title, :ins, CAST(:content AS JSONB), :count, :sort) RETURNING *`,
      { e: exerciseId, type, title: text(body?.title, 300) || null, ins: text(body?.instructions, 4000) || null, content: JSON.stringify(content), count, sort: Number(n.s) },
    );
    return this.shapeTaskFull(t);
  }

  async updateTask(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    const prev = await this.ownTask(c, id);
    const type = (body?.type && TASK_TYPES.includes(body.type) ? body.type : prev.type) as TaskType;
    const { content, count } = cleanContent(type, body?.content ?? prev.content);
    const t = await this.one(
      `UPDATE lms_tasks SET type = :type, title = :title, instructions = :ins, content = CAST(:content AS JSONB), q_count = :count, updated_at = NOW()
        WHERE id = :id RETURNING *`,
      {
        id,
        type,
        title: body && 'title' in body ? text(body.title, 300) || null : prev.title,
        ins: body && 'instructions' in body ? text(body.instructions, 4000) || null : prev.instructions,
        content: JSON.stringify(content),
        count,
      },
    );
    return this.shapeTaskFull(t);
  }

  async deleteTask(req: any, id: number, force: boolean) {
    const c = this.assertAdmin(req);
    await this.ownTask(c, id);
    const used = await this.one(`SELECT COUNT(*) AS n FROM lms_answers WHERE task_id = :id`, { id });
    if (Number(used?.n) > 0 && !force) throw new BadRequestException('O‘quvchilar bu topshiriqqa javob berishgan. O‘chirsangiz javoblari ham o‘chadi.');
    await this.exec(`DELETE FROM lms_tasks WHERE id = :id`, { id });
    return { deleted: true };
  }

  /** Admin preview: what a student would see, plus a dry-run check of answers. */
  async previewTask(req: any, id: number, answers?: any) {
    const c = this.assertStaff(req);
    const t = await this.ownTask(c, id);
    return {
      id: Number(t.id),
      type: t.type,
      content: publicContent(t.type, t.content, Number(t.id)),
      ...(answers ? { results: grade(t.type, t.content, answers || {}) } : {}),
    };
  }

  /* ============================================================ progress */

  /** Exercises and tasks (with question counts) of the given units. */
  async structure(unitIds: number[]): Promise<Structure> {
    const map: Structure = new Map();
    if (!unitIds.length) return map;
    const rows = await this.q(
      `SELECT e.unit_id, e.id AS ex_id, e.skill, t.id AS task_id, t.type, t.q_count
         FROM lms_exercises e LEFT JOIN lms_tasks t ON t.exercise_id = e.id
        WHERE e.unit_id IN (:u) ORDER BY e.sort, e.id, t.sort, t.id`,
      { u: unitIds },
    );
    for (const r of rows) {
      const uid = Number(r.unit_id);
      if (!map.has(uid)) map.set(uid, []);
      const exs = map.get(uid)!;
      let ex = exs.find((e) => e.id === Number(r.ex_id));
      if (!ex) {
        ex = { id: Number(r.ex_id), skill: r.skill, tasks: [] };
        exs.push(ex);
      }
      if (r.task_id) ex.tasks.push({ id: Number(r.task_id), type: r.type, q: Math.max(1, Number(r.q_count) || 1) });
    }
    return map;
  }

  async answerAgg(studentIds: number[], taskIds: number[]): Promise<AnswerAgg> {
    const agg: AnswerAgg = new Map();
    if (!studentIds.length || !taskIds.length) return agg;
    const rows = await this.q(
      `SELECT student_id, task_id, COUNT(*) FILTER (WHERE correct) AS ok, MAX(score) AS score
         FROM lms_answers WHERE student_id IN (:s) AND task_id IN (:t) GROUP BY student_id, task_id`,
      { s: studentIds, t: taskIds },
    );
    for (const r of rows) agg.set(`${r.student_id}:${r.task_id}`, { ok: Number(r.ok) || 0, score: r.score === null ? null : Number(r.score) });
    return agg;
  }

  taskPct(t: TaskS, studentId: number, agg: AnswerAgg) {
    const a = agg.get(`${studentId}:${t.id}`);
    if (!a) return 0;
    if (MANUAL.includes(t.type)) return a.score === null ? 0 : a.score;
    return (Math.min(a.ok, t.q) / t.q) * 100;
  }

  exPct(ex: ExS, studentId: number, agg: AnswerAgg) {
    if (!ex.tasks.length) return null;
    return ex.tasks.reduce((s, t) => s + this.taskPct(t, studentId, agg), 0) / ex.tasks.length;
  }

  /** Mean of exercise percents; null when the unit has no homework. */
  unitPct(exs: ExS[] | undefined, studentId: number, agg: AnswerAgg): number | null {
    const vals = (exs || []).map((e) => this.exPct(e, studentId, agg)).filter((v): v is number => v !== null);
    if (!vals.length) return null;
    return r1(vals.reduce((s, v) => s + v, 0) / vals.length);
  }

  allTaskIds(st: Structure) {
    return [...st.values()].flatMap((exs) => exs.flatMap((e) => e.tasks.map((t) => t.id)));
  }

  /* ============================================================= student */

  /** Units a student can see: linked to their group's lesson days that already began. */
  private async visibleUnits(studentId: number) {
    const today = localDateStr();
    const rows = await this.q(
      `SELECT l.id AS lesson_id, l.group_id, ${LOCAL_DAY('l.date')} AS day, l.day_type, u.*
         FROM group_lessons l
         JOIN group_students gs ON gs.group_id = l.group_id AND gs.student_id = :s AND gs.left_date IS NULL
         JOIN lms_units u ON u.id = l.lms_unit_id
        WHERE ${LOCAL_DAY('l.date')} <= CAST(:today AS DATE) AND l.day_type <> 'holiday'
        ORDER BY l.date, l.id`,
      { s: studentId, today },
    );
    const seen = new Set<number>();
    const out: any[] = [];
    for (const r of rows) {
      if (seen.has(Number(r.id))) continue;
      seen.add(Number(r.id));
      out.push(r);
    }
    return out;
  }

  async requireUnitsMode(centerId: number) {
    const f = await this.features.get(centerId);
    if (f.homework_mode !== 'units') throw new ForbiddenException('Bu markazda unitli uy ishi yoqilmagan');
    return f;
  }

  /** The Lessons page: stats, skills and unit cards with their state. */
  async overview(req: any, studentIdRaw?: any) {
    const { studentId, centerId } = await this.resolveStudent(req, studentIdRaw);
    const f = await this.features.get(centerId);
    if (f.homework_mode !== 'units') return { mode: f.homework_mode, coins_enabled: f.coins, units: [] };
    const units = await this.visibleUnits(studentId);
    const st = await this.structure(units.map((u) => Number(u.id)));
    const agg = await this.answerAgg([studentId], this.allTaskIds(st));

    const ids = units.map((u) => Number(u.id));
    const [words, known, views] = await Promise.all([
      ids.length ? this.q(`SELECT unit_id, COUNT(*) AS n FROM lms_words WHERE unit_id IN (:u) GROUP BY unit_id`, { u: ids }) : [],
      ids.length
        ? this.q(
            `SELECT w.unit_id, COUNT(*) AS n FROM lms_word_progress p JOIN lms_words w ON w.id = p.word_id WHERE p.student_id = :s AND p.known AND w.unit_id IN (:u) GROUP BY w.unit_id`,
            { s: studentId, u: ids },
          )
        : [],
      ids.length ? this.q(`SELECT unit_id FROM lms_video_views WHERE student_id = :s AND unit_id IN (:u)`, { s: studentId, u: ids }) : [],
    ]);
    const wordCount = new Map(words.map((w: any) => [Number(w.unit_id), Number(w.n)]));
    const knownCount = new Map(known.map((w: any) => [Number(w.unit_id), Number(w.n)]));
    const watched = new Set(views.map((v: any) => Number(v.unit_id)));

    let prevDone = true;
    const month = localDateStr().slice(0, 7);
    const monthPcts: number[] = [];
    const skillSum: Record<string, { s: number; n: number }> = {};
    const cards = units.map((u, i) => {
      const exs = st.get(Number(u.id));
      const pct = this.unitPct(exs, studentId, agg);
      const locked = i > 0 && !prevDone;
      const done = pct === null || pct >= f.unlock_percent;
      prevDone = !locked && done;
      const day = localDateStr(new Date(u.day));
      if (!locked && pct !== null && day.slice(0, 7) === month) monthPcts.push(pct);
      if (!locked)
        for (const e of exs || []) {
          const p = this.exPct(e, studentId, agg);
          if (p === null) continue;
          skillSum[e.skill] = skillSum[e.skill] || { s: 0, n: 0 };
          skillSum[e.skill].s += p;
          skillSum[e.skill].n += 1;
        }
      return {
        ...this.shapeUnit(u),
        date: day,
        day_type: u.day_type,
        pct,
        state: locked ? 'locked' : pct === null ? 'open' : done ? 'done' : 'open',
        lock_reason: locked ? `Avvalgi unit uy ishini kamida ${f.unlock_percent}% bajaring` : null,
        exercises: (exs || []).length,
        words: wordCount.get(Number(u.id)) || 0,
        words_known: knownCount.get(Number(u.id)) || 0,
        video_watched: watched.has(Number(u.id)),
      };
    });

    const coins = await this.coins.me(req, studentId).catch(() => null);
    const levelRow = units.length
      ? await this.one(`SELECT name FROM lms_levels WHERE id = :id`, { id: units[units.length - 1].level_id || 0 })
      : null;
    return {
      mode: f.homework_mode,
      coins_enabled: f.coins,
      unlock_percent: f.unlock_percent,
      stats: {
        coins: coins?.balance ?? 0,
        ranks: coins?.ranks ?? null,
        month_avg: monthPcts.length ? r1(monthPcts.reduce((s, v) => s + v, 0) / monthPcts.length) : null,
        level: levelRow?.name || null,
        skills: SKILLS.map((k) => ({ skill: k, pct: skillSum[k] ? Math.round(skillSum[k].s / skillSum[k].n) : null })),
      },
      units: cards,
    };
  }

  /** The unit must be visible and open for this student. */
  private async gate(req: any, unitId: number, studentIdRaw?: any) {
    const { studentId, centerId } = await this.resolveStudent(req, studentIdRaw);
    const f = await this.requireUnitsMode(centerId);
    const ov = await this.overview(req, studentId);
    const card = (ov.units as any[]).find((u) => u.id === unitId);
    if (!card) throw new NotFoundException('Bu unit hali ochilmagan');
    return { studentId, centerId, card, f };
  }

  async unitForStudent(req: any, unitId: number, studentIdRaw?: any) {
    const { studentId, card } = await this.gate(req, unitId, studentIdRaw);
    if (card.state === 'locked') return { ...card, locked: true };
    const st = await this.structure([unitId]);
    const exs = st.get(unitId) || [];
    const agg = await this.answerAgg([studentId], this.allTaskIds(st));
    const [words, known, exRows] = await Promise.all([
      this.q(`SELECT * FROM lms_words WHERE unit_id = :u ORDER BY sort, id`, { u: unitId }),
      this.q(`SELECT word_id FROM lms_word_progress p JOIN lms_words w ON w.id = p.word_id WHERE p.student_id = :s AND p.known AND w.unit_id = :u`, { s: studentId, u: unitId }),
      this.q(`SELECT * FROM lms_exercises WHERE unit_id = :u ORDER BY sort, id`, { u: unitId }),
    ]);
    const knownSet = new Set(known.map((k) => Number(k.word_id)));
    return {
      ...card,
      locked: false,
      words: words.map((w) => ({ ...this.shapeWord(w), known: knownSet.has(Number(w.id)) })),
      exercises: exRows.map((e) => {
        const ex = exs.find((x) => x.id === Number(e.id));
        const pct = ex ? this.exPct(ex, studentId, agg) : null;
        return { id: Number(e.id), title: e.title, skill: e.skill, tasks: ex?.tasks.length || 0, pct: pct === null ? null : r1(pct) };
      }),
    };
  }

  async exerciseForStudent(req: any, exerciseId: number, studentIdRaw?: any) {
    const e = await this.one(`SELECT * FROM lms_exercises WHERE id = :id`, { id: exerciseId });
    if (!e) throw new NotFoundException('Mashq topilmadi');
    const { studentId, card } = await this.gate(req, Number(e.unit_id), studentIdRaw);
    if (card.state === 'locked') throw new ForbiddenException(card.lock_reason);
    const tasks = await this.q(`SELECT * FROM lms_tasks WHERE exercise_id = :e ORDER BY sort, id`, { e: exerciseId });
    const ans = tasks.length
      ? await this.q(`SELECT * FROM lms_answers WHERE student_id = :s AND task_id IN (:t)`, { s: studentId, t: tasks.map((t) => Number(t.id)) })
      : [];
    const st = await this.structure([Number(e.unit_id)]);
    const ex = (st.get(Number(e.unit_id)) || []).find((x) => x.id === exerciseId);
    const agg = await this.answerAgg([studentId], ex ? ex.tasks.map((t) => t.id) : []);
    return {
      ...this.shapeExercise(e),
      unit: { id: card.id, code: card.code, title: card.title, theme: card.theme },
      pct: ex ? r1(this.exPct(ex, studentId, agg) ?? 0) : 0,
      tasks: tasks.map((t) => {
        const mine = ans.filter((a) => Number(a.task_id) === Number(t.id));
        const state: Record<string, any> = {};
        for (const a of mine) state[a.q] = { correct: !!a.correct, answer: a.answer, attempts: Number(a.attempts), score: a.score === null ? null : Number(a.score), feedback: a.feedback || null };
        const ts = ex?.tasks.find((x) => x.id === Number(t.id));
        return {
          id: Number(t.id),
          type: t.type,
          type_label: TYPE_LABEL[t.type as TaskType],
          title: t.title || '',
          instructions: t.instructions || '',
          content: publicContent(t.type, t.content, Number(t.id)),
          keys: questionKeys(t.type, t.content),
          manual: MANUAL.includes(t.type),
          state,
          pct: ts ? r1(this.taskPct(ts, studentId, agg)) : 0,
        };
      }),
    };
  }

  /** Checks answers, keeps each question's best result, pays coins for first-time correct ones. */
  async answer(req: any, taskId: number, body: any) {
    if (this.who(req).kind !== 'student') throw new ForbiddenException('Javobni o‘quvchi yuboradi');
    const t = await this.one(`SELECT t.*, e.unit_id FROM lms_tasks t JOIN lms_exercises e ON e.id = t.exercise_id WHERE t.id = :id`, { id: taskId });
    if (!t) throw new NotFoundException('Topshiriq topilmadi');
    if (MANUAL.includes(t.type)) throw new BadRequestException('Bu topshiriq ustoz tomonidan tekshiriladi');
    const { studentId, centerId, card, f } = await this.gate(req, Number(t.unit_id));
    if (card.state === 'locked') throw new ForbiddenException(card.lock_reason);
    const answers = body?.answers && typeof body.answers === 'object' ? body.answers : {};
    const results = grade(t.type, t.content, answers);
    const keys = Object.keys(results);
    if (!keys.length) throw new BadRequestException('Javob yuboring');

    const st = await this.structure([Number(t.unit_id)]);
    const exs = st.get(Number(t.unit_id)) || [];
    const ex = exs.find((x) => x.id === Number(t.exercise_id));
    const perQuestion = ex && exs.length && ex.tasks.length ? f.unit_coins / exs.length / ex.tasks.length / Math.max(1, Number(t.q_count) || 1) : 0;

    let earned = 0;
    const ever: Record<string, boolean> = {};
    await this.db.transaction(async (tx: Transaction) => {
      for (const k of keys) {
        const prev = await this.one(`SELECT correct FROM lms_answers WHERE student_id = :s AND task_id = :t AND q = :q FOR UPDATE`, { s: studentId, t: taskId, q: k }, tx);
        const now = results[k];
        const wasCorrect = !!prev?.correct;
        await this.exec(
          `INSERT INTO lms_answers (student_id, task_id, q, correct, answer, attempts, first_correct_at, updated_at)
           VALUES (:s, :t, :q, :c, CAST(:a AS JSONB), 1, CASE WHEN :c THEN NOW() END, NOW())
           ON CONFLICT (student_id, task_id, q) DO UPDATE SET
             correct = lms_answers.correct OR EXCLUDED.correct,
             answer = EXCLUDED.answer,
             attempts = lms_answers.attempts + 1,
             first_correct_at = COALESCE(lms_answers.first_correct_at, EXCLUDED.first_correct_at),
             updated_at = NOW()`,
          { s: studentId, t: taskId, q: k, c: now, a: JSON.stringify(answers[k] ?? null) },
          tx,
        );
        ever[k] = wasCorrect || now;
        if (now && !wasCorrect && perQuestion > 0) {
          const paid = await this.coins.award(
            { centerId, studentId, delta: perQuestion, reason: `Unit ${card.code || card.title}`, refType: 'lms_q', refId: `${taskId}:${k}` },
            tx,
          );
          if (paid) earned += perQuestion;
        }
      }
    });

    const agg = await this.answerAgg([studentId], this.allTaskIds(st));
    const ts = ex?.tasks.find((x) => x.id === taskId);
    return {
      results,
      correct: ever,
      task_pct: ts ? r1(this.taskPct(ts, studentId, agg)) : 0,
      exercise_pct: ex ? r1(this.exPct(ex, studentId, agg) ?? 0) : 0,
      unit_pct: this.unitPct(exs, studentId, agg),
      coins_earned: Math.round(earned * 100) / 100,
      coins_enabled: f.coins,
    };
  }

  /** Writing text or a speaking recording, for the teacher to grade. */
  async submitManual(req: any, taskId: number, body: any, file?: Express.Multer.File) {
    if (this.who(req).kind !== 'student') throw new ForbiddenException('Javobni o‘quvchi yuboradi');
    const t = await this.one(`SELECT t.*, e.unit_id FROM lms_tasks t JOIN lms_exercises e ON e.id = t.exercise_id WHERE t.id = :id`, { id: taskId });
    if (!t || !MANUAL.includes(t.type)) throw new NotFoundException('Topshiriq topilmadi');
    const { studentId, card } = await this.gate(req, Number(t.unit_id));
    if (card.state === 'locked') throw new ForbiddenException(card.lock_reason);
    const q = t.type === 'writing' ? 'text' : 'audio';
    const prev = await this.one(`SELECT score FROM lms_answers WHERE student_id = :s AND task_id = :t AND q = :q`, { s: studentId, t: taskId, q });
    if (prev && prev.score !== null) throw new BadRequestException('Bu javob allaqachon baholangan');
    let answer: any;
    if (q === 'text') {
      const essay = text(body?.text, 30000);
      if (!essay) throw new BadRequestException('Javobni yozing');
      answer = { text: essay, words: essay.split(/\s+/).filter(Boolean).length };
    } else {
      if (!file) throw new BadRequestException('Ovozli javobni yozib yuboring');
      answer = { audio: `uploads/lms/${file.filename}`, seconds: Number(body?.seconds) || null };
    }
    await this.exec(
      `INSERT INTO lms_answers (student_id, task_id, q, correct, answer, attempts, updated_at)
       VALUES (:s, :t, :q, false, CAST(:a AS JSONB), 1, NOW())
       ON CONFLICT (student_id, task_id, q) DO UPDATE SET answer = EXCLUDED.answer, attempts = lms_answers.attempts + 1, updated_at = NOW()`,
      { s: studentId, t: taskId, q, a: JSON.stringify(answer) },
    );
    return { ok: true, answer };
  }

  async markWord(req: any, wordId: number, body: any) {
    if (this.who(req).kind !== 'student') throw new ForbiddenException('Faqat o‘quvchi uchun');
    const w = await this.one(`SELECT * FROM lms_words WHERE id = :id`, { id: wordId });
    if (!w) throw new NotFoundException('So‘z topilmadi');
    const { studentId } = await this.gate(req, Number(w.unit_id));
    const known = body?.known !== false;
    await this.exec(
      `INSERT INTO lms_word_progress (student_id, word_id, known, updated_at) VALUES (:s, :w, :k, NOW())
       ON CONFLICT (student_id, word_id) DO UPDATE SET known = EXCLUDED.known, updated_at = NOW()`,
      { s: studentId, w: wordId, k: known },
    );
    return { ok: true, known };
  }

  async watched(req: any, unitId: number) {
    if (this.who(req).kind !== 'student') return { ok: true };
    const { studentId } = await this.gate(req, unitId);
    await this.exec(`INSERT INTO lms_video_views (student_id, unit_id) VALUES (:s, :u) ON CONFLICT DO NOTHING`, { s: studentId, u: unitId });
    return { ok: true };
  }

  /* ============================================== teacher: writing/speaking */

  async pendingReviews(req: any, groupIdRaw?: any) {
    const c = this.assertStaff(req);
    const { kind, id } = this.who(req);
    const gid = Number(groupIdRaw) || 0;
    if (gid) await this.assertGroup(req, gid);
    const rows = await this.q(
      `SELECT DISTINCT ON (a.student_id, a.task_id)
              a.student_id, a.task_id, a.q, a.answer, a.updated_at, a.score, a.feedback,
              s.first_name, s.last_name, s.photo, t.type, t.title AS task_title, t.content, e.title AS exercise_title,
              u.id AS unit_id, u.code AS unit_code, u.title AS unit_title, g.id AS group_id, g.name AS group_name
         FROM lms_answers a
         JOIN lms_tasks t ON t.id = a.task_id AND t.type IN ('writing', 'speaking')
         JOIN lms_exercises e ON e.id = t.exercise_id
         JOIN lms_units u ON u.id = e.unit_id AND u.center_id = :c
         JOIN students s ON s.id = a.student_id
         JOIN group_students gs ON gs.student_id = a.student_id AND gs.left_date IS NULL
         JOIN groups g ON g.id = gs.group_id
        WHERE a.score IS NULL
          ${gid ? 'AND g.id = :gid' : ''}
          ${kind === 'teacher' ? 'AND (g.teacher_id = :t OR g.support_teacher_id = :t)' : ''}
        ORDER BY a.student_id, a.task_id, a.updated_at
        LIMIT 300`,
      { c, gid, t: id },
    );
    return rows.map((r) => ({
      student: { id: Number(r.student_id), first_name: r.first_name, last_name: r.last_name, photo: r.photo || null },
      group: { id: Number(r.group_id), name: r.group_name },
      unit: { id: Number(r.unit_id), code: r.unit_code, title: r.unit_title },
      exercise_title: r.exercise_title,
      task: { id: Number(r.task_id), type: r.type, title: r.task_title || '', prompt: r.content?.prompt || '', min_words: r.content?.min_words || 0 },
      answer: r.answer,
      submitted_at: r.updated_at,
    }));
  }

  async review(req: any, body: any) {
    const c = this.assertStaff(req);
    const taskId = int(body?.task_id, 'task_id', 1);
    const { studentId } = await this.resolveStudent(req, body?.student_id);
    const score = int(body?.score, 'Ball', 0, 100);
    const t = await this.ownTask(c, taskId);
    if (!MANUAL.includes(t.type)) throw new BadRequestException('Bu topshiriq avtomatik tekshiriladi');
    const q = t.type === 'writing' ? 'text' : 'audio';
    const row = await this.one(
      `UPDATE lms_answers SET score = :score, feedback = :fb, reviewed_by = :r, reviewed_at = NOW(), correct = (:score >= 50), updated_at = NOW()
        WHERE student_id = :s AND task_id = :t AND q = :q RETURNING *`,
      { score, fb: text(body?.feedback, 4000) || null, r: this.who(req).id || null, s: studentId, t: taskId, q },
    );
    if (!row) throw new NotFoundException('Javob topilmadi');
    const f = await this.features.get(c);
    const st = await this.structure([Number(t.unit_id)]);
    const exs = st.get(Number(t.unit_id)) || [];
    const ex = exs.find((x) => x.id === Number(t.exercise_id));
    if (ex && exs.length && score > 0) {
      await this.coins.award({
        centerId: c,
        studentId,
        delta: (f.unit_coins / exs.length / ex.tasks.length) * (score / 100),
        reason: `${t.type === 'writing' ? 'Writing' : 'Speaking'} baholandi`,
        refType: 'lms_review',
        refId: String(taskId),
      });
    }
    return { ok: true, score };
  }
}
