import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { createHash, randomBytes } from 'crypto';
import { Sequelize } from 'sequelize';
import { SqlService } from '../../common/sql-service';
import { GRACE_SEC, MockService, phoneKey, Timeline } from './mock.service';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const KEY = /^[LR]([1-9]|[1-3]\d|40)$/;

/* Joining from a computer: 20 tries per address in 10 minutes. */
const tries = new Map<string, number[]>();
function throttle(ip: string) {
  const now = Date.now();
  const list = (tries.get(ip) || []).filter((t) => now - t < 10 * 60_000);
  if (list.length >= 20) throw new HttpException('Juda ko‘p urinish. Administratorga murojaat qiling.', HttpStatus.TOO_MANY_REQUESTS);
  list.push(now);
  tries.set(ip, list);
  if (tries.size > 5000) tries.clear();
}

/**
 * The locked exam computer ("CD kiosk"). It knows only its center. A candidate types their phone
 * number, the computer waits until an administrator lets them in, and the exam starts for every
 * computer at the same server moment. Each section closes on the server clock, not the computer's.
 */
@Injectable()
export class KioskService extends SqlService {
  constructor(
    @InjectConnection() db: Sequelize,
    private readonly mock: MockService,
  ) {
    super(db);
  }

  /** The gate of a center's own computer. No id goes back: only what the screen shows. */
  async info(centerId: number) {
    const c = await this.one(`SELECT name, logo FROM education_centers WHERE id = :c`, { c: centerId });
    if (!c) throw new NotFoundException('Markaz topilmadi');
    return { name: c.name, logo: c.logo || null, server_now: new Date().toISOString() };
  }

  /** The shared CD site (no center in the address): the phone number finds the booking. */
  infoAny() {
    return { name: null, logo: null, server_now: new Date().toISOString() };
  }

  /** `centerId` null: today's booking for this phone in any center (the shared CD site). */
  async join(centerId: number | null, body: any, ip: string) {
    throttle(ip || '?');
    const k = phoneKey(body?.phone);
    if (k.length < 9) throw new BadRequestException('Telefon raqamingizni to‘liq kiriting');
    const b = await this.one(
      `SELECT b.id, b.student_id, b.guest_name, st.first_name, st.last_name, s.title, s.starts_at, s.price, b.paid, b.submitted_at,
              ec.name AS center_name, ec.logo AS center_logo
         FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id LEFT JOIN students st ON st.id = b.student_id
         LEFT JOIN education_centers ec ON ec.id = b.center_id
        WHERE (CAST(:c AS integer) IS NULL OR b.center_id = CAST(:c AS integer)) AND b.status <> 'cancelled' AND s.is_active AND s.status IN ('scheduled', 'live')
          AND (s.starts_at AT TIME ZONE 'Asia/Tashkent')::date = (NOW() AT TIME ZONE 'Asia/Tashkent')::date
          AND (b.phone_key = :k OR RIGHT(regexp_replace(COALESCE(st.phone_number, ''), '\\D', '', 'g'), 9) = :k)
        ORDER BY ABS(EXTRACT(EPOCH FROM (s.starts_at - NOW()))) LIMIT 1`,
      { c: centerId ?? null, k },
    );
    if (!b) throw new NotFoundException('Bugun bu raqam bilan mockka yozilish topilmadi. Administratorga murojaat qiling.');
    if (b.submitted_at) throw new BadRequestException('Siz bu imtihonni topshirib bo‘lgansiz');
    const token = randomBytes(24).toString('hex');
    const seat = body?.seat !== undefined && body?.seat !== '' && Number.isInteger(Number(body.seat)) ? Math.min(999, Math.max(1, Number(body.seat))) : null;
    // A new join (another computer, a restart) always waits for the administrator again.
    await this.exec(
      `UPDATE mock_bookings SET kiosk_token = :t, waiting_at = NOW(), admitted_at = NULL, seat = COALESCE(:seat, seat) WHERE id = :id`,
      { t: sha(token), seat, id: b.id },
    );
    const name = b.student_id ? `${b.first_name || ''} ${b.last_name || ''}`.trim() : b.guest_name;
    return { token, name, title: b.title, starts_at: b.starts_at, center: { name: b.center_name || null, logo: b.center_logo || null } };
  }

