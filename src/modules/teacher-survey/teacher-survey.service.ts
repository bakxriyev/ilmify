import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectConnection } from '@nestjs/sequelize';
import { randomUUID } from 'crypto';
import { Sequelize } from 'sequelize-typescript';
import { SqlService, int } from '../../common/sql-service';
import { currentTenant, scopedBranchId } from '../../common/tenant-context';
import { CoinsService } from '../coins/coins.service';
import { FeaturesService } from '../features/features.service';
import { BotManagerService } from '../telegram-bot/bot-manager.service';
import { MAX_DAYS, Month, Plan, localText, monthAt, monthOf, ord, parseLocal, planOf, windowOf } from './survey-dates';

/*
 * Anonymity is kept by the tables themselves: "people" knows who took part (so nobody votes twice and
 * coins are paid once), "votes" knows what was said. Nothing joins them: no student on a vote, no time
 * on either, and a vote's id is random, so the order says nothing.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS teacher_survey_settings (
  center_id BIGINT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  coins INTEGER NOT NULL DEFAULT 50,
  start_day SMALLINT NOT NULL DEFAULT 25,
  start_time VARCHAR(5) NOT NULL DEFAULT '09:00',
  end_day SMALLINT NOT NULL DEFAULT 31,
  end_time VARCHAR(5) NOT NULL DEFAULT '23:59',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS teacher_survey_rounds (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  opened_at TIMESTAMPTZ,
  reminded_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  UNIQUE (center_id, year, month)
);
CREATE TABLE IF NOT EXISTS teacher_survey_people (
  round_id BIGINT NOT NULL REFERENCES teacher_survey_rounds(id) ON DELETE CASCADE,
  student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  via VARCHAR(4) NOT NULL,
  PRIMARY KEY (round_id, student_id)
);
CREATE TABLE IF NOT EXISTS teacher_survey_votes (
  id UUID PRIMARY KEY,
  round_id BIGINT NOT NULL REFERENCES teacher_survey_rounds(id) ON DELETE CASCADE,
  teacher_id BIGINT NOT NULL,
  role VARCHAR(7) NOT NULL,
  stars SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment VARCHAR(300),
  hidden BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS teacher_survey_votes_round ON teacher_survey_votes (round_id, teacher_id);
`;

/** With fewer votes a teacher could tell who gave them, so neither stars nor words are shown to anyone. */
export const MIN_VOTES = 5;
export const COMMENT_MAX = 300;
export const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const DAY = 24 * 3600_000;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const dayText = (d: Date) => `${d.getDate()}-${MONTHS[d.getMonth()]}, ${localText(d).slice(11)}`;

export type TeacherRole = 'main' | 'support';
export type Via = 'web' | 'app' | 'bot';
export interface SurveyTeacher { teacher_id: number; role: TeacherRole; name: string; first_name: string; last_name: string; photo: string | null; groups: string }
export interface VoteIn { teacher_id: number; role: TeacherRole; stars: number; comment?: string | null }
interface Settings extends Plan { center_id: number; enabled: boolean; coins: number }
interface Round extends Month { id: number; center_id: number; starts_at: Date; ends_at: Date; opened_at: Date | null; reminded_at: Date | null; closed_at: Date | null }
interface Result {
  teacher_id: number; role: TeacherRole; first_name: string; last_name: string; photo: string | null; branch_id: number | null;
  votes: number; enough: boolean; avg: number | null; place: number | null; dist: number[] | null;
}

const round = (r: any): Round | undefined =>
  r && {
    ...r, id: Number(r.id), center_id: Number(r.center_id), year: Number(r.year), month: Number(r.month),
    starts_at: new Date(r.starts_at), ends_at: new Date(r.ends_at),
  };
const isOpen = (r: Round) => !r.closed_at && r.starts_at.getTime() <= Date.now() && r.ends_at.getTime() > Date.now();

/** One line, without the "|" that separates comments on the teacher's screen. */
export const cleanComment = (v: unknown): string | null =>
  String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]+/g, ' ').replace(/\|/g, '/').replace(/\s+/g, ' ').trim().slice(0, COMMENT_MAX) || null;

