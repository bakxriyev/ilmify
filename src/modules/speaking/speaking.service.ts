import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { createHmac } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { Sequelize } from 'sequelize-typescript';
import { SqlService, int, text } from '../../common/sql-service';
import { jwtSecret } from '../../config/secrets';
import { FeaturesService } from '../features/features.service';
import { EndReason, Gender, Member, Person, Room, SIZES, SpeakingEngine, START_AFTER_MS, Want } from './speaking.engine';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS speaking_people (
  student_id BIGINT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  center_id BIGINT NOT NULL,
  gender VARCHAR(6),
  blocked BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS speaking_people_center ON speaking_people (center_id);
CREATE TABLE IF NOT EXISTS speaking_sessions (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  size SMALLINT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS speaking_sessions_center ON speaking_sessions (center_id, started_at DESC);
CREATE TABLE IF NOT EXISTS speaking_session_people (
  session_id BIGINT NOT NULL REFERENCES speaking_sessions(id) ON DELETE CASCADE,
  student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  left_at TIMESTAMPTZ,
  PRIMARY KEY (session_id, student_id)
);
CREATE INDEX IF NOT EXISTS speaking_session_people_student ON speaking_session_people (student_id);
CREATE TABLE IF NOT EXISTS speaking_reports (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  session_id BIGINT REFERENCES speaking_sessions(id) ON DELETE SET NULL,
  reporter_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  reason VARCHAR(20) NOT NULL,
  note VARCHAR(500),
  done_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS speaking_reports_center ON speaking_reports (center_id, created_at DESC);
CREATE INDEX IF NOT EXISTS speaking_reports_pair ON speaking_reports (reporter_id, student_id);
`;

const REASONS = ['rude', 'indecent', 'fake', 'other'];
const REPORTABLE_MS = 10 * 60_000;
const NAME = (a: string) => `TRIM(CONCAT(${a}.first_name, ' ', ${a}.last_name))`;
/** The branch of the student's open group, or the one on their card. */
const BRANCH = `
  LEFT JOIN LATERAL (
    SELECT g.branch_id FROM group_students gs JOIN groups g ON g.id = gs.group_id
     WHERE gs.student_id = s.id AND gs.left_date IS NULL AND g.closed_at IS NULL AND g.branch_id IS NOT NULL
     ORDER BY gs.id DESC LIMIT 1) gb ON TRUE
  LEFT JOIN center_branches br ON br.id = COALESCE(gb.branch_id, s.branch_id)`;

/** What the gateway does for the service: reaches the students' open pages. */
export interface Wire {
  state(studentId: number, view: any): void;
  signal(studentId: number, msg: any): void;
  lobby(center: number): void;
  online(center: number): number;
  kick(center: number, reason: 'off' | 'blocked', studentId?: number): void;
  centers(): number[];
}

@Injectable()
export class SpeakingService extends SqlService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Speaking');
  private timer?: NodeJS.Timeout;
  private ticks = 0;
  /** Room → its row in the database, once written. */
  private readonly rows = new Map<string, Promise<number | null>>();
  /** Whom each student has just talked to, so they can still be reported after the talk. */
  private readonly partners = new Map<number, Map<number, { at: number; row?: Promise<number | null> }>>();
  private wire!: Wire;

  readonly engine = new SpeakingEngine({
    changed: (r) => this.show(r),
    started: (r) => this.started(r),
    joined: (r, m) => {
      this.write(r, `INSERT INTO speaking_session_people (session_id, student_id) VALUES (:id, :s)
                     ON CONFLICT (session_id, student_id) DO UPDATE SET left_at = NULL`, { s: m.person.id });
      this.acquaint(r);
    },
    gone: (r, m, why) => this.gone(r, m, why),
    ended: (r) => {
      this.write(r, `UPDATE speaking_sessions SET ended_at = NOW() WHERE id = :id`);
      this.rows.delete(r.id);
    },
    lobby: (c) => this.lobby(c),
  });

  constructor(@InjectConnection() db: Sequelize, private readonly features: FeaturesService) {
    super(db);
  }

  attach(wire: Wire) {
    this.wire = wire;
  }

  async onModuleInit() {
    try {
      await this.db.transaction(async (transaction) => {
        await this.db.query(`SELECT pg_advisory_xact_lock(hashtext('ilmify.speaking.schema'))`, { transaction });
        await this.db.query(SCHEMA, { transaction });
        // Talks cut short by a restart.
        await this.db.query(
          `UPDATE speaking_session_people p SET left_at = LEAST(NOW(), p.joined_at + INTERVAL '15 minutes')
             FROM speaking_sessions s WHERE s.id = p.session_id AND s.ended_at IS NULL AND p.left_at IS NULL`, { transaction });
        await this.db.query(`UPDATE speaking_sessions SET ended_at = LEAST(NOW(), started_at + INTERVAL '15 minutes') WHERE ended_at IS NULL`, { transaction });
      });
      this.log.log('Speaking schema ready');
    } catch (e: any) {
      this.log.error(`Speaking schema failed: ${e?.message || e}`);
    }
    this.timer = setInterval(() => this.tick(), 1000);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private tick() {
    this.engine.tick();
    if (++this.ticks % 5) return;
    // Switched off by the super admin or the center: everyone out within seconds.
    for (const c of this.wire?.centers() ?? [])
      this.open(c)
        .then((ok) => ok || this.shut(c))
        .catch(() => {});
    if (this.ticks % 60 === 0) {
      const old = Date.now() - REPORTABLE_MS;
      for (const [id, m] of this.partners) {
        for (const [o, v] of m) if (v.at < old && !this.engine.roomOf(id)?.members.has(o)) m.delete(o);
        if (!m.size) this.partners.delete(id);
      }
    }
  }

  private shut(center: number) {
    this.engine.closeCenter(center, 'off');
    this.wire.kick(center, 'off');
  }

  private async open(center: number) {
    const f = await this.features.get(center);
    return f.speaking && f.speaking_on;
  }

  /* -------------------------------------------------------------- students */

  private async student(req: any) {
    const w = this.who(req);
    if (w.kind !== 'student' || !w.id) throw new ForbiddenException('Speaking xonalari faqat o‘quvchilar uchun');
    return w;
  }

  private row(id: number) {
    return this.one(`SELECT gender, blocked FROM speaking_people WHERE student_id = :id`, { id });
  }

  async me(req: any) {
    const w = await this.student(req);
    const [open, p] = await Promise.all([this.open(w.centerId), this.row(w.id)]);
    return { open, blocked: !!p?.blocked, gender: (p?.gender as Gender) || null };
  }

  /** A student names their gender once; later only the center changes it, so the choice of partner can be trusted. */
  async saveMe(req: any, body: any) {
    const w = await this.student(req);
    if (!(await this.open(w.centerId))) throw new ForbiddenException('SPEAKING_OFF');
    const gender = body?.gender;
    if (!['male', 'female'].includes(gender)) throw new BadRequestException('Jins noto‘g‘ri');
    const saved = await this.one(
      `INSERT INTO speaking_people (student_id, center_id, gender) VALUES (:id, :c, :gender)
       ON CONFLICT (student_id) DO UPDATE SET gender = COALESCE(speaking_people.gender, EXCLUDED.gender), center_id = EXCLUDED.center_id
       RETURNING gender`,
      { id: w.id, c: w.centerId, gender },
    );
    if (saved.gender !== gender) throw new ForbiddenException('GENDER_LOCKED');
    return this.me(req);
  }

  async ticket(req: any) {
    const w = await this.student(req);
    if (!(await this.open(w.centerId))) throw new ForbiddenException('SPEAKING_OFF');
    if ((await this.row(w.id))?.blocked) throw new ForbiddenException('SPEAKING_BLOCKED');
    return { ticket: jwt.sign({ s: w.id, c: w.centerId }, this.key(), { expiresIn: 90 }), ice: this.ice(w.id) };
  }

  /** Not the key of sign-in tokens: a ticket opens nothing but the speaking socket. */
  private key = () => `${jwtSecret()}:speaking`;

  /** STUN finds a direct way between two phones; TURN carries the talk when there is none. */
  private ice(id: number) {
    const servers: any[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
    const urls = (process.env.SPEAKING_TURN_URLS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const secret = process.env.SPEAKING_TURN_SECRET;
    if (urls.length && secret) {
      const username = `${Math.floor(Date.now() / 1000) + 3600}:${id}`;
      servers.push({ urls, username, credential: createHmac('sha1', secret).update(username).digest('base64') });
    }
    return servers;
  }

  /** The person behind a ticket, or why not. */
  async enter(ticket: string): Promise<Person | 'off' | 'blocked' | null> {
    let p: any;
    try {
      p = jwt.verify(ticket, this.key());
    } catch {
      return null;
    }
    if (!(await this.open(Number(p.c)))) return 'off';
    return this.person(Number(p.s), Number(p.c));
  }

  private async person(id: number, center: number): Promise<Person | 'blocked' | null> {
    const [s, avoid] = await Promise.all([
      this.one(
        `SELECT s.first_name, s.last_name, s.photo, p.gender, p.blocked, br.id AS branch_id, br.name AS branch
           FROM students s LEFT JOIN speaking_people p ON p.student_id = s.id ${BRANCH}
          WHERE s.id = :id AND s.center_id = :center`,
        { id, center },
      ),
      this.q(`SELECT CASE WHEN reporter_id = :id THEN student_id ELSE reporter_id END AS o FROM speaking_reports WHERE :id IN (reporter_id, student_id)`, { id }),
    ]);
    if (!s) return null;
    if (s.blocked) return 'blocked';
    const last = String(s.last_name || '').trim();
    return {
      id, center,
      // Enough to greet each other; the full name stays with the center.
      name: `${String(s.first_name || '').trim()}${last ? ` ${last[0].toUpperCase()}.` : ''}`.trim() || 'O‘quvchi',
      photo: s.photo || null,
      branchId: s.branch_id ? Number(s.branch_id) : null,
      branch: s.branch || null,
      gender: s.gender,
      avoid: new Set(avoid.map((r) => Number(r.o))),
    };
  }

  async find(id: number, center: number, cid: string, q: any): Promise<string | null> {
    const size = Number(q?.size);
    const want = q?.want as Want;
    if (!SIZES.includes(size) || !['any', 'male', 'female'].includes(want)) return 'bad';
    if (!(await this.open(center))) return 'off';
    const p = await this.person(id, center);
    if (!p || p === 'blocked') return 'blocked';
    if (!p.gender) return 'gender';
    this.engine.find(p, want, size, cid, { mic: q.mic !== false, cam: q.cam === true });
    return null;
  }

  async report(id: number, center: number, q: any): Promise<boolean> {
    const other = Number(q?.id);
    const met = this.partners.get(id)?.get(other);
    if (!met || !REASONS.includes(q?.reason)) return false;
    const session = (await met.row) || null;
    await this.exec(
      `INSERT INTO speaking_reports (center_id, session_id, reporter_id, student_id, reason, note)
       SELECT :c, CAST(:session AS BIGINT), :id, :other, :reason, :note
        WHERE NOT EXISTS (SELECT 1 FROM speaking_reports WHERE reporter_id = :id AND student_id = :other AND created_at > NOW() - INTERVAL '1 hour')`,
      { c: center, session, id, other, reason: q.reason, note: text(q.note, 500) || null },
    );
    this.partners.get(id)?.delete(other);
    // In the room now: the reporter goes out, and the two are never put together again.
    const room = this.engine.roomOf(id);
    if (room?.members.has(other)) {
      room.members.get(id)?.person.avoid.add(other);
      room.members.get(other)?.person.avoid.add(id);
      this.engine.leave(id, 'left');
    }
    return true;
  }

  /* ------------------------------------------------------- rooms → screens */

  view(id: number) {
    const r = this.engine.roomOf(id);
    if (!r) return { status: 'idle' };
    const now = Date.now();
    return {
      status: r.state === 'live' ? 'live' : 'waiting',
      room: {
        id: r.id, size: r.size, topic: r.topic,
        startsIn: r.state === 'live' ? Math.max(0, r.startsAt - now) : null,
        endsIn: r.state === 'live' ? Math.max(0, r.endsAt - now) : null,
        canStartIn: r.state === 'gather' && r.pairAt ? Math.max(0, r.pairAt + START_AFTER_MS - now) : null,
        members: [...r.members.values()].map((m) => ({
          id: m.person.id, name: m.person.name, photo: m.person.photo, branch: m.person.branch,
          cid: m.cid, mic: m.mic, cam: m.cam, lost: !!m.lostAt,
        })),
      },
    };
  }

  private show(r: Room) {
    for (const id of r.members.keys()) this.wire.state(id, this.view(id));
  }

  lobby(center: number) {
    this.wire.lobby(center);
  }

  private started(r: Room) {
    const row = this.one(`INSERT INTO speaking_sessions (center_id, size) VALUES (:c, :size) RETURNING id`, { c: r.center, size: r.size })
      .then(async (x) => {
        const id = Number(x!.id);
        for (const s of ids) await this.exec(`INSERT INTO speaking_session_people (session_id, student_id) VALUES (:id, :s) ON CONFLICT DO NOTHING`, { id, s });
        return id;
      })
      .catch((e) => {
        this.log.error(`Talk not saved: ${e?.message || e}`);
        return null;
      });
    const ids = [...r.members.keys()];
    this.rows.set(r.id, row);
    this.acquaint(r);
  }

  private acquaint(r: Room) {
    const row = this.rows.get(r.id);
    for (const a of r.members.keys())
      for (const b of r.members.keys()) {
        if (a === b) continue;
        if (!this.partners.has(a)) this.partners.set(a, new Map());
        this.partners.get(a)!.set(b, { at: Date.now(), row });
      }
  }

  private gone(r: Room, m: Member, why: EndReason) {
    if (r.state === 'live') {
      this.write(r, `UPDATE speaking_session_people SET left_at = NOW() WHERE session_id = :id AND student_id = :s`, { s: m.person.id });
      for (const [, v] of this.partners.get(m.person.id) ?? []) v.at = Date.now();
    }
    const talked = r.state === 'live' ? Math.max(0, Math.round((Date.now() - Math.max(r.startsAt, m.joinedAt)) / 1000)) : 0;
    this.wire.state(m.person.id, { status: 'idle', ended: { reason: why, live: r.state === 'live', seconds: Math.min(900, talked) } });
  }

  /** Writes about a room follow its first row, in order. */
  private write(r: Room, sql: string, params: Record<string, any> = {}) {
    const row = this.rows.get(r.id);
    if (!row) return;
    const next = row.then(async (id) => {
      if (id) await this.exec(sql, { ...params, id }).catch((e) => this.log.error(`Talk ${id}: ${e?.message || e}`));
      return id;
    });
    this.rows.set(r.id, next);
  }

  /* ---------------------------------------------------------- center admin */

  async overview(req: any) {
    const c = this.assertAdmin(req);
    const [f, stats, reports] = await Promise.all([
      this.features.get(c),
      this.one(
        `SELECT COUNT(DISTINCT s.id) FILTER (WHERE s.started_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Tashkent') AT TIME ZONE 'Asia/Tashkent')::int AS today,
                COUNT(DISTINCT s.id)::int AS month,
                COUNT(DISTINCT p.student_id)::int AS people,
                COALESCE(SUM(EXTRACT(EPOCH FROM p.left_at - p.joined_at)) / 60, 0)::int AS minutes
           FROM speaking_sessions s JOIN speaking_session_people p ON p.session_id = s.id
          WHERE s.center_id = :c AND s.started_at > NOW() - INTERVAL '30 days'`,
        { c },
      ),
      this.one(`SELECT COUNT(*)::int AS n FROM speaking_reports WHERE center_id = :c AND done_at IS NULL`, { c }),
    ]);
    return {
      allowed: f.speaking, on: f.speaking_on, stats, reports: reports!.n,
      online: this.wire.online(c), ...this.engine.counts(c),
      rooms: [...this.engine.rooms.values()]
        .filter((r) => r.center === c)
        .map((r) => ({
          id: r.id, size: r.size, live: r.state === 'live',
          endsIn: r.state === 'live' ? Math.max(0, r.endsAt - Date.now()) : null,
          people: [...r.members.values()].map((m) => ({ id: m.person.id, name: m.person.name, photo: m.person.photo, branch: m.person.branch })),
        })),
    };
  }

  async toggle(req: any, body: any) {
    const c = this.assertAdmin(req);
    if (typeof body?.on !== 'boolean') throw new BadRequestException('on: true yoki false bo‘lishi kerak');
    if (!(await this.features.get(c)).speaking) throw new ForbiddenException('Bu bo‘limni avval superadmin ochishi kerak');
    await this.features.set(c, { speaking_on: body.on });
    if (!body.on) this.shut(c);
    return this.overview(req);
  }

  closeRoom(req: any, id: string) {
    const c = this.assertAdmin(req);
    const r = this.engine.rooms.get(id);
    if (!r || r.center !== c) throw new NotFoundException('Xona allaqachon yopilgan');
    this.engine.close(r, 'closed');
    return { ok: true };
  }

  async sessions(req: any, q: any) {
    const c = this.assertAdmin(req);
    const page = q.page ? int(q.page, 'page', 1, 100000) : 1;
    const limit = 20;
    const b = Number(req.branch_id) || null;
    const where = `s.center_id = :c ${b ? `AND EXISTS (SELECT 1 FROM speaking_session_people x JOIN students st ON st.id = x.student_id WHERE x.session_id = s.id AND st.branch_id = :b)` : ''}`;
    const [data, n] = await Promise.all([
      this.q(
        `SELECT s.id, s.size, s.started_at, s.ended_at,
                (SELECT COALESCE(json_agg(json_build_object('id', st.id, 'name', ${NAME('st')}, 'photo', st.photo, 'branch', br.name,
                          'seconds', EXTRACT(EPOCH FROM COALESCE(p.left_at, NOW()) - p.joined_at)::int) ORDER BY p.joined_at, st.id), '[]')
                   FROM speaking_session_people p JOIN students st ON st.id = p.student_id LEFT JOIN center_branches br ON br.id = st.branch_id
                  WHERE p.session_id = s.id) AS people
           FROM speaking_sessions s WHERE ${where} ORDER BY s.started_at DESC, s.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
        { c, b },
      ),
      this.one(`SELECT COUNT(*)::int AS n FROM speaking_sessions s WHERE ${where}`, { c, b }),
    ]);
    return { data, total: n!.n, page, pages: Math.max(1, Math.ceil(n!.n / limit)) };
  }

  reports(req: any, q: any) {
    const c = this.assertAdmin(req);
    return this.q(
      `SELECT r.id, r.reason, r.note, r.created_at, r.done_at, r.session_id,
              r.student_id, ${NAME('s')} AS student, s.photo AS student_photo, s.phone_number AS student_phone, COALESCE(p.blocked, FALSE) AS blocked,
              r.reporter_id, ${NAME('w')} AS reporter,
              (SELECT COUNT(*)::int FROM speaking_reports x WHERE x.student_id = r.student_id) AS total
         FROM speaking_reports r JOIN students s ON s.id = r.student_id JOIN students w ON w.id = r.reporter_id
         LEFT JOIN speaking_people p ON p.student_id = r.student_id
        WHERE r.center_id = :c ${q.all ? '' : 'AND r.done_at IS NULL'} ORDER BY r.done_at IS NOT NULL, r.created_at DESC LIMIT 200`,
      { c },
    );
  }

  async closeReport(req: any, id: number) {
    const c = this.assertAdmin(req);
    const r = await this.one(`UPDATE speaking_reports SET done_at = COALESCE(done_at, NOW()) WHERE id = :id AND center_id = :c RETURNING id`, { id, c });
    if (!r) throw new NotFoundException('Shikoyat topilmadi');
    return { ok: true };
  }

  async people(req: any, q: any) {
    const c = this.assertAdmin(req);
    const page = q.page ? int(q.page, 'page', 1, 100000) : 1;
    const limit = 20;
    const b = Number(req.branch_id) || null;
    const s = text(q.search, 60);
    const where = `p.center_id = :c ${b ? 'AND s.branch_id = :b' : ''} ${q.blocked ? 'AND p.blocked' : ''}
      ${s ? `AND (${NAME('s')} ILIKE :s OR s.phone_number ILIKE :s)` : ''}`;
    const params = { c, b, s: `%${s.replace(/[\\%_]/g, '\\$&')}%` };
    const [data, n] = await Promise.all([
      this.q(
        `SELECT s.id, ${NAME('s')} AS name, s.phone_number, s.photo, br.name AS branch, p.gender, p.blocked,
                COALESCE(t.talks, 0) AS talks, COALESCE(t.minutes, 0) AS minutes, t.last_at,
                (SELECT COUNT(*)::int FROM speaking_reports r WHERE r.student_id = s.id) AS reports
           FROM speaking_people p JOIN students s ON s.id = p.student_id LEFT JOIN center_branches br ON br.id = s.branch_id
           LEFT JOIN LATERAL (SELECT COUNT(*)::int AS talks, (SUM(EXTRACT(EPOCH FROM x.left_at - x.joined_at)) / 60)::int AS minutes, MAX(x.joined_at) AS last_at
                                FROM speaking_session_people x WHERE x.student_id = s.id) t ON TRUE
          WHERE ${where} ORDER BY t.last_at DESC NULLS LAST, s.id LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
        params,
      ),
      this.one(`SELECT COUNT(*)::int AS n FROM speaking_people p JOIN students s ON s.id = p.student_id WHERE ${where}`, params),
    ]);
    return { data, total: n!.n, page, pages: Math.max(1, Math.ceil(n!.n / limit)) };
  }

  async editPerson(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    const gender = body?.gender;
    const blocked = body?.blocked;
    if (gender !== undefined && !['male', 'female'].includes(gender)) throw new BadRequestException('Jins noto‘g‘ri');
    if (blocked !== undefined && typeof blocked !== 'boolean') throw new BadRequestException('blocked noto‘g‘ri');
    const r = await this.one(
      `UPDATE speaking_people SET gender = COALESCE(CAST(:gender AS VARCHAR), gender), blocked = COALESCE(CAST(:blocked AS BOOLEAN), blocked)
        WHERE student_id = :id AND center_id = :c RETURNING gender, blocked`,
      { id, c, gender: gender ?? null, blocked: blocked ?? null },
    );
    if (!r) throw new NotFoundException('O‘quvchi topilmadi');
    if (blocked) {
      this.engine.leave(id, 'blocked');
      this.wire.kick(c, 'blocked', id);
    } else if (gender) this.engine.leave(id, 'closed');
    return r;
  }
}