  private async byToken(token: string) {
    if (!token || token.length < 20) throw new UnauthorizedException('Kirish tugagan');
    const b = await this.one(
      `SELECT b.*, st.first_name, st.last_name, s.title, s.starts_at, s.started_at, s.status AS s_status, s.l_sec, s.r_sec, s.w_sec, s.test_id AS s_test_id, s.price,
              ec.name AS center_name, ec.logo AS center_logo
         FROM mock_bookings b JOIN mock_sessions s ON s.id = b.session_id LEFT JOIN students st ON st.id = b.student_id
         LEFT JOIN education_centers ec ON ec.id = b.center_id
        WHERE b.kiosk_token = :t AND b.status <> 'cancelled'`,
      { t: sha(token) },
    );
    if (!b) throw new UnauthorizedException('Kirish tugagan. Raqamingizni qayta kiriting.');
    return b;
  }

  /**
   * This candidate's own clock. Everyone starts together; a candidate who ends listening or reading
   * early starts the next section at once with its full length, and submitting ends the test. Every
   * moment is at most the room's, so the session still ends on time for everyone.
   */
  private personal(b: any): Timeline | null {
    const tl = this.mock.timeline(b);
    if (!tl) return null;
    const at = (v: any) => (v ? new Date(v).getTime() : Infinity);
    const lEnd = Math.max(tl.start, Math.min(tl.lEnd, at(b.l_done_at)));
    const rEnd = Math.max(lEnd, Math.min(lEnd + Number(b.r_sec) * 1000, at(b.r_done_at)));
    const wEnd = Math.max(rEnd, Math.min(rEnd + Number(b.w_sec) * 1000, at(b.submitted_at)));
    return { start: tl.start, lEnd, rEnd, wEnd };
  }

  /**
   * Ends the section the candidate is in now and opens the next one. `section` must be the one the
   * server sees as open, so a double click or a late request can never skip a whole section.
   */
  async next(token: string, body: any) {
    await this.saveFirst(token, body);
    const b = await this.byToken(token);
    const tl = this.personal(b);
    if (!b.admitted_at || !tl) throw new BadRequestException('Imtihon hali boshlanmadi');
    const now = Date.now();
    const cur = this.mock.sectionAt(tl, now);
    if (b.submitted_at || cur === 'finished') return { ok: true, finished: true, server_now: now, timeline: tl };
    const want = String(body?.section || '');
    if (cur === 'countdown') throw new BadRequestException('Imtihon hali boshlanmadi');
    if (want && want !== cur) return { ok: true, finished: false, server_now: now, section: cur, timeline: tl };
    if (cur === 'writing') return this.submit(token);
    const col = cur === 'listening' ? 'l_done_at' : 'r_done_at';
    await this.exec(`UPDATE mock_bookings SET ${col} = COALESCE(${col}, NOW()), saved_at = NOW() WHERE id = :id`, { id: b.id });
    const fresh = this.personal(await this.byToken(token))!;
    return { ok: true, finished: false, server_now: Date.now(), section: this.mock.sectionAt(fresh, Date.now()), timeline: fresh };
  }

  /** The last answers typed before the button go in with it, so nothing is lost between autosaves. */
  private async saveFirst(token: string, body: any) {
    if (body && (body.answers || body.writing || body.events)) await this.save(token, body);
  }

  /** Hands the whole test in now: whatever is answered so far is marked; the rest stays empty. */
  async submit(token: string, body?: any) {
    await this.saveFirst(token, body);
    const b = await this.byToken(token);
    const tl = this.personal(b);
    if (!b.admitted_at || !tl) throw new BadRequestException('Imtihon hali boshlanmadi');
    if (Date.now() < tl.start) throw new BadRequestException('Imtihon hali boshlanmadi');
    if (!b.submitted_at) {
      const testId = b.test_id ? Number(b.test_id) : await this.mock.drawTest(Number(b.id));
      const { raw } = this.mock.mark(await this.mock.loadTest(testId), b.answers || {});
      await this.exec(
        `UPDATE mock_bookings SET l_done_at = COALESCE(l_done_at, NOW()), r_done_at = COALESCE(r_done_at, NOW()),
           submitted_at = COALESCE(submitted_at, NOW()), listening_raw = :l, reading_raw = :r, saved_at = NOW() WHERE id = :id`,
        { id: b.id, l: raw.listening, r: raw.reading },
      );
    }
    const fresh = this.personal(await this.byToken(token));
    return { ok: true, finished: true, server_now: Date.now(), timeline: fresh };
  }

