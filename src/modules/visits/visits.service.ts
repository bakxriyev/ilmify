import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService } from '../../common/sql-service';
import { scopedBranchId } from '../../common/tenant-context';
import { localDateStr } from '../../common/time';

export type VisitRole = 'student' | 'teacher' | 'parent';
export type VisitPlatform = 'app' | 'web';

export interface Client {
  platform: VisitPlatform;
  os: string | null;
  version: string | null;
}

/** One row per person, day and platform: who opened their account, how many times, when last. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS platform_visits (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  role VARCHAR(10) NOT NULL,
  user_id BIGINT NOT NULL,
  day DATE NOT NULL,
  platform VARCHAR(5) NOT NULL,
  visits INTEGER NOT NULL DEFAULT 1,
  logins INTEGER NOT NULL DEFAULT 0,
  os VARCHAR(12),
  app_version VARCHAR(20),
  first_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (role, user_id, day, platform)
);
CREATE INDEX IF NOT EXISTS platform_visits_center_day ON platform_visits (center_id, role, day);
`;

const TABLE: Record<VisitRole, string> = { student: 'students', teacher: 'teachers', parent: 'parents' };

/** Requests closer together than this belong to one visit. */
const SESSION_GAP = '30 minutes';
/** The app talks to the server on every screen; one write per person in this window is enough. */
const TOUCH_MS = 4 * 60_000;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

