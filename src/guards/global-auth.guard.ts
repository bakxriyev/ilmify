import {
  CanActivate, ExecutionContext, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import * as jwt from 'jsonwebtoken';
import { timingSafeEqual } from 'crypto';
import { ALLOW_SERVICE_KEY, IS_PUBLIC_KEY, SUPER_ADMIN_ONLY_KEY } from '../common/public.decorator';
import { TenantContext } from '../common/tenant-context';
import { jwtSecret, serviceApiKey } from '../config/secrets';
import { centerBranchIds } from '../common/branch-cache';

interface Principal {
  kind: 'super_admin' | 'admin' | 'teacher' | 'parent' | 'student';
  userId: number;
  centerId?: number;
  /** Admin accounts only: the one branch this account works in (none = all branches). */
  branchId?: number;
}

/** References in params / query / body that must belong to the caller's center. */
const REF_KEYS: Record<string, 'groups' | 'students' | 'teachers' | 'parents' | 'group_lessons'> = {
  groupId: 'groups', group_id: 'groups', group_ids: 'groups', groupIds: 'groups',
  from_group_id: 'groups', to_group_id: 'groups', fromGroupId: 'groups', toGroupId: 'groups',
  studentId: 'students', student_id: 'students', student_ids: 'students', studentIds: 'students',
  teacherId: 'teachers', teacher_id: 'teachers', support_teacher_id: 'teachers', teacher_ids: 'teachers',
  parentId: 'parents', parent_id: 'parents',
  lessonId: 'group_lessons', lesson_id: 'group_lessons', lesson_ids: 'group_lessons',
};

/** Routes whose bare `:id` points at a table without its own center_id column. */
const ID_ROUTES: Array<[RegExp, 'groups' | 'students' | 'group_students']> = [
  [/^\/payments\/students\/[^/]+$/, 'students'],
  [/^\/payments\/groups\/[^/]+$/, 'groups'],
  [/^\/group-students\/[^/]+(\/confirm-trial)?$/, 'group_students'],
];

const CACHE_MS = 60_000;

@Injectable()
export class GlobalAuthGuard implements CanActivate {
  private cache = new Map<string, { at: number; value: Principal | null }>();

  constructor(
    private readonly reflector: Reflector,
    @InjectConnection() private readonly sequelize: Sequelize,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true; // sockets authenticate in their gateways

    const req = context.switchToHttp().getRequest();
    const targets = [context.getHandler(), context.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets);
    const allowService = this.reflector.getAllAndOverride<boolean>(ALLOW_SERVICE_KEY, targets);
    const superOnly = this.reflector.getAllAndOverride<boolean>(SUPER_ADMIN_ONLY_KEY, targets);
    // Read by TenantContextInterceptor, which runs the handler inside this context.
    const store: TenantContext = (req.tenant = {});
    if (isPublic) throttleLogin(req);
    {
      // 1. Internal service (Telegram bot) with a shared key.
      const sk = req.headers['x-service-key'];
      if (sk) {
        const expected = serviceApiKey();
        if (!allowService || !expected || !safeEqual(String(sk), expected)) {
          throw new UnauthorizedException("Xizmat kaliti noto'g'ri");
        }
        const centerId = toId(req.params?.centerId);
        this.bind(req, store, { principal: 'service', centerId });
        req.user = { type: 'service' };
        return true;
      }

      // 2. Bearer token.
      const token = bearer(req.headers['authorization']);
      if (!token) {
        if (isPublic) return true;
        throw new UnauthorizedException('Avtorizatsiya talab qilinadi');
      }
      let payload: any;
      try {
        payload = jwt.verify(token, jwtSecret());
      } catch {
        if (isPublic) return true;
        throw new UnauthorizedException("Token yaroqsiz yoki muddati tugagan. Qayta kiring.");
      }
      if (payload?.type === 'refresh') throw new UnauthorizedException('Refresh token bilan kirish mumkin emas');

      const p = await this.resolve(payload);
      if (!p) throw new UnauthorizedException('Foydalanuvchi topilmadi yoki bloklangan');

      // 3. Center: from the account, never from the client. Super admin may pick one.
      let centerId = p.centerId;
      if (p.kind === 'super_admin') centerId = toId(req.headers['x-center-id']);
      else if (!centerId) throw new ForbiddenException('Hisob hech qaysi markazga biriktirilmagan');

      if (superOnly && p.kind !== 'super_admin') throw new ForbiddenException('Faqat super admin uchun');

      req.user = { ...payload, id: payload.id ?? p.userId, sub: payload.sub ?? p.userId, principal: p.kind, center_id: centerId };
      this.bind(req, store, { principal: p.kind, userId: p.userId, centerId });
      if (!isPublic) enforceRole(p, req);
      if (centerId && (p.kind === 'admin' || p.kind === 'super_admin')) await this.bindBranch(req, store, p, centerId);
    }

    // 4. Anything the request points at must live in the same center.
    const centerId: number | undefined = req.center_id;
    if (centerId) {
      for (const key of ['centerId', 'center_id']) {
        const v = toId(req.params?.[key]);
        if (v && v !== centerId) throw new ForbiddenException('Boshqa markaz maʼlumotiga ruxsat yoʻq');
      }
      // /education-centers/:id/... : a center admin may only touch their own center.
      const m = /^\/education-centers\/(\d+)(\/|$)/.exec((req.path || '').split('?')[0]);
      if (m && Number(m[1]) !== centerId) throw new ForbiddenException('Boshqa markaz maʼlumotiga ruxsat yoʻq');
      await this.checkReferences(req, centerId);
    }
    return true;
  }

  /**
   * Branch (filial) for admin-panel requests. An account tied to a branch always works in it;
   * otherwise the panel names one in `x-branch-id`, or none for the whole center ("Barchasi").
   * A `branch_id` in a form must be a branch of this center (and the admin's own, if tied).
   */
  private async bindBranch(req: any, store: TenantContext, p: Principal, centerId: number) {
    const ids = await centerBranchIds(this.sequelize, centerId);
    if (p.branchId && ids.has(p.branchId)) {
      store.branchId = p.branchId;
      store.branchLocked = true;
    } else {
      const h = toId(req.headers['x-branch-id']);
      if (h) {
        if (!ids.has(h)) throw new ForbiddenException('FILIAL_TOPILMADI');
        store.branchId = h;
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body && typeof req.body === 'object') {
      const wb = toId((req.body as any).branch_id);
      if (wb) {
        if (!ids.has(wb)) throw new ForbiddenException('Filial topilmadi');
        if (store.branchLocked && wb !== store.branchId) throw new ForbiddenException('Faqat oʻz filialingizda ishlay olasiz');
        store.writeBranchId = wb;
      }
    }
    req.branch_id = store.branchId;
    req.branch_locked = !!store.branchLocked;
  }

  private bind(req: any, store: TenantContext, ctx: TenantContext) {
    req.center_id = ctx.centerId;
    Object.assign(store, ctx);
  }

  /** Confirms the account still exists and reads its center; cached briefly. */
  private async resolve(payload: any): Promise<Principal | null> {
    const id = Number(payload.sub ?? payload.id);
    if (!id) return null;
    const kind = payload.role ? 'admin' : payload.type;
    if (!['admin', 'teacher', 'parent', 'student'].includes(kind)) return null;
    const key = `${kind}:${id}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

    const table = { admin: 'admin', teacher: 'teachers', parent: 'parents', student: 'students' }[kind as 'admin'];
    const cols = kind === 'admin' ? 'id, center_id, role, branch_id' : 'id, center_id';
    const rows: any[] = await this.sequelize.query(`SELECT ${cols} FROM "${table}" WHERE id = :id LIMIT 1`, {
      replacements: { id }, type: 'SELECT' as any,
    });
    const row = rows[0];
    let value: Principal | null = null;
    if (row) {
      const role = kind === 'admin' ? String(row.role) : kind;
      value = {
        kind: role === 'super_admin' ? 'super_admin' : (kind as Principal['kind']),
        userId: id,
        centerId: row.center_id ? Number(row.center_id) : undefined,
        branchId: kind === 'admin' && row.branch_id ? Number(row.branch_id) : undefined,
      };
    }
    this.cache.set(key, { at: Date.now(), value });
    if (this.cache.size > 5000) this.cache.clear();
    return value;
  }

  private async checkReferences(req: any, centerId: number) {
    const want: Record<string, Set<number>> = {};
    const add = (table: string, v: unknown) => {
      for (const x of Array.isArray(v) ? v : [v]) {
        const n = toId(x);
        if (n) (want[table] ||= new Set()).add(n);
      }
    };
    const scan = (src: any, depth = 0) => {
      if (!src || typeof src !== 'object' || depth > 2) return;
      for (const [k, v] of Object.entries(src)) {
        if (REF_KEYS[k]) add(REF_KEYS[k], v);
        else if (Array.isArray(v)) v.forEach((it) => scan(it, depth + 1));
        else if (v && typeof v === 'object') scan(v, depth + 1);
      }
    };
    scan(req.params);
    scan(req.query);
    scan(req.body);

    const path: string = (req.path || req.url || '').split('?')[0];
    for (const [re, table] of ID_ROUTES) if (re.test(path)) add(table, req.params?.id);

    // Child rows resolve to their parent group first.
    if (want.group_lessons?.size) {
      const rows: any[] = await this.sequelize.query(
        `SELECT DISTINCT group_id FROM group_lessons WHERE id IN (:ids)`,
        { replacements: { ids: [...want.group_lessons] }, type: 'SELECT' as any },
      );
      if (rows.length === 0) throw new NotFoundException('Dars topilmadi');
      rows.forEach((r) => add('groups', r.group_id));
    }
    if (want.group_students?.size) {
      const rows: any[] = await this.sequelize.query(
        `SELECT DISTINCT group_id FROM group_students WHERE id IN (:ids)`,
        { replacements: { ids: [...want.group_students] }, type: 'SELECT' as any },
      );
      rows.forEach((r) => add('groups', r.group_id));
    }

    for (const table of ['groups', 'students', 'teachers', 'parents'] as const) {
      const ids = want[table];
      if (!ids?.size) continue;
      const rows: any[] = await this.sequelize.query(
        `SELECT COUNT(*)::int AS n FROM "${table}" WHERE id IN (:ids) AND center_id IS DISTINCT FROM :center`,
        { replacements: { ids: [...ids], center: centerId }, type: 'SELECT' as any },
      );
      if (rows[0]?.n > 0) throw new ForbiddenException('Boshqa markaz maʼlumotiga ruxsat yoʻq');
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Role rules for teacher / parent / student tokens (admins are unrestricted   */
/* inside their center; module permissions stay in the admin panel for now).  */
/* -------------------------------------------------------------------------- */

/** Center management areas only admins use. */
const ADMIN_AREAS = [
  'admin', 'sms', 'leads', 'lead-sources', 'courses', 'expenses', 'reports', 'dashboard', 'audit',
  'center-applications', 'printer', 'printer-agent', 'receipt', 'auto-notification', 'telegram-bot',
  'telegram-settings', 'telegram', 'ai', 'tariffs', 'academy-settings', 'branches', 'hr',
];
/** The only areas where teachers may write: attendance, their own check-in, teaching (homework,
 *  units, coins, mock scoring), chat and notifications. */
const TEACHER_WRITABLE = [
  'attendances', 'teacher-attendance', 'chat', 'notifications', 'homework', 'lms', 'coins', 'mock', 'api/user-devices',
  // Their own visit mark and phone notifications.
  'visits', 'push',
  // Answering the bookings of their own time (checked in SupportBookingService).
  'support-booking',
  // Accepting or refusing the trial students of their own groups (IntakeService; booking is for admins there).
  'intake',
];
/** The only areas where parents and students may write. */
const LEARNER_WRITABLE = [
  'chat', 'notifications', 'student-answers', 'exercise-results', 'unit-results', 'vocab-answers', 'vocab-result',
  'vocabulary-answer', 'tasks-answer', 'redo-incorrect-tasks', 'student-coins', 'shop', 'api/student-auth',
  // Views and likes only: creating, editing and deleting stories checks for an admin in StoryController.
  'stories',
  // Paying their own debt and sending a transfer screenshot; the admin parts check for an admin in the controller.
  'online-payments',
  // Buying in the coin market, doing homework (both modes). Staff-only routes check roles in their services.
  'coins', 'homework', 'lms', 'features',
  // Booking a mock and its speaking time; staff-only mock routes check roles in MockService.
  'mock',
  // Their own visit mark and phone notifications (the reports check for an admin in VisitsService).
  'visits', 'push',
  // Their own place on the group's live map (students only, checked in LiveMapService).
  'live-map',
  // Speaking rooms: their gender, entry ticket (students only, checked in SpeakingService).
  'speaking',
  // Anonymous stars for their teachers (students only, checked in TeacherSurveyService).
  'teacher-survey',
  // Booking a support teacher's time (students only, checked in SupportBookingService).
  'support-booking',
];

function area(path: string): string {
  const parts = path.split('?')[0].split('/').filter(Boolean);
  return parts[0] === 'api' && parts[1] ? `api/${parts[1]}` : parts[0] || '';
}

function enforceRole(p: Principal, req: any) {
  if (p.kind === 'admin' || p.kind === 'super_admin') {
    // Device sessions span every center; only the platform owner manages them.
    if (p.kind === 'admin' && area(req.path) === 'api/user-devices') throw new ForbiddenException('Ruxsat yoʻq');
    return;
  }
  const path: string = (req.path || '').split('?')[0];
  const a = area(path);
  const write = req.method !== 'GET' && req.method !== 'HEAD';
  const deny = () => { throw new ForbiddenException('Bu amal uchun ruxsat yoʻq'); };

  if (ADMIN_AREAS.includes(a)) deny();

  if (a === 'api/user-devices') {
    // Only one's own sessions.
    if (write || Number(req.query?.user_id) !== p.userId) deny();
    return;
  }

  if (p.kind === 'teacher') {
    // Teachers look and take attendance. They write only where teaching happens; never to
    // students, groups, parents, payments or anything else the administration owns.
    if (!write) return;
    if (a === 'teachers') {
      if (!new RegExp(`^/teachers/${p.userId}(/|$)`).test(path)) deny();
      return;
    }
    if (path === '/payments/absence-notification') return;
    if (!TEACHER_WRITABLE.includes(a)) deny();
    return;
  }

  // parent / student
  if (write && !LEARNER_WRITABLE.includes(a)) {
    const ownPassword = p.kind === 'parent' && new RegExp(`^/parents/${p.userId}/password$`).test(path);
    if (!ownPassword) deny();
  }
  // Center-wide lists (with contact details and credentials) are for staff only.
  if (/^\/(parents|students|teachers)\/?$/.test(path) || path === '/students/no-group') deny();
  if (p.kind === 'parent' && /^\/parents\/\d+/.test(path) && !new RegExp(`^/parents/${p.userId}(/|$)`).test(path)) deny();
}

/* -------------------------------------------------------------------------- */
/* Password guessing: at most 10 sign-in attempts per account and address in  */
/* 10 minutes. In memory, per process; enough for a single API instance.      */
/* -------------------------------------------------------------------------- */
const LOGIN_PATH = /\/(login(\/phone)?|refresh(-token)?|forgot-password|reset-password)\/?$/;
const LOGIN_WINDOW_MS = 10 * 60_000;
const LOGIN_MAX = 10;
const attempts = new Map<string, number[]>();

function throttleLogin(req: any) {
  if (req.method !== 'POST' || !LOGIN_PATH.test((req.path || '').split('?')[0])) return;
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = fwd || req.ip || req.socket?.remoteAddress || '?';
  const who = String(req.body?.phone_number || req.body?.phone || req.body?.email || req.body?.login || '');
  const key = `${req.path}|${ip}|${who}`;
  const now = Date.now();
  const recent = (attempts.get(key) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
  if (recent.length >= LOGIN_MAX) {
    const wait = Math.ceil((LOGIN_WINDOW_MS - (now - recent[0])) / 60_000);
    throw new HttpException(`Juda ko'p urinish. ${wait} daqiqadan keyin qayta urinib ko'ring.`, HttpStatus.TOO_MANY_REQUESTS);
  }
  recent.push(now);
  attempts.set(key, recent);
  if (attempts.size > 20_000) attempts.clear();
}

function bearer(h?: string): string | null {
  if (!h) return null;
  const [type, token] = String(h).split(' ');
  return type === 'Bearer' && token ? token : null;
}

function toId(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