  async state(token: string) {
    const b = await this.byToken(token);
    const now = Date.now();
    const tl = this.personal(b);
    const name = b.student_id ? `${b.first_name || ''} ${b.last_name || ''}`.trim() : b.guest_name;
    let stage: 'waiting' | 'ready' | 'exam' | 'finished' = 'waiting';
    if (b.submitted_at || (tl && now >= tl.wEnd)) stage = 'finished';
    else if (b.admitted_at) stage = tl ? 'exam' : 'ready';
    return {
      stage,
      name,
      seat: b.seat ? Number(b.seat) : null,
      title: b.title,
      starts_at: b.starts_at,
      paid: !!b.paid || Number(b.price) === 0,
      center: { name: b.center_name || null, logo: b.center_logo || null },
      server_now: now,
      section: tl ? this.mock.sectionAt(tl, now) : null,
      timeline: tl,
    };
  }

  /** The question paper, saved answers and the clock; only once the exam is about to start. */
  async paper(token: string) {
    const b = await this.byToken(token);
    const tl = this.personal(b);
    if (!b.admitted_at || !tl) throw new BadRequestException('Imtihon hali boshlanmadi');
    if (tl.start - Date.now() > 90_000) throw new BadRequestException('Imtihon hali boshlanmadi');
    if (b.submitted_at || Date.now() >= tl.wEnd) throw new BadRequestException('Imtihon tugagan');
    // The candidate's own test, drawn at start; drawn now if they were let in after it.
    const testId = b.test_id ? Number(b.test_id) : await this.mock.drawTest(Number(b.id));
    const t = await this.mock.loadTest(testId);
    return {
      paper: this.mock.paperOf(t),
      answers: b.answers || {},
      writing: b.writing || {},
      timeline: tl,
      server_now: Date.now(),
    };
  }

  /**
   * Autosave. Answers are taken only for the section that is open now (plus a short grace), so
   * nobody can go back to listening during reading or carry on after time.
   */
  async save(token: string, body: any) {
    const b = await this.byToken(token);
    const tl = this.personal(b);
    if (!b.admitted_at || !tl) throw new BadRequestException('Imtihon hali boshlanmadi');
    const now = Date.now();
    const g = GRACE_SEC * 1000;
    if (b.submitted_at || now >= tl.wEnd + g) return { ok: false, finished: true, server_now: now, timeline: tl };
    const open = { L: now >= tl.start && now < tl.lEnd + g, R: now >= tl.lEnd && now < tl.rEnd + g, W: now >= tl.rEnd && now < tl.wEnd + g };

    const patch: Record<string, any> = {};
    const raw = body?.answers && typeof body.answers === 'object' ? body.answers : {};
    for (const [k, v] of Object.entries(raw).slice(0, 80)) {
      if (!KEY.test(k) || !open[k[0] as 'L' | 'R']) continue;
      if (Array.isArray(v)) patch[k] = v.slice(0, 6).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x >= 0 && x < 30);
      else if (typeof v === 'number' && Number.isInteger(v)) patch[k] = v;
      else if (v === null) patch[k] = '';
      else patch[k] = String(v ?? '').slice(0, 120);
    }
    const wpatch: Record<string, string> = {};
    if (open.W && body?.writing && typeof body.writing === 'object') {
      for (const task of ['1', '2']) if (typeof body.writing[task] === 'string') wpatch[task] = body.writing[task].slice(0, 20000);
    }
    const events = Math.min(50, Math.max(0, Number(body?.events) || 0));
    await this.exec(
      `UPDATE mock_bookings SET answers = answers || CAST(:a AS jsonb), writing = writing || CAST(:w AS jsonb),
         violations = violations + :e, saved_at = NOW() WHERE id = :id`,
      { a: JSON.stringify(patch), w: JSON.stringify(wpatch), e: events, id: b.id },
    );
    return { ok: true, server_now: now, section: this.mock.sectionAt(tl, now), timeline: tl };
  }
}
