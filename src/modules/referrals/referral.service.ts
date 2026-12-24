import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectConnection } from '@nestjs/sequelize';
import { randomInt } from 'crypto';
import { Transaction } from 'sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService, int, text } from '../../common/sql-service';
import { scopedBranchId } from '../../common/tenant-context';
import { CacheService } from '../../services/cache.service';
import { CoinsService } from '../coins/coins.service';
import { FeaturesService } from '../features/features.service';
import { NoticeService } from '../push/notice.service';

/*
 * A referral outlives what it points at: deleting the lead or the student only closes it, so a friend
 * who did not come stays on the list of the student who brought them.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS referral_settings (
  center_id BIGINT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  reward_type VARCHAR(8) NOT NULL DEFAULT 'discount',
  percent SMALLINT NOT NULL DEFAULT 10,
  months SMALLINT NOT NULL DEFAULT 1,
  max_percent SMALLINT NOT NULL DEFAULT 50,
  coins INTEGER NOT NULL DEFAULT 100,
  gift VARCHAR(120),
  note VARCHAR(300),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS referral_codes (
  student_id BIGINT PRIMARY KEY,
  center_id BIGINT NOT NULL,
  code VARCHAR(12) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS referrals (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  referrer_id BIGINT NOT NULL,
  lead_id BIGINT,
  student_id BIGINT,
  student_floor BIGINT NOT NULL DEFAULT 0,
  member_floor BIGINT NOT NULL DEFAULT 0,
  first_name VARCHAR(120) NOT NULL,
  last_name VARCHAR(120),
  phone VARCHAR(30),
  via VARCHAR(5) NOT NULL DEFAULT 'link',
  stage VARCHAR(10) NOT NULL DEFAULT 'new',
  reason VARCHAR(500),
  group_name VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  stage_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trial_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  reward_type VARCHAR(8),
  reward_percent SMALLINT,
  reward_months SMALLINT,
  reward_coins INTEGER,
  reward_gift VARCHAR(120),
  reward_state VARCHAR(9),
  reward_at TIMESTAMPTZ,
  reward_round SMALLINT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS referrals_lead ON referrals (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS referrals_referrer ON referrals (referrer_id);
CREATE INDEX IF NOT EXISTS referrals_student ON referrals (student_id) WHERE student_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS referrals_center ON referrals (center_id, stage);
CREATE TABLE IF NOT EXISTS referral_discounts (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  referral_id BIGINT NOT NULL REFERENCES referrals(id) ON DELETE CASCADE,
  student_id BIGINT NOT NULL,
  year SMALLINT NOT NULL,
  month SMALLINT NOT NULL,
  percent SMALLINT NOT NULL CHECK (percent BETWEEN 1 AND 100),
  UNIQUE (referral_id, year, month)
);
CREATE INDEX IF NOT EXISTS referral_discounts_student ON referral_discounts (student_id, year, month);
CREATE INDEX IF NOT EXISTS referral_discounts_month ON referral_discounts (center_id, year, month);
`;

export type Stage = 'new' | 'contacted' | 'trial' | 'studying' | 'left' | 'declined';
export type RewardType = 'discount' | 'coins' | 'gift';
export const STAGES: Stage[] = ['new', 'contacted', 'trial', 'studying', 'left', 'declined'];
const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const NOW_TZ = `(NOW() AT TIME ZONE 'Asia/Tashkent')`;
const CODE_RE = /^[A-Z0-9]{4,12}$/;
/** The last nine digits: phones are stored in several shapes. */
const DIGITS = (col: string) => `RIGHT(regexp_replace(COALESCE(${col}, ''), '\\D', '', 'g'), 9)`;
const SAME = (a: string, b: string) => `LOWER(TRIM(${a}.first_name)) = LOWER(TRIM(${b}.first_name))`;
const nine = (v: unknown) => String(v ?? '').replace(/\D/g, '').slice(-9);
const full = (r: { first_name?: string; last_name?: string }) => [r.first_name, r.last_name].filter((x) => x && x !== '-').join(' ');
const money = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

export interface Reward { type: RewardType; percent: number; months: number; coins: number; gift: string | null }
export interface Settings extends Reward { enabled: boolean; max_percent: number; note: string | null }

