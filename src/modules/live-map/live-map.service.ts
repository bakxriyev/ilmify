import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService } from '../../common/sql-service';

/**
 * Live map of a group. A student is on it only after switching it on themself; classmates of the
 * same group see them, nobody else. One row per student and only the latest point: no route is
 * kept, and switching it off erases the point at once.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS live_map_people (
  student_id BIGINT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  center_id BIGINT NOT NULL,
  sharing BOOLEAN NOT NULL DEFAULT FALSE,
  avatar VARCHAR(16) NOT NULL DEFAULT 'penguin',
  consent_at TIMESTAMPTZ,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  accuracy REAL,
  speed REAL,
  heading REAL,
  source VARCHAR(5),
  seen_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS live_map_people_seen ON live_map_people (seen_at) WHERE lat IS NOT NULL;
`;

export const AVATARS = ['penguin', 'snowman', 'bear', 'fox', 'bunny', 'cat'];

/** Silent for longer than this: shown as "was here", not as live. */
const ONLINE_S = 70;
/** A point older than this is no longer shown, and is erased. */
const KEEP_H = 12;
/** What teacher-attendance writes for a center nobody has placed on the map yet. */
const UNSET = { lat: 41.2995, lng: 69.2401 };

export function meters(aLat: number, aLng: number, bLat: number, bLng: number) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((bLat - aLat) * r) / 2) ** 2 +
    Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(((bLng - aLng) * r) / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const num = (v: any, min: number, max: number): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

@Injectable()
export class LiveMapService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('LiveMap');
  private sweptAt = 0;

  constructor(@InjectConnection() db: Sequelize) {
    super(db);
  }

  async onModuleInit() {
    try {
      await this.db.transaction(async (transaction) => {
        await this.db.query(`SELECT pg_advisory_xact_lock(hashtext('ilmify.live_map.schema'))`, { transaction });
        await this.db.query(SCHEMA, { transaction });
      });
      this.log.log('Live map schema ready');
    } catch (e: any) {
      this.log.error(`Live map schema failed: ${e?.message || e}`);
    }
  }

  private student(req: any) {
    const w = this.who(req);
    if (w.kind !== 'student' || !w.id) throw new ForbiddenException('Jonli xarita faqat o‘quvchilar uchun');
    return w;
  }

  private async state(id: number) {
    const r = await this.one(`SELECT sharing, avatar, consent_at FROM live_map_people WHERE student_id = :id`, { id });
    return { sharing: !!r?.sharing, avatar: r?.avatar || AVATARS[id % AVATARS.length], asked: !!r };
  }

  private async center(centerId: number) {
    const c = await this.one(
      `SELECT c.name, c.logo, l.latitude::float8 AS lat, l.longitude::float8 AS lng, l.radius, l.address
         FROM education_centers c LEFT JOIN teacher_attendance_locations l ON l.center_id = c.id
        WHERE c.id = :c`,
      { c: centerId },
    );
    if (!c) return null;
    const placed = c.lat !== null && !(c.lat === UNSET.lat && c.lng === UNSET.lng);
    return {
      name: c.name,
      logo: c.logo,
      address: placed ? c.address : null,
      lat: placed ? c.lat : null,
      lng: placed ? c.lng : null,
      // How close counts as "arrived": the center's own check-in circle, within reason.
      radius: Math.max(80, Math.min(300, Number(c.radius) || 100)),
    };
  }

  private groups(id: number, centerId: number) {
    return this.q(
      `SELECT DISTINCT g.id, g.name, b.name AS branch
         FROM group_students gs JOIN groups g ON g.id = gs.group_id
         LEFT JOIN center_branches b ON b.id = g.branch_id
        WHERE gs.student_id = :id AND gs.left_date IS NULL AND g.center_id = :c
        ORDER BY g.id`,
      { id, c: centerId },
    );
  }

  /** Everything the map opens with. */
  async open(req: any) {
    const { id, centerId } = this.student(req);
    const [me, center, groups, who] = await Promise.all([
      this.state(id),
      this.center(centerId),
      this.groups(id, centerId),
      this.one(`SELECT first_name, last_name, photo FROM students WHERE id = :id`, { id }),
    ]);
    return { me: { id, ...who, ...me }, center, groups, avatars: AVATARS };
  }

  me(req: any) {
    return this.state(this.student(req).id);
  }

  async update(req: any, body: any) {
    const { id, centerId } = this.student(req);
    const before = await this.state(id);
    const avatar = body?.avatar === undefined ? before.avatar : String(body.avatar);
    if (!AVATARS.includes(avatar)) throw new BadRequestException('Bunday avatar yo‘q');
    const sharing = body?.sharing === undefined ? before.sharing : body.sharing === true;
    await this.exec(
      `INSERT INTO live_map_people AS p (student_id, center_id, sharing, avatar, consent_at)
       VALUES (:id, :c, :sharing, :avatar, CASE WHEN :sharing THEN NOW() END)
       ON CONFLICT (student_id) DO UPDATE SET
         center_id = EXCLUDED.center_id, sharing = EXCLUDED.sharing, avatar = EXCLUDED.avatar,
         consent_at = CASE WHEN EXCLUDED.sharing AND NOT p.sharing THEN NOW() ELSE p.consent_at END,
         lat = CASE WHEN EXCLUDED.sharing THEN p.lat END, lng = CASE WHEN EXCLUDED.sharing THEN p.lng END,
         accuracy = CASE WHEN EXCLUDED.sharing THEN p.accuracy END, speed = CASE WHEN EXCLUDED.sharing THEN p.speed END,
         heading = CASE WHEN EXCLUDED.sharing THEN p.heading END, source = CASE WHEN EXCLUDED.sharing THEN p.source END,
         seen_at = CASE WHEN EXCLUDED.sharing THEN p.seen_at END`,
      { id, c: centerId, sharing, avatar },
    );
    return { sharing, avatar, asked: true };
  }

  /** The phone's or browser's latest point. Kept only while sharing is on. */
  async position(req: any, body: any) {
    const { id } = this.student(req);
    const lat = num(body?.lat, -90, 90);
    const lng = num(body?.lng, -180, 180);
    if (lat === null || lng === null) throw new BadRequestException('Joylashuv noto‘g‘ri');
    const accuracy = num(body?.accuracy, 0, 1_000_000) ?? 9999;
    const source = body?.source === 'app' ? 'app' : 'web';
    const prev = await this.one(
      `SELECT sharing, lat, lng, accuracy, source, EXTRACT(EPOCH FROM NOW() - seen_at)::float8 AS age
         FROM live_map_people WHERE student_id = :id`,
      { id },
    );
    if (!prev?.sharing) return { sharing: false };
    // A laptop guesses its place from the network: it must not pull a phone's exact point away.
    const known = prev.lat !== null && prev.age !== null;
    if (known && prev.age < 120 && prev.source !== source && accuracy > Math.max(100, prev.accuracy * 2)) return { sharing: true, kept: true };

    // m/s from the device; a device that does not measure it gets it from the last two points.
    let speed = num(body?.speed, 0, 90);
    if (speed === null && known && prev.source === source && prev.age >= 2 && prev.age <= 60 && accuracy <= 60 && prev.accuracy <= 60) {
      const d = meters(prev.lat, prev.lng, lat, lng);
      if (d > (accuracy + prev.accuracy) / 2) speed = Math.min(60, d / prev.age);
    }
    await this.exec(
      `UPDATE live_map_people SET lat = :lat, lng = :lng, accuracy = :accuracy, speed = :speed, heading = :heading,
              source = :source, seen_at = NOW() WHERE student_id = :id AND sharing`,
      { id, lat, lng, accuracy, speed: speed ?? 0, heading: num(body?.heading, 0, 360), source },
    );
    return { sharing: true };
  }

  /** Classmates who chose to be seen. The others are only counted, never named. */
  async group(req: any, groupId: number) {
    const { id, centerId } = this.student(req);
    const mine = await this.one(
      `SELECT 1 AS ok FROM group_students gs JOIN groups g ON g.id = gs.group_id
        WHERE gs.group_id = :g AND gs.student_id = :id AND gs.left_date IS NULL AND g.center_id = :c`,
      { g: groupId, id, c: centerId },
    );
    if (!mine) throw new NotFoundException('Guruh topilmadi');
    void this.sweep();
    const [people, total, me] = await Promise.all([
      this.q(
        `SELECT s.id, s.first_name, s.last_name, s.photo, p.avatar, p.lat, p.lng, p.accuracy, p.heading,
                ROUND(EXTRACT(EPOCH FROM NOW() - p.seen_at))::int AS age,
                CASE WHEN p.seen_at > NOW() - INTERVAL '35 seconds' THEN ROUND((p.speed * 3.6)::numeric, 1)::float8 ELSE 0 END AS kmh
           FROM live_map_people p JOIN students s ON s.id = p.student_id
          WHERE p.sharing AND p.lat IS NOT NULL AND p.seen_at > NOW() - INTERVAL '${KEEP_H} hours'
            AND EXISTS (SELECT 1 FROM group_students gs WHERE gs.student_id = p.student_id AND gs.group_id = :g AND gs.left_date IS NULL)
          ORDER BY s.id`,
        { g: groupId },
      ),
      this.one(`SELECT COUNT(DISTINCT student_id)::int AS n FROM group_students WHERE group_id = :g AND left_date IS NULL`, { g: groupId }),
      this.state(id),
    ]);
    return {
      sharing: me.sharing,
      total: total?.n ?? 0,
      people: people.map((p) => ({ ...p, id: Number(p.id), online: p.age <= ONLINE_S })),
    };
  }

  private async sweep() {
    if (Date.now() - this.sweptAt < 10 * 60_000) return;
    this.sweptAt = Date.now();
    await this.exec(
      `UPDATE live_map_people SET lat = NULL, lng = NULL, accuracy = NULL, speed = NULL, heading = NULL, source = NULL, seen_at = NULL
        WHERE lat IS NOT NULL AND seen_at < NOW() - INTERVAL '${KEEP_H} hours'`,
    ).catch((e) => this.log.warn(`sweep: ${e?.message || e}`));
  }
}