@Injectable()
export class VisitsService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('Visits');
  private readonly seen = new Map<string, { at: number; day: string }>();

  constructor(@InjectConnection() db: Sequelize) {
    super(db);
  }

  async onModuleInit() {
    try {
      await this.db.transaction(async (transaction) => {
        await this.db.query(`SELECT pg_advisory_xact_lock(hashtext('ilmify.visits.schema'))`, { transaction });
        const fresh = !(await this.one(`SELECT to_regclass('platform_visits') AS t`, {}, transaction))?.t;
        await this.db.query(SCHEMA, { transaction });
        // Student sign-ins were already kept per device: they become the history before this table.
        if (fresh) {
          await this.db.query(
            `INSERT INTO platform_visits (center_id, role, user_id, day, platform, visits, logins, first_at, last_at)
             SELECT s.center_id, 'student', d.user_id, (d."createdAt" AT TIME ZONE 'Asia/Tashkent')::date,
                    CASE WHEN d.device_info ~* '(okhttp|cfnetwork|expo)' THEN 'app' ELSE 'web' END AS pf,
                    COUNT(*), COUNT(*), MIN(d."createdAt"), MAX(d."createdAt")
               FROM user_devices d JOIN students s ON s.id = d.user_id
              WHERE d.user_type = 'student' AND s.center_id IS NOT NULL
              GROUP BY s.center_id, d.user_id, 4, 5
             ON CONFLICT DO NOTHING`,
            { transaction },
          );
        }
      });
      this.log.log('Visits schema ready');
    } catch (e: any) {
      // Statistics never stop the API from starting.
      this.log.error(`Visits schema failed: ${e?.message || e}`);
    }
  }

  /* ------------------------------------------------------------ recording */

  /** Marks a person present now. Never throws: a statistic must not break the request it rides on. */
  async touch(role: VisitRole, userId: number, client: Client, login = false) {
    if (!TABLE[role] || !userId) return;
    const key = `${role}:${userId}:${client.platform}`;
    const now = Date.now();
    const day = localDateStr();
    const hit = this.seen.get(key);
    if (!login && hit && hit.day === day && now - hit.at < TOUCH_MS) return;
    if (this.seen.size > 50_000) this.seen.clear();
    this.seen.set(key, { at: now, day });
    try {
      await this.exec(
        `INSERT INTO platform_visits AS v (center_id, role, user_id, day, platform, visits, logins, os, app_version)
         SELECT u.center_id, :role, u.id, :day, :platform, 1, :login, :os, :version
           FROM ${TABLE[role]} u WHERE u.id = :id AND u.center_id IS NOT NULL
         ON CONFLICT (role, user_id, day, platform) DO UPDATE SET
           visits = v.visits + CASE WHEN v.last_at < NOW() - INTERVAL '${SESSION_GAP}' THEN 1 ELSE 0 END,
           logins = v.logins + EXCLUDED.logins,
           os = COALESCE(EXCLUDED.os, v.os),
           app_version = COALESCE(EXCLUDED.app_version, v.app_version),
           last_at = NOW()`,
        { role, id: userId, day, platform: client.platform, login: login ? 1 : 0, os: client.os, version: client.version },
      );
    } catch (e: any) {
      this.seen.delete(key);
      this.log.warn(`touch: ${e?.message || e}`);
    }
  }

  /* -------------------------------------------------------------- reports */

  private range(q: any) {
    const today = localDateStr();
    const from = DAY.test(q?.from) ? q.from : today;
    const to = DAY.test(q?.to) ? q.to : today;
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (!(days >= 0 && days <= 400)) throw new BadRequestException('Sana oralig‘i noto‘g‘ri');
    return { from, to, today };
  }

  private role(v: any): VisitRole {
    return v === 'teacher' || v === 'parent' ? v : 'student';
  }

  private platform(v: any): VisitPlatform | null {
    return v === 'app' || v === 'web' ? v : null;
  }

  /** The people a report counts against: whoever could have signed in. Students only while in an open group. */
  private people(role: VisitRole, branch?: number) {
    if (role === 'student') {
      return `SELECT u.id FROM students u WHERE u.center_id = :c ${branch ? 'AND u.branch_id = :b' : ''}
        AND EXISTS (SELECT 1 FROM group_students gs JOIN groups g ON g.id = gs.group_id
                     WHERE gs.student_id = u.id AND gs.left_date IS NULL AND g.closed_at IS NULL)`;
    }
    if (role === 'parent') {
      return `SELECT u.id FROM parents u WHERE u.center_id = :c ${
        branch ? 'AND EXISTS (SELECT 1 FROM parent_students ps JOIN students s ON s.id = ps.student_id WHERE ps.parent_id = u.id AND s.branch_id = :b)' : ''
      }`;
    }
    return `SELECT u.id FROM teachers u WHERE u.center_id = :c ${
      branch ? 'AND EXISTS (SELECT 1 FROM groups g WHERE g.branch_id = :b AND (g.teacher_id = u.id OR g.support_teacher_id = u.id))' : ''
    }`;
  }

  /** Visits of the chosen role inside the caller's center, branch and platform filter. */
  private visits(role: VisitRole, branch?: number, platform?: VisitPlatform | null) {
    const inBranch = !branch
      ? ''
      : role === 'student'
        ? 'AND EXISTS (SELECT 1 FROM students s WHERE s.id = v.user_id AND s.branch_id = :b)'
        : role === 'parent'
          ? 'AND EXISTS (SELECT 1 FROM parent_students ps JOIN students s ON s.id = ps.student_id WHERE ps.parent_id = v.user_id AND s.branch_id = :b)'
          : 'AND EXISTS (SELECT 1 FROM groups g WHERE g.branch_id = :b AND (g.teacher_id = v.user_id OR g.support_teacher_id = v.user_id))';
    return `SELECT v.* FROM platform_visits v WHERE v.center_id = :c AND v.role = :role ${platform ? 'AND v.platform = :pf' : ''} ${inBranch}`;
  }

  async summary(req: any, q: any) {
    const c = this.assertAdmin(req);
    const b = scopedBranchId();
    const { from, to, today } = this.range(q);
    const role = this.role(q?.role);
    const pf = this.platform(q?.platform);
    const p = { c, b, role, pf, from, to, today };
    const v = this.visits(role, b, pf);
    const month = q?.bucket === 'month';
    const totals = (where: string) => `
      SELECT COUNT(DISTINCT user_id)::int AS people,
             COUNT(DISTINCT user_id) FILTER (WHERE platform = 'app')::int AS app,
             COUNT(DISTINCT user_id) FILTER (WHERE platform = 'web')::int AS web,
             COALESCE(SUM(visits), 0)::int AS visits, COALESCE(SUM(logins), 0)::int AS logins
        FROM (${v}) v WHERE ${where}`;
    const [period, now, live, total, series, roles] = await Promise.all([
      this.one(totals('day BETWEEN :from AND :to'), p),
      this.one(totals('day = :today'), p),
      this.one(`SELECT COUNT(DISTINCT user_id)::int AS n FROM (${v}) v WHERE last_at > NOW() - INTERVAL '10 minutes'`, p),
      this.one(`SELECT COUNT(*)::int AS n FROM (${this.people(role, b)}) x`, p),
      this.q(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day,
                COUNT(DISTINCT v.user_id)::int AS people,
                COUNT(DISTINCT v.user_id) FILTER (WHERE v.platform = 'app')::int AS app,
                COUNT(DISTINCT v.user_id) FILTER (WHERE v.platform = 'web')::int AS web,
                COALESCE(SUM(v.visits), 0)::int AS visits
           FROM generate_series(date_trunc('${month ? 'month' : 'day'}', :from::timestamp), :to::timestamp, INTERVAL '1 ${month ? 'month' : 'day'}') d
           LEFT JOIN (${v}) v ON v.day >= d::date AND v.day < (d + INTERVAL '1 ${month ? 'month' : 'day'}')::date AND v.day BETWEEN :from AND :to
          GROUP BY d ORDER BY d`,
        p,
      ),
      this.q(
        `SELECT role, COUNT(DISTINCT user_id)::int AS people FROM platform_visits
          WHERE center_id = :c AND day BETWEEN :from AND :to GROUP BY role`,
        p,
      ),
    ]);
    return { from, to, role, total: total?.n ?? 0, period, today: now, online: live?.n ?? 0, series, roles };
  }

  /** Every open group: how many of its students came in, and how often. */
  async groups(req: any, q: any) {
    const c = this.assertAdmin(req);
    const b = scopedBranchId();
    const { from, to } = this.range(q);
    const pf = this.platform(q?.platform);
    return this.q(
      `SELECT g.id, g.name, br.name AS branch,
              NULLIF(TRIM(CONCAT(t.first_name, ' ', t.last_name)), '') AS teacher,
              COUNT(DISTINCT gs.student_id)::int AS total,
              COUNT(DISTINCT v.user_id)::int AS came,
              COUNT(DISTINCT v.user_id) FILTER (WHERE v.app > 0)::int AS app,
              COUNT(DISTINCT v.user_id) FILTER (WHERE v.web > 0)::int AS web,
              COALESCE(SUM(v.visits), 0)::int AS visits, MAX(v.last_at) AS last_at
         FROM groups g
         JOIN (SELECT DISTINCT group_id, student_id FROM group_students WHERE left_date IS NULL) gs ON gs.group_id = g.id
         LEFT JOIN teachers t ON t.id = g.teacher_id
         LEFT JOIN center_branches br ON br.id = g.branch_id
         LEFT JOIN (SELECT user_id, SUM(visits) AS visits, MAX(last_at) AS last_at,
                           SUM(CASE WHEN platform = 'app' THEN visits ELSE 0 END) AS app,
                           SUM(CASE WHEN platform = 'web' THEN visits ELSE 0 END) AS web
                      FROM platform_visits
                     WHERE center_id = :c AND role = 'student' AND day BETWEEN :from AND :to ${pf ? 'AND platform = :pf' : ''}
                     GROUP BY user_id) v ON v.user_id = gs.student_id
        WHERE g.center_id = :c AND g.closed_at IS NULL ${b ? 'AND g.branch_id = :b' : ''}
        GROUP BY g.id, g.name, br.name, t.first_name, t.last_name
        ORDER BY came DESC, visits DESC, g.name`,
      { c, b, from, to, pf },
    );
  }

  /** Person by person: came or not, how many days and visits, from where, last time. */
  async list(req: any, q: any) {
    const c = this.assertAdmin(req);
    const b = scopedBranchId();
    const { from, to } = this.range(q);
    const role = this.role(q?.role);
    const pf = this.platform(q?.platform);
    const groupId = role === 'student' ? Number(q?.group_id) || 0 : 0;
    const status = q?.status === 'came' || q?.status === 'absent' ? q.status : 'all';
    const search = String(q?.search || '').trim().slice(0, 60);
    const limit = Math.min(100, Math.max(1, Number(q?.limit) || 30));
    const page = Math.max(1, Number(q?.page) || 1);
    const p = {
      c, b, role, pf, from, to, groupId, limit, offset: (page - 1) * limit,
      s: `%${search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`,
      digits: `%${search.replace(/\D/g, '')}%`,
    };
    const digits = search.replace(/\D/g, '').length >= 3;
    const base = `
      WITH v AS (
        SELECT user_id, SUM(visits)::int AS visits, SUM(logins)::int AS logins, COUNT(DISTINCT day)::int AS days,
               SUM(CASE WHEN platform = 'app' THEN visits ELSE 0 END)::int AS app,
               SUM(CASE WHEN platform = 'web' THEN visits ELSE 0 END)::int AS web,
               MAX(last_at) AS last_at,
               (ARRAY_AGG(os ORDER BY last_at DESC) FILTER (WHERE os IS NOT NULL))[1] AS os,
               (ARRAY_AGG(app_version ORDER BY last_at DESC) FILTER (WHERE app_version IS NOT NULL))[1] AS app_version,
               ARRAY_AGG(DISTINCT to_char(day, 'YYYY-MM-DD')) AS dates
          FROM platform_visits
         WHERE center_id = :c AND role = :role AND day BETWEEN :from AND :to ${pf ? 'AND platform = :pf' : ''}
         GROUP BY user_id
      ), rows AS (
        SELECT u.id, u.first_name, u.last_name, u.phone_number, u.photo,
               COALESCE(v.visits, 0) AS visits, COALESCE(v.logins, 0) AS logins, COALESCE(v.days, 0) AS days,
               COALESCE(v.app, 0) AS app, COALESCE(v.web, 0) AS web, v.last_at, v.os, v.app_version, COALESCE(v.dates, '{}') AS dates
          FROM ${TABLE[role]} u LEFT JOIN v ON v.user_id = u.id
         WHERE u.id IN (${this.people(role, b)})
           ${groupId ? 'AND EXISTS (SELECT 1 FROM group_students gs WHERE gs.group_id = :groupId AND gs.student_id = u.id AND gs.left_date IS NULL)' : ''}
           ${search ? `AND (CONCAT(u.first_name, ' ', u.last_name) ILIKE :s OR CONCAT(u.last_name, ' ', u.first_name) ILIKE :s ${digits ? `OR regexp_replace(COALESCE(u.phone_number, ''), '\\D', '', 'g') LIKE :digits` : ''})` : ''}
      )`;
    const filter = status === 'came' ? 'WHERE visits > 0' : status === 'absent' ? 'WHERE visits = 0' : '';
    const [counts, data] = await Promise.all([
      this.one(`${base} SELECT COUNT(*)::int AS all, COUNT(*) FILTER (WHERE visits > 0)::int AS came, COUNT(*) FILTER (WHERE visits = 0)::int AS absent FROM rows`, p),
      this.q(
        `${base}, page AS (SELECT * FROM rows ${filter} ORDER BY visits DESC, last_at DESC NULLS LAST, first_name, last_name, id LIMIT :limit OFFSET :offset)
         SELECT page.*,
                (SELECT MAX(x.last_at) FROM platform_visits x WHERE x.role = :role AND x.user_id = page.id AND x.center_id = :c) AS ever_at,
                ${this.groupNames(role)} AS groups
           FROM page ORDER BY visits DESC, last_at DESC NULLS LAST, first_name, last_name, id`,
        p,
      ),
    ]);
    const total = Number(status === 'came' ? counts?.came : status === 'absent' ? counts?.absent : counts?.all) || 0;
    return { data, counts, total, page, pages: Math.max(1, Math.ceil(total / limit)) };
  }

  /** The person's open groups with their branch, or a parent's children. */
  private groupNames(role: VisitRole) {
    if (role === 'parent') {
      return `(SELECT COALESCE(json_agg(json_build_object('id', s.id, 'name', TRIM(CONCAT(s.first_name, ' ', s.last_name)), 'branch', NULL) ORDER BY s.first_name), '[]')
                 FROM parent_students ps JOIN students s ON s.id = ps.student_id WHERE ps.parent_id = page.id)`;
    }
    const link =
      role === 'teacher'
        ? `FROM groups g LEFT JOIN center_branches br ON br.id = g.branch_id WHERE (g.teacher_id = page.id OR g.support_teacher_id = page.id) AND g.closed_at IS NULL`
        : `FROM groups g LEFT JOIN center_branches br ON br.id = g.branch_id
            WHERE g.closed_at IS NULL AND EXISTS (SELECT 1 FROM group_students gs WHERE gs.group_id = g.id AND gs.student_id = page.id AND gs.left_date IS NULL)`;
    return `(SELECT COALESCE(json_agg(json_build_object('id', g.id, 'name', g.name, 'branch', br.name) ORDER BY g.name), '[]') ${link})`;
  }
}