@Injectable()
export class ReferralService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('Referrals');
  private ticking = false;

  constructor(
    @InjectConnection() db: Sequelize,
    private readonly coins: CoinsService,
    private readonly features: FeaturesService,
    private readonly notices: NoticeService,
    private readonly cache: CacheService,
  ) {
    super(db);
  }

  async onModuleInit() {
    try {
      await this.db.transaction(async (transaction) => {
        await this.db.query(`SELECT pg_advisory_xact_lock(hashtext('ilmify.referrals.schema'))`, { transaction });
        await this.db.query(SCHEMA, { transaction });
      });
    } catch (e: any) {
      this.log.error(`schema: ${e?.message || e}`);
    }
  }

  /* -------------------------------------------------------------- settings */

  async settings(center: number, t?: Transaction): Promise<Settings> {
    const r = await this.one(`SELECT * FROM referral_settings WHERE center_id = :c`, { c: center }, t);
    return r
      ? { enabled: r.enabled, type: r.reward_type, percent: Number(r.percent), months: Number(r.months), max_percent: Number(r.max_percent), coins: Number(r.coins), gift: r.gift, note: r.note }
      : { enabled: false, type: 'discount', percent: 10, months: 1, max_percent: 50, coins: 100, gift: null, note: null };
  }

  private async rewardIn(center: number, body: any, old: Reward): Promise<Reward> {
    const type = (body?.type ?? old.type) as RewardType;
    if (!['discount', 'coins', 'gift'].includes(type)) throw new BadRequestException('Mukofot turi noto‘g‘ri');
    const r: Reward = {
      type,
      percent: body?.percent === undefined ? old.percent : int(body.percent, 'Skidka foizi', 1, 100),
      months: body?.months === undefined ? old.months : int(body.months, 'Oylar soni', 1, 12),
      coins: body?.coins === undefined ? old.coins : int(body.coins, 'Coin', 1, 1_000_000),
      gift: body?.gift === undefined ? old.gift : text(body.gift, 120) || null,
    };
    if (type === 'gift' && !r.gift) throw new BadRequestException('Sovg‘a nomini yozing');
    if (type === 'coins' && !(await this.features.get(center)).coins) throw new BadRequestException('Markazda coin tizimi yoqilmagan');
    return r;
  }

  async save(req: any, body: any) {
    const c = this.assertAdmin(req);
    const old = await this.settings(c);
    const r = await this.rewardIn(c, body, old);
    const enabled = body?.enabled === undefined ? old.enabled : !!body.enabled;
    const max = body?.max_percent === undefined ? old.max_percent : int(body.max_percent, 'Bir oydagi eng ko‘p skidka', 1, 100);
    if (r.type === 'discount' && max < r.percent) throw new BadRequestException('Bir oydagi eng ko‘p skidka bitta do‘st uchun beriladigan foizdan kam bo‘lmasin');
    const note = body?.note === undefined ? old.note : text(body.note, 300) || null;
    await this.exec(
      `INSERT INTO referral_settings (center_id, enabled, reward_type, percent, months, max_percent, coins, gift, note)
       VALUES (:c, :enabled, :type, :percent, :months, :max, :coins, :gift, :note)
       ON CONFLICT (center_id) DO UPDATE SET enabled = EXCLUDED.enabled, reward_type = EXCLUDED.reward_type, percent = EXCLUDED.percent, months = EXCLUDED.months,
         max_percent = EXCLUDED.max_percent, coins = EXCLUDED.coins, gift = EXCLUDED.gift, note = EXCLUDED.note, updated_at = NOW()`,
      { c, enabled, ...r, max, note },
    );
    return this.overview(req);
  }

  private rewardText(r: Reward) {
    if (r.type === 'discount') return `oylik to‘lovdan ${r.percent}% skidka${r.months > 1 ? `, ${r.months} oy` : ''}`;
    return r.type === 'coins' ? `${money(r.coins)} coin` : r.gift || 'sovg‘a';
  }

  /* ------------------------------------------------------------- code, link */

  private async codeOf(center: number, student: number): Promise<string> {
    const have = await this.one(`SELECT code FROM referral_codes WHERE student_id = :s`, { s: student });
    if (have) return have.code;
    for (let i = 0; i < 8; i++) {
      const code = Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
      await this.exec(`INSERT INTO referral_codes (student_id, center_id, code) VALUES (:s, :c, :code) ON CONFLICT DO NOTHING`, { s: student, c: center, code });
      const row = await this.one(`SELECT code FROM referral_codes WHERE student_id = :s`, { s: student });
      if (row) return row.code;
    }
    throw new BadRequestException('Havola yaratilmadi. Qayta urinib ko‘ring');
  }

  private async linkOf(center: number, code: string) {
    const c = await this.one(`SELECT public_lead_token::text AS token FROM education_centers WHERE id = :c`, { c: center });
    const site = (process.env.STUDENT_WEB_URL || 'https://www.ilmify-edu.uz').replace(/\/+$/, '');
    return c?.token ? `${site}/apply/${c.token}?ref=${code}` : null;
  }

  /** Who a code belongs to, while the center has the system on. */
  async byCode(center: number, raw: unknown) {
    const code = String(raw ?? '').trim().toUpperCase();
    if (!CODE_RE.test(code) || !(await this.settings(center)).enabled) return null;
    const s = await this.one(
      `SELECT s.id::int AS id, s.first_name, s.last_name, s.phone_number FROM referral_codes k JOIN students s ON s.id = k.student_id
        WHERE k.code = :code AND k.center_id = :c AND s.center_id = :c`,
      { code, c: center },
    );
    return s ?? null;
  }

  /* ------------------------------------------------------------- new ones */

  /** After a lead came in with a code. Quietly does nothing when it does not count. */
  async fromLead(center: number, rawCode: unknown, leadId: number) {
    try {
      const by = await this.byCode(center, rawCode);
      if (by) await this.add(center, by.id, { lead: leadId }, 'link', false);
    } catch (e: any) {
      this.log.warn(`lead ${leadId}: ${e?.message || e}`);
    }
  }

  private async add(center: number, referrer: number, friend: { lead?: number; student?: number }, via: 'link' | 'admin', strict: boolean, instead?: number) {
    const no = (m: string) => {
      if (strict) throw new BadRequestException(m);
      return null;
    };
    const who = await this.one(`SELECT id::int AS id, first_name, last_name, phone_number FROM students WHERE id = :s AND center_id = :c`, { s: referrer, c: center });
    if (!who) return no('Taklif qilgan o‘quvchi topilmadi');
    const f = friend.lead
      ? await this.one(`SELECT id::int AS lead_id, student_id::int AS student_id, first_name, last_name, phone_number FROM leads WHERE id = :id AND center_id = :c`, { id: friend.lead, c: center })
      : await this.one(`SELECT NULL::int AS lead_id, id::int AS student_id, first_name, last_name, phone_number FROM students WHERE id = :id AND center_id = :c`, { id: friend.student, c: center });
    if (!f) return no('Do‘sti topilmadi');
    if (f.student_id === referrer) return no('O‘quvchi o‘zini o‘zi taklif qila olmaydi');
    const phone = nine(f.phone_number);
    const same = (n: any) => String(n ?? '').trim().toLowerCase() === String(f.first_name).trim().toLowerCase();
    // One's own number under another name is still oneself; a parent's phone may stand for two children.
    if (!strict && phone.length === 9 && phone === nine(who.phone_number) && same(who.first_name)) return null;
    if (!strict && phone.length === 9) {
      const old = await this.q(`SELECT first_name FROM students s WHERE s.center_id = :c AND ${DIGITS('s.phone_number')} = :p`, { c: center, p: phone });
      if (old.some((s) => same(s.first_name))) return null;
    }
    const added = await this.db.transaction(async (t) => {
      await this.db.query(`SELECT pg_advisory_xact_lock(hashtext(:k))`, { replacements: { k: `referrals:${center}` }, transaction: t });
      if (instead) {
        // The same person, brought by someone else: the lead they came from stays with them.
        const old = await this.mine(center, instead, t);
        if (!(f.student_id && Number(old.student_id) === f.student_id) && !(f.lead_id && Number(old.lead_id) === f.lead_id)) return no('Taklif topilmadi. Sahifani yangilang');
        f.lead_id = f.lead_id ?? (old.lead_id && Number(old.lead_id));
        await this.drop(center, old, t);
      }
      const dup = await this.one(
        `SELECT r.id::int AS id, r.referrer_id::int AS referrer_id FROM referrals r WHERE r.center_id = :c
            AND ((CAST(:lead AS BIGINT) IS NOT NULL AND r.lead_id = :lead) OR (CAST(:st AS BIGINT) IS NOT NULL AND r.student_id = :st)
              OR (r.stage <> 'declined' AND :p <> '' AND ${DIGITS('r.phone')} = :p AND LOWER(r.first_name) = LOWER(:fn))) LIMIT 1`,
        { c: center, lead: f.lead_id, st: f.student_id, p: phone.length === 9 ? phone : '', fn: f.first_name },
        t,
      );
      if (dup) return no(dup.referrer_id === referrer ? 'Bu taklif allaqachon yozilgan' : 'Bu odamni boshqa o‘quvchi taklif qilgan');
      // A link counts what happens after it; an admin may write down someone who already studies.
      const top = via === 'admin' ? { s: 0, m: 0 } : (await this.one(`SELECT (SELECT COALESCE(MAX(id), 0) FROM students) AS s, (SELECT COALESCE(MAX(id), 0) FROM group_students) AS m`, {}, t))!;
      return this.one(
        `INSERT INTO referrals (center_id, referrer_id, lead_id, student_id, student_floor, member_floor, first_name, last_name, phone, via)
         VALUES (:c, :by, :lead, :st, :floor, :member, :fn, :ln, :ph, :via) RETURNING id::int AS id`,
        { c: center, by: referrer, lead: f.lead_id, st: f.student_id, floor: top.s, member: top.m, fn: f.first_name, ln: f.last_name && f.last_name !== '-' ? f.last_name : null, ph: f.phone_number, via },
        t,
      );
    });
    if (!added) return null;
    if (via === 'link') {
      await this.notices.send('student', center, [{ id: referrer, title: 'Do‘stingiz ariza qoldirdi', text: `${full(f)} sizning havolangiz orqali yozildi. O‘qishni boshlasa, sizga mukofot beriladi.` }], '/referral');
    }
    await this.sync(center);
    return added;
  }

  /* ------------------------------------------------------- following a friend */

  /** Where each friend is now, read from the leads, trials and groups themselves. */
  private stageSql = `
    WITH x AS (
      SELECT r.*, l.id AS live_lead, l.status::text AS lead_status, l.notes AS lead_notes,
             -- the same friend came again through someone else after this one was refused
             EXISTS (SELECT 1 FROM referrals n WHERE n.center_id = r.center_id AND n.id > r.id AND r.started_at IS NULL
                AND (n.student_id = r.student_id OR (${DIGITS('n.phone')} = ${DIGITS('r.phone')} AND ${DIGITS('r.phone')} <> '' AND ${SAME('n', 'r')}))) AS superseded,
             -- added to the students by hand: known by the phone, and by the name when the phone is shared
             COALESCE(r.student_id, l.student_id,
               (SELECT s.id FROM students s WHERE s.center_id = r.center_id AND s.id > r.student_floor AND s.id <> r.referrer_id
                   AND LENGTH(${DIGITS('r.phone')}) = 9 AND ${DIGITS('s.phone_number')} = ${DIGITS('r.phone')}
                   AND (${SAME('s', 'r')} OR (r.student_floor > 0 AND NOT EXISTS (
                     SELECT 1 FROM referrals o WHERE o.center_id = r.center_id AND o.id <> r.id AND ${DIGITS('o.phone')} = ${DIGITS('r.phone')})))
                 ORDER BY ${SAME('s', 'r')} DESC, s.id LIMIT 1)) AS sid
        FROM referrals r LEFT JOIN leads l ON l.id = r.lead_id AND l.center_id = r.center_id
       WHERE r.center_id = :c
    ), y AS (
      SELECT x.*, m.member, m.was_member, m.trial, m.last_note, m.last_refused, m.group_now, m.trial_group,
             EXISTS (SELECT 1 FROM students s WHERE s.id = x.sid) AS alive
        FROM x LEFT JOIN LATERAL (
          SELECT BOOL_OR(NOT COALESCE(gs.is_trial, FALSE) AND gs.left_date IS NULL) AS member,
                 BOOL_OR(NOT COALESCE(gs.is_trial, FALSE)) AS was_member,
                 BOOL_OR(gs.is_trial AND gs.left_date IS NULL) AS trial,
                 (ARRAY_AGG(gs.trial_note ORDER BY gs.id DESC) FILTER (WHERE gs.is_trial))[1] AS last_note,
                 BOOL_OR(gs.is_trial AND gs.left_date IS NOT NULL) AS last_refused,
                 MAX(g.name) FILTER (WHERE NOT COALESCE(gs.is_trial, FALSE) AND gs.left_date IS NULL) AS group_now,
                 MAX(g.name) FILTER (WHERE gs.is_trial AND gs.left_date IS NULL) AS trial_group
            FROM group_students gs JOIN groups g ON g.id = gs.group_id AND g.center_id = x.center_id WHERE gs.student_id = x.sid AND gs.id > x.member_floor
        ) m ON TRUE
    ), z AS (
      SELECT y.*, CASE
          WHEN superseded THEN 'declined'
          WHEN member AND alive THEN 'studying'
          -- the word "enrolled" on a lead earns nothing by itself; it only keeps what an earlier group earned
          WHEN lead_status = 'enrolled' AND sid IS NULL AND started_at IS NOT NULL THEN 'studying'
          WHEN was_member OR started_at IS NOT NULL THEN 'left'
          WHEN lead_status IN ('not_interested', 'archived') THEN 'declined'
          WHEN trial AND alive THEN 'trial'
          WHEN last_refused THEN 'declined'
          WHEN live_lead IS NULL AND (sid IS NULL OR NOT alive) THEN 'declined'
          WHEN lead_status IN ('contacted', 'interested', 'trial_registered', 'enrolled') OR sid IS NOT NULL THEN 'contacted'
          ELSE 'new' END AS now_stage,
        CASE
          WHEN lead_status IN ('not_interested', 'archived') THEN COALESCE(NULLIF(TRIM(lead_notes), ''), 'Lid: qiziqmagan')
          WHEN last_refused THEN last_note
          WHEN live_lead IS NULL THEN 'Lid o‘chirilgan' END AS why
        FROM y
    )
    SELECT id::int AS id, referrer_id::int AS referrer_id, lead_id::int AS lead_id, first_name, last_name, stage, now_stage, sid::int AS sid, student_id::int AS student_id,
           LEFT(why, 500) AS why, COALESCE(group_now, trial_group, group_name) AS now_group, started_at, reward_state, reward_round::int AS reward_round
      FROM z WHERE stage <> now_stage OR student_id IS DISTINCT FROM sid OR (group_now IS NOT NULL AND group_name IS DISTINCT FROM group_now)
              OR (now_stage = 'studying' AND started_at IS NULL)`;

  /** Brings the stages of a center up to date, gives the rewards that became due and tells the students. */
  async sync(center: number) {
    const say: { id: number; title: string; text: string }[] = [];
    let money = false;
    await this.db.transaction(async (t) => {
      const s = await this.settings(center, t);
      if (!s.enabled) return;
      await this.db.query(`SELECT pg_advisory_xact_lock(hashtext(:k))`, { replacements: { k: `referrals:${center}` }, transaction: t });
      for (const r of await this.q(this.stageSql, { c: center }, t)) {
        const stage = r.now_stage as Stage;
        const begins = stage === 'studying' && !r.started_at;
        await this.exec(
          `UPDATE referrals SET stage = :st, student_id = COALESCE(:sid, student_id), group_name = :g, reason = :why,
                  stage_at = CASE WHEN stage <> :st THEN NOW() ELSE stage_at END,
                  trial_at = CASE WHEN :st = 'trial' THEN COALESCE(trial_at, NOW()) ELSE trial_at END,
                  started_at = CASE WHEN :st = 'studying' THEN COALESCE(started_at, NOW()) ELSE started_at END
            WHERE id = :id`,
          { id: r.id, st: stage, sid: r.sid, g: r.now_group, why: stage === 'declined' ? r.why : null },
          t,
        );
        if (stage === 'studying' && r.lead_id) await this.exec(`UPDATE leads SET status = 'enrolled' WHERE id = :l AND status <> 'enrolled'`, { l: r.lead_id }, t);
        const friend = full(r);
        if (begins && !r.reward_state) {
          const got = await this.grant(center, r.id, r.referrer_id, friend, s, s.max_percent, r.reward_round, t);
          money ||= s.type === 'discount';
          say.push({ id: r.referrer_id, title: `${friend} o‘qishni boshladi`, text: `Do‘stingizni olib kelganingiz uchun mukofot: ${got}.` });
        } else if (stage !== r.stage && stage === 'trial') {
          say.push({ id: r.referrer_id, title: 'Do‘stingiz sinov darsiga yozildi', text: `${friend}${r.now_group ? `, ${r.now_group}` : ''}. O‘qishni boshlasa, sizga mukofot beriladi.` });
        } else if (stage !== r.stage && stage === 'declined') {
          say.push({ id: r.referrer_id, title: 'Do‘stingiz o‘qishni boshlamadi', text: `${friend} bu safar kelmadi. U ro‘yxatingizda ko‘rinib turadi.` });
        }
      }
    });
    if (money) this.cache.del(`cache:${center}:/payments`);
    await this.notices.send('student', center, say, '/referral');
  }

  /** Called where a lead, a trial or a membership changed: the change itself never waits for it or fails with it. */
  touch(center: unknown) {
    const c = Number(center) || 0;
    if (c) void this.sync(c).catch((e) => this.log.warn(`sync ${c}: ${e?.message || e}`));
  }

  /** Whatever no call told us about (group changes from other screens) is caught within a minute. */
  @Cron('*/1 * * * *')
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const { c } of await this.q(`SELECT center_id::int AS c FROM referral_settings WHERE enabled`)) await this.sync(c).catch((e) => this.log.warn(`sync ${c}: ${e?.message || e}`));
    } catch (e: any) {
      this.log.warn(`tick: ${e?.message || e}`);
    } finally {
      this.ticking = false;
    }
  }

  /* --------------------------------------------------------------- rewards */

  private async grant(center: number, id: number, referrer: number, friend: string, r: Reward, max: number, round: number, t: Transaction): Promise<string> {
    await this.exec(
      `UPDATE referrals SET reward_type = :type, reward_percent = :percent, reward_months = :months, reward_coins = :coins, reward_gift = :gift, reward_state = :state, reward_at = NOW() WHERE id = :id`,
      {
        id, type: r.type, state: r.type === 'gift' ? 'pending' : 'given',
        percent: r.type === 'discount' ? r.percent : null, months: r.type === 'discount' ? r.months : null,
        coins: r.type === 'coins' ? r.coins : null, gift: r.type === 'gift' ? r.gift : null,
      },
      t,
    );
    if (r.type === 'coins') {
      await this.coins.award({ centerId: center, studentId: referrer, delta: r.coins, reason: `Referal: ${friend}`, refType: 'referral', refId: `${id}.${round}` }, t);
      return this.rewardText(r);
    }
    if (r.type === 'gift') return `${r.gift}. Uni o‘quv markazidan olasiz`;
    const months = await this.discountMonths(referrer, r, Math.max(max, r.percent), t);
    for (const m of months) {
      await this.exec(
        `INSERT INTO referral_discounts (center_id, referral_id, student_id, year, month, percent) VALUES (:c, :r, :s, :y, :m, :p) ON CONFLICT (referral_id, year, month) DO UPDATE SET percent = EXCLUDED.percent`,
        { c: center, r: id, s: referrer, y: m.year, m: m.month, p: r.percent },
        t,
      );
    }
    return `${months.map((m) => MONTHS[m.month - 1]).join(', ')} oyi to‘lovidan ${r.percent}% skidka`;
  }

  /** The first months with room: from this one, or the next when this month is already paid. */
  private async discountMonths(student: number, r: Reward, max: number, t: Transaction) {
    const now = new Date();
    const out: { year: number; month: number }[] = [];
    const paid = await this.one(
      `SELECT 1 AS ok FROM payments WHERE student_id = :s AND year = :y AND month = :m AND cancelled_at IS NULL AND status IN ('paid', 'partial') LIMIT 1`,
      { s: student, y: now.getFullYear(), m: now.getMonth() + 1 },
      t,
    );
    const taken = new Map<string, number>(
      (await this.q(`SELECT year, month, SUM(percent)::int AS p FROM referral_discounts WHERE student_id = :s GROUP BY year, month`, { s: student }, t)).map((x) => [`${x.year}-${x.month}`, x.p] as [string, number]),
    );
    for (let i = paid ? 1 : 0; out.length < r.months && i < 120; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const m = { year: d.getFullYear(), month: d.getMonth() + 1 };
      if ((taken.get(`${m.year}-${m.month}`) || 0) + r.percent <= max) out.push(m);
    }
    return out;
  }

  /** Takes a reward back: coins return, the discount leaves the months nobody has paid for yet. */
  private async revoke(center: number, r: any, t: Transaction) {
    if (!r.reward_state || r.reward_state === 'cancelled') return;
    if (r.reward_type === 'coins') {
      await this.coins.award({ centerId: center, studentId: r.referrer_id, delta: -Number(r.reward_coins), reason: `Referal mukofoti bekor qilindi: ${full(r)}`, refType: 'referral_undo', refId: `${r.id}.${r.reward_round}` }, t);
    }
    await this.exec(
      `DELETE FROM referral_discounts d WHERE d.referral_id = :id AND NOT EXISTS (
         SELECT 1 FROM payments p WHERE p.student_id = d.student_id AND p.year = d.year AND p.month = d.month AND p.cancelled_at IS NULL AND p.status IN ('paid', 'partial'))
         AND (d.year, d.month) >= (EXTRACT(YEAR FROM ${NOW_TZ})::int, EXTRACT(MONTH FROM ${NOW_TZ})::int)`,
      { id: r.id },
      t,
    );
    await this.exec(`UPDATE referrals SET reward_state = 'cancelled', reward_round = reward_round + 1 WHERE id = :id`, { id: r.id }, t);
  }

  private async mine(center: number, id: number, t: Transaction) {
    await this.db.query(`SELECT pg_advisory_xact_lock(hashtext(:k))`, { replacements: { k: `referrals:${center}` }, transaction: t });
    const r = await this.one(`SELECT *, id::int AS id, referrer_id::int AS referrer_id, reward_round::int AS reward_round FROM referrals WHERE id = :id AND center_id = :c`, { id, c: center }, t);
    if (!r) throw new NotFoundException('Taklif topilmadi');
    return r;
  }

  /** Another reward for this friend, or one for a friend who had none. */
  async setReward(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    const s = await this.settings(c);
    const reward = await this.rewardIn(c, body, s);
    let told: { id: number; title: string; text: string } | null = null;
    await this.db.transaction(async (t) => {
      const r = await this.mine(c, id, t);
      if (!r.started_at) throw new BadRequestException('Mukofot do‘sti o‘qishni boshlagandan keyin beriladi');
      await this.revoke(c, r, t);
      const round = r.reward_state && r.reward_state !== 'cancelled' ? r.reward_round + 1 : r.reward_round;
      const got = await this.grant(c, r.id, r.referrer_id, full(r), reward, s.max_percent, round, t);
      told = { id: r.referrer_id, title: 'Referal mukofotingiz', text: `${full(r)} uchun: ${got}.` };
    });
    this.cache.del(`cache:${c}:/payments`);
    if (told) await this.notices.send('student', c, [told], '/referral');
    return this.overview(req);
  }

  async cancelReward(req: any, id: number) {
    const c = this.assertAdmin(req);
    await this.db.transaction(async (t) => this.revoke(c, await this.mine(c, id, t), t));
    this.cache.del(`cache:${c}:/payments`);
    return this.overview(req);
  }

  /** The gift was handed over. */
  async handOver(req: any, id: number) {
    const c = this.assertAdmin(req);
    const r = await this.one(
      `UPDATE referrals SET reward_state = 'given', reward_at = NOW() WHERE id = :id AND center_id = :c AND reward_type = 'gift' AND reward_state = 'pending' RETURNING referrer_id::int AS referrer_id, reward_gift`,
      { id, c },
    );
    if (!r) throw new BadRequestException('Topshirilmagan sovg‘a topilmadi');
    await this.notices.send('student', c, [{ id: r.referrer_id, title: 'Sovg‘angiz topshirildi', text: `${r.reward_gift}. Do‘stlaringizni taklif qilishda davom eting!` }], '/referral');
    return this.overview(req);
  }

  /* --------------------------------------------------------------- student */

  private shape(r: any, staff: boolean) {
    return {
      id: Number(r.id),
      name: full(r),
      stage: r.stage as Stage,
      group: r.group_name || null,
      created_at: r.created_at,
      stage_at: r.stage_at,
      trial_at: r.trial_at,
      started_at: r.started_at,
      reward: r.reward_state
        ? {
            type: r.reward_type as RewardType, state: r.reward_state as 'given' | 'pending' | 'cancelled',
            percent: r.reward_percent && Number(r.reward_percent), months: r.reward_months && Number(r.reward_months), coins: r.reward_coins && Number(r.reward_coins),
            gift: r.reward_gift, at: r.reward_at,
            when: (r.discount_months as { year: number; month: number }[] | null) || [],
          }
        : null,
      // Why a friend was refused, and their phone, are for the center only.
      ...(staff ? { phone: r.phone, reason: r.reason || null, via: r.via, lead_id: r.lead_id && Number(r.lead_id), student_id: r.student_id && Number(r.student_id) } : {}),
    };
  }

  private listSql(where: string, tail = '') {
    return `SELECT r.*, s.first_name AS by_first, s.last_name AS by_last, s.photo AS by_photo, s.phone_number AS by_phone,
                   (SELECT json_agg(json_build_object('year', d.year, 'month', d.month) ORDER BY d.year, d.month) FROM referral_discounts d WHERE d.referral_id = r.id) AS discount_months
              FROM referrals r LEFT JOIN students s ON s.id = r.referrer_id WHERE ${where} ORDER BY r.created_at DESC, r.id DESC ${tail}`;
  }

  private async ofStudent(center: number, student: number, staff: boolean) {
    const [rows, code, discounts] = await Promise.all([
      this.q(this.listSql(`r.center_id = :c AND r.referrer_id = :s`, 'LIMIT 300'), { c: center, s: student }),
      this.codeOf(center, student),
      this.q(
        `SELECT year::int AS year, month::int AS month, LEAST(100, SUM(percent))::int AS percent FROM referral_discounts WHERE student_id = :s
            AND (year, month) >= (EXTRACT(YEAR FROM ${NOW_TZ})::int, EXTRACT(MONTH FROM ${NOW_TZ})::int) GROUP BY year, month ORDER BY year, month`,
        { s: student },
      ),
    ]);
    const items = rows.map((r) => this.shape(r, staff));
    return {
      code,
      link: await this.linkOf(center, code),
      items,
      discounts,
      stats: {
        total: items.length,
        waiting: items.filter((x) => x.stage === 'new' || x.stage === 'contacted').length,
        trial: items.filter((x) => x.stage === 'trial').length,
        started: items.filter((x) => x.started_at).length,
        declined: items.filter((x) => x.stage === 'declined').length,
        coins: items.reduce((n, x) => n + (x.reward?.type === 'coins' && x.reward.state === 'given' ? Number(x.reward.coins) : 0), 0),
      },
    };
  }

  async me(req: any) {
    const { kind, id, centerId } = this.who(req);
    if (kind !== 'student' || !centerId) throw new ForbiddenException('Faqat o‘quvchilar uchun');
    const s = await this.settings(centerId);
    if (!s.enabled) return { enabled: false };
    const reward = { type: s.type, percent: s.percent, months: s.months, coins: s.coins, gift: s.gift, note: s.note, max_percent: s.max_percent };
    return { enabled: true, reward, ...(await this.ofStudent(centerId, id, false)) };
  }

  /* ----------------------------------------------------------------- admin */

  private withBy(r: any) {
    return { ...this.shape(r, true), referrer: { id: Number(r.referrer_id), name: full({ first_name: r.by_first, last_name: r.by_last }) || 'O‘chirilgan o‘quvchi', photo: r.by_photo || null, phone: r.by_phone || null } };
  }

  async overview(req: any) {
    const c = this.assertAdmin(req);
    const [settings, rows, top, f] = await Promise.all([
      this.settings(c),
      this.q(this.listSql(`r.center_id = :c AND (CAST(:b AS BIGINT) IS NULL OR s.branch_id IS NULL OR s.branch_id = :b)`, 'LIMIT 1000'), { c, b: scopedBranchId() ?? null }),
      this.q(
        `SELECT r.referrer_id::int AS id, s.first_name, s.last_name, s.photo, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE r.started_at IS NOT NULL)::int AS started
           FROM referrals r JOIN students s ON s.id = r.referrer_id WHERE r.center_id = :c GROUP BY r.referrer_id, s.id ORDER BY started DESC, total DESC, r.referrer_id LIMIT 5`,
        { c },
      ),
      this.features.get(c),
    ]);
    const items = rows.map((r) => this.withBy(r));
    return {
      settings,
      coins_on: f.coins,
      counts: { ...Object.fromEntries(STAGES.map((s) => [s, items.filter((x) => x.stage === s).length])), total: items.length, gifts: items.filter((x) => x.reward?.state === 'pending').length },
      top: top.map((x) => ({ id: x.id, name: full(x), photo: x.photo, total: x.total, started: x.started })),
      items,
    };
  }

  /** For a student's page: who brought them and whom they brought. */
  async adminStudent(req: any, student: number) {
    const c = this.assertAdmin(req);
    const { enabled } = await this.settings(c);
    if (!(await this.one(`SELECT 1 AS ok FROM students WHERE id = :s AND center_id = :c`, { s: student, c }))) throw new NotFoundException('O‘quvchi topilmadi');
    const by = await this.one(this.listSql(`r.center_id = :c AND r.student_id = :s`, 'LIMIT 1'), { c, s: student });
    return { enabled, invited_by: by ? this.withBy(by) : null, ...(enabled ? await this.ofStudent(c, student, true) : { code: null, link: null, items: [], discounts: [], stats: null }) };
  }

  /** The admin names who brought a lead or a student (on the phone, or at the desk). */
  async attach(req: any, body: any) {
    const c = this.assertAdmin(req);
    if (!(await this.settings(c)).enabled) throw new BadRequestException('Referal tizimi yoqilmagan');
    const lead = Number(body?.lead_id) || undefined;
    const student = Number(body?.student_id) || undefined;
    if (!lead === !student) throw new BadRequestException('Lid yoki o‘quvchini tanlang');
    await this.add(c, int(body?.referrer_id, 'Taklif qilgan o‘quvchi', 1), { lead, student }, 'admin', true, Number(body?.instead_of) || undefined);
    this.cache.del(`cache:${c}:/payments`);
    return { ok: true };
  }

  /** Written down by mistake: the link goes, and with it a reward not used yet. */
  async detach(req: any, id: number) {
    const c = this.assertAdmin(req);
    await this.db.transaction(async (t) => this.drop(c, await this.mine(c, id, t), t));
    this.cache.del(`cache:${c}:/payments`);
    return { ok: true };
  }

  private async drop(center: number, r: any, t: Transaction) {
    await this.revoke(center, r, t);
    if (await this.one(`SELECT 1 AS ok FROM referral_discounts WHERE referral_id = :id LIMIT 1`, { id: r.id }, t)) throw new BadRequestException('Skidkasi ishlatilgan taklifni o‘zgartirib bo‘lmaydi');
    await this.exec(`DELETE FROM referrals WHERE id = :id`, { id: r.id }, t);
  }

  /** Who brought these leads or students: id -> name, for the lists of leads and trial lessons. */
  async referrers(center: number, by: 'lead_id' | 'student_id', ids: number[]) {
    const out = new Map<number, { id: number; name: string; referral_id: number }>();
    if (!ids.length || !center) return out;
    try {
      const rows = await this.q(
        `SELECT r.${by}::int AS k, r.id::int AS referral_id, s.id::int AS id, s.first_name, s.last_name FROM referrals r JOIN students s ON s.id = r.referrer_id WHERE r.center_id = :c AND r.${by} IN (:ids) ORDER BY r.id`,
        { c: center, ids },
      );
      for (const r of rows) out.set(r.k, { id: r.id, name: full(r), referral_id: r.referral_id });
    } catch (e: any) {
      this.log.warn(`referrers: ${e?.message || e}`);
    }
    return out;
  }
}