@Injectable()
export class TeacherSurveyService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('TeacherSurvey');
  private ticking = false;

  constructor(
    @InjectConnection() db: Sequelize,
    private readonly coins: CoinsService,
    private readonly features: FeaturesService,
    private readonly bots: BotManagerService,
  ) {
    super(db);
  }

  async onModuleInit() {
    try {
      await this.db.transaction(async (transaction) => {
        await this.db.query(`SELECT pg_advisory_xact_lock(hashtext('ilmify.teacher-survey.schema'))`, { transaction });
        await this.db.query(SCHEMA, { transaction });
      });
    } catch (e: any) {
      this.log.error(`schema: ${e?.message || e}`);
    }
  }

  /* ---------------------------------------------------------------- rounds */

  private async settings(center: number): Promise<Settings> {
    const r = await this.one(`SELECT * FROM teacher_survey_settings WHERE center_id = :c`, { c: center });
    return r
      ? { ...r, center_id: center, coins: Number(r.coins), start_day: Number(r.start_day), end_day: Number(r.end_day) }
      : { center_id: center, enabled: false, coins: 50, start_day: 25, start_time: '09:00', end_day: 31, end_time: '23:59' };
  }

  /** The questionnaire now running or the next one; made from the monthly days when there is none. */
  private async current(s: Settings): Promise<Round> {
    const c = s.center_id;
    // Its time passed while the section was off, so nobody was asked.
    await this.exec(`DELETE FROM teacher_survey_rounds WHERE center_id = :c AND opened_at IS NULL AND closed_at IS NULL AND ends_at <= NOW()`, { c });
    const find = async () => round(await this.one(`SELECT * FROM teacher_survey_rounds WHERE center_id = :c AND closed_at IS NULL ORDER BY year, month LIMIT 1`, { c }));
    const have = await find();
    if (have) return have;
    const last = await this.lastClosed(c);
    const now = new Date();
    let n = ord({ year: now.getFullYear(), month: now.getMonth() + 1 }) - 1;
    if (last) n = Math.max(n, ord(last) + 1);
    let w = windowOf(s, monthAt(n));
    while (w.end <= now) w = windowOf(s, monthAt(++n));
    const m = monthAt(n);
    await this.exec(
      `INSERT INTO teacher_survey_rounds (center_id, year, month, starts_at, ends_at) VALUES (:c, :y, :m, :a, :b) ON CONFLICT (center_id, year, month) DO NOTHING`,
      { c, y: m.year, m: m.month, a: w.start, b: w.end },
    );
    return (await find())!;
  }

  private async lastClosed(center: number) {
    return round(await this.one(`SELECT * FROM teacher_survey_rounds WHERE center_id = :c AND closed_at IS NOT NULL ORDER BY year DESC, month DESC LIMIT 1`, { c: center }));
  }

  /** Every minute: opens, reminds about and closes the questionnaires of the centers that switched them on. */
  @Cron('*/1 * * * *')
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const { c } of await this.q(`SELECT center_id::int AS c FROM teacher_survey_settings WHERE enabled`)) {
        await this.advance(c).catch((e) => this.log.warn(`center ${c}: ${e?.message || e}`));
      }
    } catch (e: any) {
      this.log.warn(`tick: ${e?.message || e}`);
    } finally {
      this.ticking = false;
    }
  }

  async advance(center: number) {
    const s = await this.settings(center);
    if (!s.enabled) return;
    const r = await this.current(s);
    if (r.ends_at.getTime() <= Date.now()) return void (await this.close(r, s));
    if (!isOpen(r)) return;
    if (!r.opened_at) {
      if (await this.mark(r.id, 'opened_at')) void this.invite(r, s, false).catch((e) => this.log.warn(`invite ${r.id}: ${e?.message || e}`));
      return;
    }
    const long = r.ends_at.getTime() - r.starts_at.getTime() > 1.5 * DAY;
    if (!r.reminded_at && long && r.ends_at.getTime() - Date.now() <= DAY && (await this.mark(r.id, 'reminded_at'))) {
      void this.invite(r, s, true).catch((e) => this.log.warn(`remind ${r.id}: ${e?.message || e}`));
    }
  }

  /** True for the one caller that set it. */
  private async mark(id: number, column: 'opened_at' | 'reminded_at') {
    return !!(await this.one(`UPDATE teacher_survey_rounds SET ${column} = NOW() WHERE id = :id AND ${column} IS NULL AND closed_at IS NULL RETURNING id`, { id }));
  }

  private async close(r: Round, s: Settings) {
    const done = await this.one(
      `UPDATE teacher_survey_rounds SET closed_at = NOW(), ends_at = LEAST(ends_at, NOW()) WHERE id = :id AND closed_at IS NULL AND opened_at IS NOT NULL RETURNING id`,
      { id: r.id },
    );
    if (!done) return;
    await this.current(s);
    const rows = await this.results(r.id, r.center_id);
    const totals = { main: rows.filter((x) => x.role === 'main' && x.enough).length, support: rows.filter((x) => x.role === 'support' && x.enough).length };
    const month = cap(MONTHS[r.month - 1]);
    await this.notify(
      'teacher',
      r.center_id,
      rows.map((x) => ({
        id: x.teacher_id,
        title: x.place === 1 ? (x.role === 'main' ? 'Siz oy ustozi bo‘ldingiz!' : 'Siz oyning eng yaxshi support ustozi bo‘ldingiz!') : `${month} oyi bahoyingiz tayyor`,
        text: x.enough ? `${x.avg!.toFixed(1)} yulduz, ${x.role === 'main' ? 'asosiy' : 'support'} ustozlar orasida ${x.place}-o‘rin${totals[x.role] > 1 ? ` (${totals[x.role]} tadan)` : ''}.` : `Baholar soni kam (${MIN_VOTES} tadan oz), shuning uchun natija ko‘rsatilmaydi.`,
      })),
      '/rating',
    );
  }

  /** The invitation, or a day before the end a reminder, to the students who have not taken part. */
  private async invite(r: Round, s: Settings, again: boolean) {
    const f = await this.features.get(r.center_id);
    const gift = s.coins > 0 && f.coins ? ` Qatnashganingiz uchun ${s.coins} coin.` : '';
    const title = again ? 'Ustozlarni baholash tugayapti' : 'Ustozlaringizni baholang';
    const text = `${cap(MONTHS[r.month - 1])} oyi so‘rovnomasi ${dayText(r.ends_at)} gacha ochiq. Ismingiz hech kimga ko‘rinmaydi.${gift}`;
    const ids = (await this.q(
      `SELECT DISTINCT gs.student_id::int AS id ${this.eligible()} AND NOT EXISTS (SELECT 1 FROM teacher_survey_people p WHERE p.round_id = :r AND p.student_id = gs.student_id)`,
      { c: r.center_id, r: r.id },
    )).map((x) => x.id as number);
    await this.notify('student', r.center_id, ids.map((id) => ({ id, title, text })), '/rate');
    if (!ids.length || !(await this.one(`SELECT 1 AS ok FROM telegram_bots WHERE center_id = :c AND is_active = true`, { c: r.center_id }))) return;
    const chats = await this.q(
      `SELECT DISTINCT chat_id::text AS chat FROM telegram_chats
        WHERE center_id = :c AND is_active = true AND COALESCE(chat_type, 'private') = 'private' AND student_id IN (:ids)`,
      { c: r.center_id, ids },
    );
    for (const { chat } of chats) {
      await this.bots.send(r.center_id, Number(chat), `⭐️ <b>${title}</b>\n\n${text}`, { inline_keyboard: [[{ text: '⭐️ Baholash', callback_data: 'sv:go' }]] });
      // Telegram takes about 30 messages a second from one bot.
      await new Promise((ok) => setTimeout(ok, 50));
    }
  }

  /** Notices in the app and site; the phone push goes out with them. */
  private async notify(role: 'student' | 'teacher', center: number, list: { id: number; title: string; text: string }[], link: string) {
    const model: any = Object.values(this.db.models).find((m: any) => String(m.getTableName?.()) === 'notifications');
    if (!model || !list.length) return;
    try {
      await model.bulkCreate(
        list.map((n) => ({
          user_id: n.id, role, [role === 'student' ? 'student_id' : 'teacher_id']: n.id, center_id: center,
          title: n.title, description: n.text, link, is_read: false, sender_type: 'system',
        })),
      );
    } catch (e: any) {
      this.log.warn(`notify ${role}: ${e?.message || e}`);
    }
  }

  /* --------------------------------------------------------------- student */

  /** Students in an open group that has a teacher (trial students are not asked). */
  private eligible() {
    return `FROM group_students gs JOIN groups g ON g.id = gs.group_id
             WHERE g.center_id = :c AND g.closed_at IS NULL AND gs.left_date IS NULL AND COALESCE(gs.is_trial, FALSE) = FALSE
               AND (g.teacher_id IS NOT NULL OR g.support_teacher_id IS NOT NULL)`;
  }

  async teachersOf(center: number, student: number): Promise<SurveyTeacher[]> {
    const rows = await this.q(
      `SELECT t.id::int AS teacher_id, x.role, t.first_name, t.last_name, t.photo, string_agg(DISTINCT g.name, ', ') AS groups
         FROM group_students gs JOIN groups g ON g.id = gs.group_id
         CROSS JOIN LATERAL (VALUES ('main', g.teacher_id), ('support', g.support_teacher_id)) AS x(role, teacher_id)
         JOIN teachers t ON t.id = x.teacher_id
        WHERE gs.student_id = :s AND g.center_id = :c AND g.closed_at IS NULL AND gs.left_date IS NULL AND COALESCE(gs.is_trial, FALSE) = FALSE
        GROUP BY t.id, x.role ORDER BY x.role, t.first_name, t.id`,
      { s: student, c: center },
    );
    return rows.map((t) => ({ ...t, name: [t.first_name, t.last_name].filter(Boolean).join(' ') }));
  }

  private student(req: any) {
    const { kind, id, centerId } = this.who(req);
    if (kind !== 'student' || !centerId) throw new ForbiddenException('Faqat o‘quvchilar uchun');
    return { id, centerId };
  }

  me(req: any) {
    const { id, centerId } = this.student(req);
    return this.forStudent(centerId, id);
  }

  /** What a student needs to take part. Results are for teachers and admins only. */
  async forStudent(center: number, student: number) {
    const s = await this.settings(center);
    if (!s.enabled) return { enabled: false, open: false, done: false, round: null, coins: 0, teachers: [] as SurveyTeacher[] };
    const [r, f] = await Promise.all([this.current(s), this.features.get(center)]);
    const open = isOpen(r);
    const done = open && !!(await this.one(`SELECT 1 AS ok FROM teacher_survey_people WHERE round_id = :r AND student_id = :s`, { r: r.id, s: student }));
    return {
      enabled: true,
      open,
      done,
      round: { id: r.id, year: r.year, month: r.month, starts_at: r.starts_at, ends_at: r.ends_at },
      coins: f.coins ? s.coins : 0,
      teachers: open && !done ? await this.teachersOf(center, student) : [],
    };
  }

  submitMine(req: any, body: any) {
    const { id, centerId } = this.student(req);
    return this.submit(centerId, id, body?.round_id, body?.votes, body?.via === 'app' ? 'app' : 'web');
  }

  /** One time per student and month, wherever it comes from: the site, the app or the bot. */
  async submit(center: number, student: number, roundId: unknown, given: unknown, via: Via): Promise<{ ok: true; coins: number }> {
    const rid = int(roundId, 'So‘rovnoma', 1);
    if (!Array.isArray(given) || !given.length || given.length > 40) throw new BadRequestException('Kamida bitta ustozga yulduz bering');
    const mine = new Set((await this.teachersOf(center, student)).map((t) => `${t.teacher_id}:${t.role}`));
    const seen = new Set<string>();
    const votes = (given as VoteIn[]).map((v) => {
      const key = `${Number(v?.teacher_id)}:${v?.role}`;
      if (!mine.has(key)) throw new BadRequestException('Bu ustoz sizning guruhingizda emas');
      if (seen.has(key)) throw new BadRequestException('Bitta ustoz ikki marta yuborilgan');
      seen.add(key);
      return { id: randomUUID(), r: rid, t: Number(v.teacher_id), role: v.role, stars: int(v.stars, 'Yulduz', 1, 5), comment: cleanComment(v.comment) };
    });
    const f = await this.features.get(center);
    return this.db.transaction(async (t) => {
      const ok = await this.one(
        `SELECT s.coins FROM teacher_survey_rounds r JOIN teacher_survey_settings s ON s.center_id = r.center_id AND s.enabled
          WHERE r.id = :r AND r.center_id = :c AND r.closed_at IS NULL AND r.starts_at <= NOW() AND r.ends_at > NOW() FOR SHARE OF r`,
        { r: rid, c: center },
        t,
      );
      if (!ok) throw new BadRequestException('So‘rovnoma hozir yopiq');
      const first = await this.one(
        `INSERT INTO teacher_survey_people (round_id, student_id, via) VALUES (:r, :s, :v) ON CONFLICT DO NOTHING RETURNING student_id`,
        { r: rid, s: student, v: via },
        t,
      );
      if (!first) throw new ConflictException('Siz bu oy ustozlaringizni baholab bo‘lgansiz');
      for (const v of votes) {
        // Never into the SQL log, where the lines above name the student.
        await this.db.query(`INSERT INTO teacher_survey_votes (id, round_id, teacher_id, role, stars, comment) VALUES (:id, :r, :t, :role, :stars, :comment)`, { replacements: v, transaction: t, logging: false });
      }
      const coins = f.coins ? Number(ok.coins) || 0 : 0;
      if (coins > 0) {
        await this.coins.award({ centerId: center, studentId: student, delta: coins, reason: 'Ustozlarni baholash', refType: 'teacher_survey', refId: String(rid) }, t);
      }
      return { ok: true as const, coins };
    });
  }

  /* --------------------------------------------------------------- results */

  private async results(roundId: number, center: number): Promise<Result[]> {
    const rows = await this.q(
      `SELECT v.teacher_id::int AS teacher_id, v.role, t.first_name, t.last_name, t.photo, t.branch_id::int AS branch_id, COUNT(*)::int AS votes,
              ROUND(AVG(v.stars), 2)::float AS avg,
              ARRAY[${[1, 2, 3, 4, 5].map((n) => `COUNT(*) FILTER (WHERE v.stars = ${n})::int`).join(', ')}] AS dist
         FROM teacher_survey_votes v JOIN teachers t ON t.id = v.teacher_id AND t.center_id = :c
        WHERE v.round_id = :r GROUP BY v.teacher_id, v.role, t.id`,
      { r: roundId, c: center },
    );
    const list: Result[] = rows.map((x) => {
      const enough = x.votes >= MIN_VOTES;
      return { ...x, enough, avg: enough ? x.avg : null, dist: enough ? x.dist : null, place: null };
    });
    // Higher stars first; with equal stars, more votes. Equal in both share a place.
    list.sort((a, b) => a.role.localeCompare(b.role) || Number(b.enough) - Number(a.enough) || (b.avg ?? 0) - (a.avg ?? 0) || b.votes - a.votes || a.teacher_id - b.teacher_id);
    list.forEach((x, i) => {
      if (!x.enough) return;
      const p = list[i - 1];
      const same = p && p.role === x.role && p.avg === x.avg && p.votes === x.votes;
      x.place = same ? p.place : list.filter((y, j) => j < i && y.role === x.role).length + 1;
    });
    return list;
  }

  private async comments(roundId: number, all: boolean, teacher?: number) {
    return this.q<{ id: string; teacher_id: number; role: TeacherRole; comment: string; hidden: boolean }>(
      `SELECT id, teacher_id::int AS teacher_id, role, comment, hidden FROM teacher_survey_votes
        WHERE round_id = :r AND comment IS NOT NULL ${all ? '' : 'AND NOT hidden'} ${teacher ? 'AND teacher_id = :t' : ''} ORDER BY id`,
      { r: roundId, t: teacher ?? 0 },
    );
  }

  /** Closed questionnaires and the one now running (it comes first), newest month first. */
  private shownRounds(center: number) {
    return this.q<{ id: number; year: number; month: number; live: boolean; people: number }>(
      `SELECT r.id::int AS id, r.year::int AS year, r.month::int AS month, r.closed_at IS NULL AS live,
              (SELECT COUNT(*) FROM teacher_survey_people p WHERE p.round_id = r.id)::int AS people
         FROM teacher_survey_rounds r WHERE r.center_id = :c AND (r.closed_at IS NOT NULL OR r.opened_at IS NOT NULL)
        ORDER BY r.year DESC, r.month DESC LIMIT 120`,
      { c: center },
    );
  }

  /** One teacher's stars and place in every closed month, by the same rules as results(). */
  private history(center: number, teacher: number) {
    return this.q<{ id: number; year: number; month: number; role: TeacherRole; votes: number; avg: number; place: number; total: number }>(
      `SELECT r.id::int AS id, r.year::int AS year, r.month::int AS month, x.role, x.votes, x.avg, x.place, x.total
         FROM (SELECT v.round_id, v.teacher_id, v.role, COUNT(*)::int AS votes, ROUND(AVG(v.stars), 2)::float AS avg,
                      RANK() OVER (PARTITION BY v.round_id, v.role ORDER BY ROUND(AVG(v.stars), 2) DESC, COUNT(*) DESC)::int AS place,
                      COUNT(*) OVER (PARTITION BY v.round_id, v.role)::int AS total
                 FROM teacher_survey_votes v JOIN teachers t ON t.id = v.teacher_id AND t.center_id = :c
                WHERE v.round_id IN (SELECT id FROM teacher_survey_rounds WHERE center_id = :c AND closed_at IS NOT NULL)
                GROUP BY v.round_id, v.teacher_id, v.role HAVING COUNT(*) >= ${MIN_VOTES}) x
         JOIN teacher_survey_rounds r ON r.id = x.round_id
        WHERE x.teacher_id = :t ORDER BY r.year DESC, r.month DESC, x.role`,
      { c: center, t: teacher },
    );
  }

  /**
   * A teacher's own stars, place and comments, and everyone's ranking, for any month. The running
   * questionnaire is live: stars and places move with every vote once a teacher has MIN_VOTES.
   * Comments and the count of each star wait for its end, when they no longer point at who just voted.
   */
  async forTeacher(req: any, roundId?: string) {
    const { kind, id, centerId } = this.who(req);
    if (kind !== 'teacher' || !centerId) throw new ForbiddenException('Faqat ustozlar uchun');
    const s = await this.settings(centerId);
    if (!s.enabled) return { enabled: false, open: false, min_votes: MIN_VOTES, next: null, round: null, rounds: [], history: [], mine: [], ranking: [] };
    const [r, rounds, history] = await Promise.all([this.current(s), this.shownRounds(centerId), this.history(centerId, id)]);
    let pick = rounds[0];
    let rows: Result[] | undefined;
    if (roundId) {
      const n = int(roundId, 'So‘rovnoma', 1);
      const found = rounds.find((x) => x.id === n);
      if (!found) throw new NotFoundException('So‘rovnoma topilmadi');
      pick = found;
    } else if (pick?.live && rounds[1]) {
      // Until the new month has something to show, last month's ranking stays.
      rows = await this.results(pick.id, centerId);
      if (!rows.some((x) => x.enough)) [pick, rows] = [rounds[1], undefined];
    }
    rows ??= pick ? await this.results(pick.id, centerId) : [];
    const words = pick && !pick.live ? await this.comments(pick.id, false, id) : [];
    const total = (role: TeacherRole) => rows!.filter((x) => x.role === role && x.enough).length;
    return {
      enabled: true,
      open: isOpen(r),
      min_votes: MIN_VOTES,
      next: { year: r.year, month: r.month, starts_at: r.starts_at, ends_at: r.ends_at },
      round: pick ? { id: pick.id, year: pick.year, month: pick.month, live: pick.live } : null,
      rounds: rounds.map(({ people, ...x }) => x),
      history,
      mine: rows.filter((x) => x.teacher_id === id).map((x) => ({
        role: x.role, votes: x.votes, enough: x.enough, avg: x.avg, place: x.place, dist: pick.live ? null : x.dist, total: total(x.role),
        comments: x.enough ? words.filter((w) => w.role === x.role).map((w) => w.comment) : [],
      })),
      ranking: rows.filter((x) => x.enough).map((x) => ({
        teacher_id: x.teacher_id, role: x.role, first_name: x.first_name, last_name: x.last_name, photo: x.photo, votes: x.votes, avg: x.avg, place: x.place, me: x.teacher_id === id,
      })),
    };
  }

  /* ----------------------------------------------------------------- admin */

  async overview(req: any) {
    const c = this.assertAdmin(req);
    const s = await this.settings(c);
    const r = await this.current(s);
    const [f, people, took, rounds] = await Promise.all([
      this.features.get(c),
      this.one(`SELECT COUNT(DISTINCT gs.student_id)::int AS n ${this.eligible()}`, { c }),
      this.one(`SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE via = 'bot')::int AS bot FROM teacher_survey_people WHERE round_id = :r`, { r: r.id }),
      this.shownRounds(c),
    ]);
    const next = windowOf(s, monthAt(ord(r) + 1));
    return {
      enabled: s.enabled,
      coins: s.coins,
      coins_on: f.coins,
      can_edit: !currentTenant()?.branchLocked,
      min_votes: MIN_VOTES,
      round: {
        id: r.id, year: r.year, month: r.month, starts_at: localText(r.starts_at), ends_at: localText(r.ends_at),
        started: isOpen(r) && !!r.opened_at, in_window: isOpen(r), people: took?.n ?? 0, bot: took?.bot ?? 0, expected: people?.n ?? 0,
      },
      next: { starts_at: localText(next.start), ends_at: localText(next.end) },
      rounds,
    };
  }

  private editor(req: any) {
    const c = this.assertAdmin(req);
    if (currentTenant()?.branchLocked) throw new ForbiddenException('So‘rovnoma butun markaz uchun bitta: uni filial administratori o‘zgartira olmaydi');
    return c;
  }

  async save(req: any, body: any) {
    const c = this.editor(req);
    const s = await this.settings(c);
    const next: Settings = { ...s };
    if (body?.enabled !== undefined) next.enabled = !!body.enabled;
    if (body?.coins !== undefined) next.coins = int(body.coins, 'Coin miqdori', 0, 100_000);
    if (body?.starts_at !== undefined || body?.ends_at !== undefined) {
      const r = await this.current(s);
      const start = body.starts_at === undefined ? r.starts_at : parseLocal(body.starts_at);
      const end = body.ends_at === undefined ? r.ends_at : parseLocal(body.ends_at);
      if (!start || !end) throw new BadRequestException('Boshlanish va tugash sanasini to‘liq kiriting');
      const m = await this.checkDates(r, start, end);
      // The typed time has no seconds: a questionnaire that already runs keeps its own start.
      await this.exec(`UPDATE teacher_survey_rounds SET year = :y, month = :m, starts_at = :a, ends_at = :b WHERE id = :id AND closed_at IS NULL`, {
        id: r.id, y: m.year, m: m.month, a: r.opened_at ? r.starts_at : start, b: end,
      });
      if (body.repeat !== false) Object.assign(next, planOf(start, end));
    }
    await this.exec(
      `INSERT INTO teacher_survey_settings (center_id, enabled, coins, start_day, start_time, end_day, end_time)
       VALUES (:center_id, :enabled, :coins, :start_day, :start_time, :end_day, :end_time)
       ON CONFLICT (center_id) DO UPDATE SET enabled = EXCLUDED.enabled, coins = EXCLUDED.coins, start_day = EXCLUDED.start_day,
         start_time = EXCLUDED.start_time, end_day = EXCLUDED.end_day, end_time = EXCLUDED.end_time, updated_at = NOW()`,
      { ...next },
    );
    // Do not wait for the minute: a questionnaire that should be running starts now.
    await this.advance(c);
    return this.overview(req);
  }

  private async checkDates(r: Round, start: Date, end: Date): Promise<Month> {
    const bad = (m: string) => new BadRequestException(m);
    if (end <= start) throw bad('Tugash vaqti boshlanishidan keyin bo‘lsin');
    if (end.getTime() - start.getTime() < 3600_000) throw bad('So‘rovnoma kamida 1 soat ochiq tursin');
    if (end.getTime() - start.getTime() > MAX_DAYS * DAY) throw bad(`So‘rovnoma ${MAX_DAYS} kundan uzun bo‘lmasin`);
    if (end.getTime() <= Date.now()) throw bad('Tugash vaqti o‘tib ketgan. Hozir tugatish uchun «Hozir tugatish» tugmasini bosing');
    if (r.opened_at) {
      if (Math.abs(start.getTime() - r.starts_at.getTime()) >= 60_000) throw bad('So‘rovnoma boshlangan: faqat tugash vaqtini o‘zgartirish mumkin');
      return r;
    }
    if (start.getTime() - Date.now() > 70 * DAY) throw bad('Boshlanish sanasi juda uzoq: ikki oydan oshmasin');
    const m = monthOf(start);
    const last = await this.lastClosed(r.center_id);
    if (last && ord(m) <= ord(last)) throw bad(`${cap(MONTHS[m.month - 1])} oyi baholanib bo‘lgan. ${cap(MONTHS[monthAt(ord(last) + 1).month - 1])} oyi uchun sana tanlang`);
    return m;
  }

  /** Opens the coming questionnaire without waiting for its day; the monthly days stay as they are. */
  async startNow(req: any) {
    const c = this.editor(req);
    const s = await this.settings(c);
    if (!s.enabled) throw new BadRequestException('Avval bo‘limni yoqing');
    const r = await this.current(s);
    if (isOpen(r)) throw new BadRequestException('So‘rovnoma allaqachon ochiq');
    const now = new Date();
    // Moved to today with its own length, unless its end is already set for the coming days.
    const end = r.ends_at.getTime() - now.getTime() > MAX_DAYS * DAY ? new Date(now.getTime() + (r.ends_at.getTime() - r.starts_at.getTime())) : r.ends_at;
    const m = await this.checkDates(r, now, end);
    await this.exec(`UPDATE teacher_survey_rounds SET year = :y, month = :m, starts_at = :a, ends_at = :b WHERE id = :id AND opened_at IS NULL`, { id: r.id, y: m.year, m: m.month, a: now, b: end });
    await this.advance(c);
    return this.overview(req);
  }

  async finishNow(req: any) {
    const c = this.editor(req);
    const s = await this.settings(c);
    const r = await this.current(s);
    if (!s.enabled || !r.opened_at) throw new BadRequestException('Hozir ochiq so‘rovnoma yo‘q');
    await this.close(r, s);
    return this.overview(req);
  }

  async adminResults(req: any, roundId: number) {
    const c = this.assertAdmin(req);
    const r = round(await this.one(`SELECT * FROM teacher_survey_rounds WHERE id = :id AND center_id = :c`, { id: roundId, c }));
    if (!r) throw new NotFoundException('So‘rovnoma topilmadi');
    if (!r.closed_at && !r.opened_at) throw new BadRequestException('So‘rovnoma hali boshlanmagan');
    // Stars and places are live; words that appear one by one could be matched with who has just taken part.
    const live = !r.closed_at;
    const branch = scopedBranchId();
    const [rows, words] = await Promise.all([this.results(r.id, c), live ? [] : this.comments(r.id, true)]);
    return {
      round: { id: r.id, year: r.year, month: r.month, live },
      teachers: rows
        .filter((x) => !branch || x.branch_id === branch)
        .map(({ branch_id, ...x }) => ({
          ...x,
          dist: live ? null : x.dist,
          comments: x.enough ? words.filter((w) => w.teacher_id === x.teacher_id && w.role === x.role).map((w) => ({ id: w.id, text: w.comment, hidden: w.hidden })) : [],
        })),
    };
  }

  /** An insult is kept from the teacher; the stars still count. */
  async hideComment(req: any, id: string, body: any) {
    const c = this.assertAdmin(req);
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('Sharh topilmadi');
    const branch = scopedBranchId();
    const row = await this.one(
      `UPDATE teacher_survey_votes v SET hidden = :h FROM teacher_survey_rounds r, teachers t
        WHERE v.id = :id AND r.id = v.round_id AND r.center_id = :c AND r.closed_at IS NOT NULL AND t.id = v.teacher_id
          ${branch ? 'AND t.branch_id = :b' : ''} RETURNING v.id, v.hidden`,
      { id, c, h: !!body?.hidden, b: branch ?? 0 },
    );
    if (!row) throw new NotFoundException('Sharh topilmadi');
    return row;
  }
}
