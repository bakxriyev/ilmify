import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { QueryTypes, Sequelize } from 'sequelize';
import { PaymentService } from '../payments/payment.service';
import { newHookKey, open, seal } from './secrets';

export type Provider = 'payme' | 'click' | 'uzum' | 'paynet' | 'card';
export const PROVIDERS: Provider[] = ['payme', 'click', 'uzum', 'paynet', 'card'];

/** What each provider stores: plain settings and encrypted secrets, and what must be filled in to switch it on. */
const SPEC: Record<Provider, { config: string[]; secret: string[]; required: string[]; title: string }> = {
  payme: { config: ['merchant_id', 'login', 'ikpu', 'package_code'], secret: ['key', 'test_key'], required: ['merchant_id'], title: 'Payme' },
  click: { config: ['merchant_id', 'service_id', 'merchant_user_id'], secret: ['secret_key'], required: ['merchant_id', 'service_id', 'secret_key'], title: 'Click' },
  uzum: { config: ['service_id', 'field'], secret: ['login', 'password'], required: ['service_id', 'login', 'password'], title: 'Uzum Bank' },
  paynet: { config: ['service_id', 'field'], secret: ['login', 'password'], required: ['service_id', 'login', 'password'], title: 'Paynet' },
  card: { config: ['card_number', 'card_holder', 'bank', 'instructions'], secret: [], required: ['card_number', 'card_holder'], title: 'Karta orqali' },
};

/** Transaction states, as Payme numbers them (every provider maps onto these). */
export const ST = { CREATED: 1, PERFORMED: 2, CANCELLED: -1, REVERSED: -2 } as const;

export const LABEL: Record<Provider, string> = { payme: 'payme', click: 'click', uzum: 'uzum', paynet: 'paynet', card: 'karta' };

const PUBLIC_API = () => (process.env.PUBLIC_API_URL || 'https://api.ilmify-edu.uz').replace(/\/$/, '');
const RETURN_URL = /^(https?|ilmify(-student|-parent|-teacher)?|exp):\/\//;
const n = (v: any) => (v === null || v === undefined ? null : Number(v));

export interface MethodRow {
  id: number;
  center_id: number;
  provider: Provider;
  title: string | null;
  enabled: boolean;
  test_mode: boolean;
  config: Record<string, string>;
  secret: string | null;
  hook_key: string;
  sort: number;
}

export interface TxRow {
  id: number;
  center_id: number;
  method_id: number;
  provider: Provider;
  ext_id: string;
  order_id: number | null;
  student_id: number;
  amount: number;
  state: number;
  reason: number | null;
  ext_time: number | null;
  create_time: number;
  perform_time: number | null;
  cancel_time: number | null;
  payment_ids: number[];
  meta: any;
}

export interface OrderRow {
  id: number;
  center_id: number;
  student_id: number;
  method_id: number;
  provider: Provider;
  amount: number;
  items: { group_id: number; month: number; year: number; amount: number }[];
  status: 'pending' | 'paid' | 'cancelled';
}

import { FeaturesService } from '../features/features.service';
@Injectable()
export class OnlinePaymentsService implements OnModuleInit {
  private readonly log = new Logger('OnlinePayments');

  constructor(
    @InjectConnection() private readonly db: Sequelize,
    private readonly payments: PaymentService,
    private readonly features: FeaturesService,
  ) {}

  /** The super admin can switch online payments off for a center. */
  private async assertOnline(centerId: number) {
    const f = await this.features.get(centerId);
    if (!f.online_payments) throw new ForbiddenException('Bu markazda onlayn to‘lov o‘chirilgan');
  }

  /* ---------------------------------------------------------------- schema */
  // Production runs without sequelize sync, so the tables are created here, idempotently.
  async onModuleInit() {
    const sql = [
      `CREATE TABLE IF NOT EXISTS payment_methods (
        id SERIAL PRIMARY KEY,
        center_id INTEGER NOT NULL,
        provider VARCHAR(16) NOT NULL,
        title VARCHAR(120),
        enabled BOOLEAN NOT NULL DEFAULT false,
        test_mode BOOLEAN NOT NULL DEFAULT false,
        config JSONB NOT NULL DEFAULT '{}'::jsonb,
        secret TEXT,
        hook_key VARCHAR(40) NOT NULL UNIQUE,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      // One gateway account per provider and center; a center may list several cards.
      `CREATE UNIQUE INDEX IF NOT EXISTS payment_methods_center_gateway ON payment_methods (center_id, provider) WHERE provider <> 'card'`,
      `CREATE TABLE IF NOT EXISTS payment_orders (
        id BIGSERIAL PRIMARY KEY,
        center_id INTEGER NOT NULL,
        student_id BIGINT NOT NULL,
        method_id INTEGER NOT NULL,
        provider VARCHAR(16) NOT NULL,
        amount NUMERIC(14,2) NOT NULL,
        items JSONB NOT NULL DEFAULT '[]'::jsonb,
        status VARCHAR(16) NOT NULL DEFAULT 'pending',
        created_by_kind VARCHAR(16),
        created_by_id BIGINT,
        paid_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE INDEX IF NOT EXISTS payment_orders_student ON payment_orders (student_id, created_at DESC)`,
      `CREATE TABLE IF NOT EXISTS payment_transactions (
        id BIGSERIAL PRIMARY KEY,
        center_id INTEGER NOT NULL,
        method_id INTEGER NOT NULL,
        provider VARCHAR(16) NOT NULL,
        ext_id VARCHAR(80) NOT NULL,
        order_id BIGINT,
        student_id BIGINT NOT NULL,
        amount NUMERIC(14,2) NOT NULL,
        state SMALLINT NOT NULL DEFAULT 1,
        reason SMALLINT,
        ext_time BIGINT,
        create_time BIGINT NOT NULL,
        perform_time BIGINT,
        cancel_time BIGINT,
        payment_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        meta JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_ext ON payment_transactions (method_id, ext_id)`,
      `CREATE INDEX IF NOT EXISTS payment_transactions_center ON payment_transactions (center_id, id DESC)`,
      `CREATE INDEX IF NOT EXISTS payment_transactions_order ON payment_transactions (order_id)`,
      `CREATE TABLE IF NOT EXISTS payment_proofs (
        id BIGSERIAL PRIMARY KEY,
        center_id INTEGER NOT NULL,
        method_id INTEGER NOT NULL,
        student_id BIGINT NOT NULL,
        amount NUMERIC(14,2) NOT NULL,
        image VARCHAR(200) NOT NULL,
        note TEXT,
        status VARCHAR(16) NOT NULL DEFAULT 'pending',
        reject_reason TEXT,
        reviewed_by BIGINT,
        reviewed_at TIMESTAMPTZ,
        payment_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_by_kind VARCHAR(16),
        created_by_id BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
      `CREATE INDEX IF NOT EXISTS payment_proofs_center ON payment_proofs (center_id, status, id DESC)`,
      `CREATE INDEX IF NOT EXISTS payment_proofs_student ON payment_proofs (student_id, id DESC)`,
    ];
    for (const s of sql) {
      try {
        await this.db.query(s);
      } catch (e: any) {
        this.log.error(`schema: ${e.message}`);
      }
    }
  }

  /* --------------------------------------------------------------- helpers */
  q<T = any>(sql: string, replacements: Record<string, any> = {}, transaction?: any): Promise<T[]> {
    return this.db.query(sql, { replacements, type: QueryTypes.SELECT, transaction }) as Promise<T[]>;
  }

  private tx(row: any): TxRow {
    return {
      ...row,
      id: Number(row.id),
      center_id: Number(row.center_id),
      method_id: Number(row.method_id),
      order_id: n(row.order_id),
      student_id: Number(row.student_id),
      amount: Number(row.amount),
      state: Number(row.state),
      reason: n(row.reason),
      ext_time: n(row.ext_time),
      create_time: Number(row.create_time),
      perform_time: n(row.perform_time),
      cancel_time: n(row.cancel_time),
      payment_ids: (row.payment_ids || []).map(Number),
    };
  }

  private order(row: any): OrderRow {
    return { ...row, id: Number(row.id), center_id: Number(row.center_id), student_id: Number(row.student_id), method_id: Number(row.method_id), amount: Number(row.amount) };
  }

  /** The enabled-or-not method a webhook URL points at. */
  async methodByHook(hook: string, provider: Provider): Promise<MethodRow | null> {
    if (!/^[A-Za-z0-9_-]{10,40}$/.test(String(hook || ''))) return null;
    const [m] = await this.q<MethodRow>(`SELECT * FROM payment_methods WHERE hook_key = :hook AND provider = :provider`, { hook, provider });
    return m ? { ...m, id: Number(m.id), center_id: Number(m.center_id) } : null;
  }

  secretsOf(m: MethodRow) {
    return open(m.secret);
  }

  async setSecret(m: MethodRow, patch: Record<string, string>) {
    const next = seal({ ...open(m.secret), ...patch });
    await this.db.query(`UPDATE payment_methods SET secret = :s, updated_at = NOW() WHERE id = :id`, { replacements: { s: next, id: m.id } });
  }

  async txByExt(methodId: number, extId: string): Promise<TxRow | null> {
    const [r] = await this.q(`SELECT * FROM payment_transactions WHERE method_id = :m AND ext_id = :e`, { m: methodId, e: String(extId) });
    return r ? this.tx(r) : null;
  }

  async txById(methodId: number, id: number): Promise<TxRow | null> {
    if (!Number.isInteger(Number(id)) || Number(id) <= 0) return null;
    const [r] = await this.q(`SELECT * FROM payment_transactions WHERE method_id = :m AND id = :id`, { m: methodId, id: Number(id) });
    return r ? this.tx(r) : null;
  }

  async txList(methodId: number, from: number, to: number, onlyPerformed = false): Promise<TxRow[]> {
    const rows = await this.q(
      `SELECT * FROM payment_transactions WHERE method_id = :m AND COALESCE(ext_time, create_time) BETWEEN :from AND :to
       ${onlyPerformed ? 'AND state = 2' : ''} ORDER BY COALESCE(ext_time, create_time) ASC`,
      { m: methodId, from, to },
    );
    return rows.map((r) => this.tx(r));
  }

  /** Records a provider's transaction; a repeat with the same id returns the stored one. */
  async createTx(
    m: MethodRow,
    t: { ext_id: string; order_id?: number | null; student_id: number; amount: number; ext_time?: number | null; meta?: any },
  ): Promise<{ tx: TxRow; created: boolean }> {
    const rows = await this.q(
      `INSERT INTO payment_transactions (center_id, method_id, provider, ext_id, order_id, student_id, amount, state, ext_time, create_time, meta)
       VALUES (:c, :m, :p, :e, :o, :s, :a, 1, :et, :ct, CAST(:meta AS JSONB))
       ON CONFLICT (method_id, ext_id) DO NOTHING RETURNING *`,
      {
        c: m.center_id, m: m.id, p: m.provider, e: String(t.ext_id), o: t.order_id ?? null, s: t.student_id,
        a: t.amount, et: t.ext_time ?? null, ct: Date.now(), meta: JSON.stringify(t.meta ?? null),
      },
    );
    if (rows[0]) return { tx: this.tx(rows[0]), created: true };
    return { tx: (await this.txByExt(m.id, t.ext_id))!, created: false };
  }

  /** Books the money of a created transaction as payments. Safe to call twice. */
  async perform(txId: number, note: string, meta?: any): Promise<TxRow> {
    let ids: number[] = [];
    const done = await this.db.transaction(async (t) => {
      const [row] = await this.q(`SELECT * FROM payment_transactions WHERE id = :id FOR UPDATE`, { id: txId }, t);
      const tx = this.tx(row);
      if (tx.state !== ST.CREATED) return tx;
      let prefer: OrderRow['items'] | undefined;
      if (tx.order_id) {
        const [o] = await this.q(`SELECT * FROM payment_orders WHERE id = :id FOR UPDATE`, { id: tx.order_id }, t);
        prefer = o?.items;
      }
      ids = await this.payments.recordIncoming(
        { studentId: tx.student_id, amount: tx.amount, paymentType: LABEL[tx.provider], note, prefer },
        t,
      );
      const [upd] = await this.q(
        `UPDATE payment_transactions SET state = 2, perform_time = :now, payment_ids = CAST(:ids AS JSONB),
           meta = COALESCE(meta, '{}'::jsonb) || CAST(:meta AS JSONB)
         WHERE id = :id RETURNING *`,
        { id: txId, now: Date.now(), ids: JSON.stringify(ids), meta: JSON.stringify(meta ?? {}) },
        t,
      );
      if (tx.order_id) await this.q(`UPDATE payment_orders SET status = 'paid', paid_at = NOW() WHERE id = :id RETURNING id`, { id: tx.order_id }, t);
      return this.tx(upd);
    });
    if (ids.length) this.payments.notifyIncoming(ids).catch(() => {});
    return done;
  }

  /** Cancels a created transaction, or reverses a performed one (its payments are cancelled). */
  async cancel(txId: number, reason: number | null): Promise<TxRow> {
    return this.db.transaction(async (t) => {
      const [row] = await this.q(`SELECT * FROM payment_transactions WHERE id = :id FOR UPDATE`, { id: txId }, t);
      const tx = this.tx(row);
      if (tx.state < 0) return tx;
      const next = tx.state === ST.PERFORMED ? ST.REVERSED : ST.CANCELLED;
      if (tx.state === ST.PERFORMED) {
        await this.payments.cancelIncoming(tx.payment_ids, t);
        if (tx.order_id) await this.q(`UPDATE payment_orders SET status = 'cancelled' WHERE id = :id RETURNING id`, { id: tx.order_id }, t);
      }
      const [upd] = await this.q(
        `UPDATE payment_transactions SET state = :s, cancel_time = :now, reason = :r WHERE id = :id RETURNING *`,
        { id: txId, s: next, now: Date.now(), r: reason },
        t,
      );
      return this.tx(upd);
    });
  }

  /** A provider's own transaction created and performed in one step (Paynet). */
  async createAndPerform(m: MethodRow, t: { ext_id: string; student_id: number; amount: number; ext_time?: number | null; meta?: any }, note: string) {
    const { tx, created } = await this.createTx(m, t);
    if (!created) return { tx, created };
    return { tx: await this.perform(tx.id, note), created };
  }

  /** Student of this center by the account number the payer typed (the student's id). */
  async studentByAccount(centerId: number, account: any) {
    const id = String(account ?? '').replace(/\s+/g, '');
    if (!/^\d{1,12}$/.test(id)) return null;
    const [s] = await this.q(
      `SELECT id, first_name, last_name FROM students WHERE id = :id AND center_id = :c`,
      { id: Number(id), c: centerId },
    );
    return s ? { id: Number(s.id), first_name: s.first_name as string, last_name: (s.last_name || '') as string } : null;
  }

  /** "Ibrohim S." — enough for the payer to recognise the student, no more. */
  maskedName(s: { first_name: string; last_name: string }) {
    const last = (s.last_name || '').trim();
    return `${(s.first_name || '').trim()}${last ? ` ${last[0]}.` : ''}`;
  }

  async debtOf(studentId: number): Promise<number> {
    try {
      const d: any = await this.payments.getStudentDebts(studentId);
      return Math.max(0, Math.round(Number(d.total_debt) || 0));
    } catch {
      return 0;
    }
  }

  async orderFor(m: MethodRow, orderId: any): Promise<OrderRow | null> {
    if (!/^\d{1,15}$/.test(String(orderId ?? ''))) return null;
    const [o] = await this.q(
      `SELECT * FROM payment_orders WHERE id = :id AND center_id = :c AND method_id = :m`,
      { id: Number(orderId), c: m.center_id, m: m.id },
    );
    return o ? this.order(o) : null;
  }

  /**
   * Whether an order can still be paid. If the months it was for were paid some other way
   * meanwhile (cash at the desk), it is closed so the family is not charged twice.
   */
  async orderState(o: OrderRow): Promise<'ok' | 'paid' | 'cancelled' | 'changed'> {
    if (o.status === 'paid') return 'paid';
    if (o.status === 'cancelled') return 'cancelled';
    const d: any = await this.payments.getStudentDebts(o.student_id);
    const owed = new Map<string, number>();
    for (const x of d.debts || []) owed.set(`${x.group_id}-${x.year}-${x.month}`, Number(x.amount));
    const stillOwed = o.items.every((i) => (owed.get(`${i.group_id}-${i.year}-${i.month}`) ?? 0) >= Number(i.amount) - 0.5);
    if (stillOwed) return 'ok';
    await this.q(`UPDATE payment_orders SET status = 'cancelled' WHERE id = :id AND status = 'pending' RETURNING id`, { id: o.id });
    return 'changed';
  }

  async hasActiveTx(orderId: number, exceptExt?: string) {
    const rows = await this.q(
      `SELECT id, create_time FROM payment_transactions WHERE order_id = :o AND state = 1 ${exceptExt ? 'AND ext_id <> :e' : ''}`,
      { o: orderId, e: exceptExt ?? '' },
    );
    return rows.length > 0;
  }

  /* -------------------------------------------------------------- access */
  private who(req: any) {
    return { kind: String(req.user?.principal || ''), id: Number(req.user?.sub ?? req.user?.id), centerId: Number(req.center_id) || 0 };
  }

  assertAdmin(req: any) {
    const { kind, centerId } = this.who(req);
    if (kind !== 'admin' && kind !== 'super_admin') throw new ForbiddenException('Faqat o‘quv markaz administratori uchun');
    if (!centerId) throw new BadRequestException('Markaz tanlanmagan');
    return centerId;
  }

  /** The student must be the caller, the caller's child, or (for admins) a student of their center. */
  async assertPayer(req: any, studentId: number) {
    const { kind, id, centerId } = this.who(req);
    if (!Number.isInteger(studentId) || studentId <= 0) throw new BadRequestException('student_id noto‘g‘ri');
    const [s] = await this.q(`SELECT id, center_id FROM students WHERE id = :id`, { id: studentId });
    if (!s || Number(s.center_id) !== centerId) throw new NotFoundException('O‘quvchi topilmadi');
    if (kind === 'admin' || kind === 'super_admin') return centerId;
    if (kind === 'student' && id === studentId) return centerId;
    if (kind === 'parent') {
      const [link] = await this.q(`SELECT 1 AS ok FROM parent_students WHERE parent_id = :p AND student_id = :s`, { p: id, s: studentId });
      if (link) return centerId;
    }
    throw new ForbiddenException('Bu o‘quvchi uchun to‘lov qilish mumkin emas');
  }

  /* --------------------------------------------------- methods (admin) */
  private shapeAdmin(m: MethodRow) {
    const spec = SPEC[m.provider];
    const s = open(m.secret);
    const base = PUBLIC_API();
    const hooks: Record<string, string> = {};
    if (m.provider === 'payme') hooks.endpoint = `${base}/pay/payme/${m.hook_key}`;
    if (m.provider === 'click') {
      hooks.prepare = `${base}/pay/click/${m.hook_key}/prepare`;
      hooks.complete = `${base}/pay/click/${m.hook_key}/complete`;
    }
    if (m.provider === 'uzum') {
      for (const op of ['check', 'create', 'confirm', 'reverse', 'status']) hooks[op] = `${base}/pay/uzum/${m.hook_key}/${op}`;
    }
    if (m.provider === 'paynet') hooks.endpoint = `${base}/pay/paynet/${m.hook_key}`;
    return {
      id: Number(m.id),
      provider: m.provider,
      title: m.title || spec.title,
      enabled: m.enabled,
      test_mode: m.test_mode,
      config: m.config || {},
      // Never the secret itself: only whether each one is filled in.
      secret_set: Object.fromEntries(spec.secret.map((k) => [k, !!s[k]])),
      hooks,
      sort: Number(m.sort) || 0,
    };
  }

  async adminList(req: any) {
    const c = this.assertAdmin(req);
    const rows = await this.q<MethodRow>(`SELECT * FROM payment_methods WHERE center_id = :c ORDER BY sort, id`, { c });
    return rows.map((m) => this.shapeAdmin(m));
  }

  private clean(provider: Provider, body: any, prev?: MethodRow) {
    const spec = SPEC[provider];
    const config: Record<string, string> = { ...(prev?.config || {}) };
    for (const k of spec.config) {
      if (body?.config && k in body.config) {
        const v = String(body.config[k] ?? '').trim().slice(0, 500);
        if (v) config[k] = v;
        else delete config[k];
      }
    }
    if (provider === 'card' && config.card_number) {
      const digits = config.card_number.replace(/\D/g, '');
      if (!/^\d{16}$/.test(digits)) throw new BadRequestException('Karta raqami 16 ta raqamdan iborat bo‘lishi kerak');
      config.card_number = digits;
    }
    for (const k of ['service_id', 'merchant_user_id']) {
      if (config[k] && !/^\d{1,20}$/.test(config[k])) throw new BadRequestException(`${k} faqat raqamlardan iborat bo‘lishi kerak`);
    }
    if (config.field && !/^[A-Za-z_][A-Za-z0-9_]{0,40}$/.test(config.field)) throw new BadRequestException('Maydon nomi noto‘g‘ri');
    // Secrets: only the ones sent (non-empty) replace the stored ones.
    const secrets = { ...open(prev?.secret) };
    for (const k of spec.secret) {
      const v = body?.secret?.[k];
      if (typeof v === 'string' && v.trim()) secrets[k] = v.trim().slice(0, 500);
    }
    const enabled = body?.enabled !== undefined ? !!body.enabled : !!prev?.enabled;
    const testMode = body?.test_mode !== undefined ? !!body.test_mode : !!prev?.test_mode;
    if (enabled) {
      const missing = spec.required.filter((k) => !(config[k] || secrets[k]));
      if (provider === 'payme' && !(testMode ? secrets.test_key : secrets.key)) missing.push(testMode ? 'test_key' : 'key');
      if (missing.length) throw new BadRequestException(`Yoqishdan oldin to‘ldiring: ${missing.join(', ')}`);
    }
    const title = body?.title !== undefined ? String(body.title || '').trim().slice(0, 120) || null : prev?.title ?? null;
    const sort = body?.sort !== undefined ? Math.max(0, Math.min(999, Number(body.sort) || 0)) : prev?.sort ?? 0;
    return { config, secret: Object.keys(secrets).length ? seal(secrets) : null, enabled, testMode, title, sort };
  }

  async adminCreate(req: any, body: any) {
    const c = this.assertAdmin(req);
    const provider = String(body?.provider || '') as Provider;
    if (!PROVIDERS.includes(provider)) throw new BadRequestException('To‘lov turi noto‘g‘ri');
    const v = this.clean(provider, body);
    try {
      const [m] = await this.q<MethodRow>(
        `INSERT INTO payment_methods (center_id, provider, title, enabled, test_mode, config, secret, hook_key, sort)
         VALUES (:c, :p, :t, :e, :tm, CAST(:cfg AS JSONB), :s, :h, :sort) RETURNING *`,
        { c, p: provider, t: v.title, e: v.enabled, tm: v.testMode, cfg: JSON.stringify(v.config), s: v.secret, h: newHookKey(), sort: v.sort },
      );
      return this.shapeAdmin(m);
    } catch (e: any) {
      if (e?.name === 'SequelizeUniqueConstraintError' || /payment_methods_center_gateway|unique/i.test(`${e?.message} ${e?.parent?.message}`)) throw new BadRequestException(`${SPEC[provider].title} allaqachon qo‘shilgan`);
      throw e;
    }
  }

  async adminUpdate(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    const [prev] = await this.q<MethodRow>(`SELECT * FROM payment_methods WHERE id = :id AND center_id = :c`, { id, c });
    if (!prev) throw new NotFoundException('To‘lov turi topilmadi');
    const v = this.clean(prev.provider, body, prev);
    const [m] = await this.q<MethodRow>(
      `UPDATE payment_methods SET title = :t, enabled = :e, test_mode = :tm, config = CAST(:cfg AS JSONB), secret = :s, sort = :sort, updated_at = NOW()
       WHERE id = :id AND center_id = :c RETURNING *`,
      { id, c, t: v.title, e: v.enabled, tm: v.testMode, cfg: JSON.stringify(v.config), s: v.secret, sort: v.sort },
    );
    return this.shapeAdmin(m);
  }

  async adminDelete(req: any, id: number) {
    const c = this.assertAdmin(req);
    const [used] = await this.q(
      `SELECT (SELECT COUNT(*) FROM payment_transactions WHERE method_id = :id) + (SELECT COUNT(*) FROM payment_proofs WHERE method_id = :id) AS n`,
      { id },
    );
    if (Number(used?.n) > 0) throw new BadRequestException('Bu to‘lov turi orqali to‘lovlar bo‘lgan: o‘chirish o‘rniga o‘chirib qo‘ying (yoqilmagan holat)');
    const rows = await this.q(`DELETE FROM payment_methods WHERE id = :id AND center_id = :c RETURNING id`, { id, c });
    if (!rows.length) throw new NotFoundException('To‘lov turi topilmadi');
    return { deleted: true };
  }

  /* ------------------------------------------- methods (students/parents) */
  async publicMethods(req: any, studentId: number) {
    const c = await this.assertPayer(req, studentId);
    if (!(await this.features.get(c)).online_payments) return [];
    const rows = await this.q<MethodRow>(`SELECT * FROM payment_methods WHERE center_id = :c AND enabled ORDER BY sort, id`, { c });
    return rows.map((m) => {
      const kind = m.provider === 'payme' || m.provider === 'click' ? 'redirect' : m.provider === 'card' ? 'card' : 'account';
      const cfg = m.config || {};
      return {
        id: Number(m.id),
        provider: m.provider,
        kind,
        title: m.title || SPEC[m.provider].title,
        test_mode: m.test_mode,
        ...(kind === 'account' ? { account: String(studentId) } : {}),
        ...(kind === 'card'
          ? { card_number: cfg.card_number, card_holder: cfg.card_holder, bank: cfg.bank || null, instructions: cfg.instructions || null }
          : {}),
      };
    });
  }

  /* ----------------------------------------------------- checkout (app) */
  async checkout(req: any, body: any) {
    const studentId = Number(body?.student_id);
    const c = await this.assertPayer(req, studentId);
    await this.assertOnline(c);
    const [m] = await this.q<MethodRow>(
      `SELECT * FROM payment_methods WHERE id = :id AND center_id = :c AND enabled AND provider IN ('payme', 'click')`,
      { id: Number(body?.method_id) || 0, c },
    );
    if (!m) throw new BadRequestException('Bu to‘lov turi mavjud emas');

    const d: any = await this.payments.getStudentDebts(studentId);
    const debts = (d.debts || []).filter((x: any) => x.group_id && Number(x.amount) > 0);
    const want: any[] = Array.isArray(body?.items) ? body.items : [];
    const pick = want.length
      ? debts.filter((x: any) => want.some((w) => Number(w.group_id) === Number(x.group_id) && Number(w.month) === Number(x.month) && Number(w.year) === Number(x.year)))
      : debts;
    if (!pick.length) throw new BadRequestException('To‘lanadigan qarzdorlik yo‘q');
    const items = pick.map((x: any) => ({ group_id: Number(x.group_id), month: Number(x.month), year: Number(x.year), amount: Math.round(Number(x.amount)) }));
    const amount = items.reduce((s: number, i: any) => s + i.amount, 0);
    if (amount < 1000) throw new BadRequestException('To‘lov summasi kamida 1 000 so‘m bo‘lishi kerak');

    const { kind, id } = this.who(req);
    const [o] = await this.q(
      `INSERT INTO payment_orders (center_id, student_id, method_id, provider, amount, items, created_by_kind, created_by_id)
       VALUES (:c, :s, :m, :p, :a, CAST(:items AS JSONB), :k, :u) RETURNING *`,
      { c, s: studentId, m: m.id, p: m.provider, a: amount, items: JSON.stringify(items), k: kind, u: id || null },
    );
    const order = this.order(o);
    const ret = typeof body?.return_url === 'string' && RETURN_URL.test(body.return_url) ? body.return_url.slice(0, 300) : undefined;
    return { order_id: order.id, amount, provider: m.provider, url: this.checkoutUrl(m, order, ret) };
  }

  private checkoutUrl(m: MethodRow, o: OrderRow, ret?: string) {
    const cfg = m.config || {};
    if (m.provider === 'payme') {
      const parts = [`m=${cfg.merchant_id}`, `ac.order_id=${o.id}`, `a=${Math.round(o.amount * 100)}`, 'l=uz'];
      if (ret) parts.push(`c=${ret}`);
      const base = m.test_mode ? 'https://test.paycom.uz' : 'https://checkout.paycom.uz';
      return `${base}/${Buffer.from(parts.join(';'), 'utf8').toString('base64')}`;
    }
    const qs = new URLSearchParams({
      service_id: String(cfg.service_id),
      merchant_id: String(cfg.merchant_id),
      amount: o.amount.toFixed(2),
      transaction_param: String(o.id),
    });
    if (cfg.merchant_user_id) qs.set('merchant_user_id', String(cfg.merchant_user_id));
    if (ret) qs.set('return_url', ret);
    return `https://my.click.uz/services/pay?${qs.toString()}`;
  }

  async orderStatus(req: any, id: number) {
    const [o] = await this.q(`SELECT * FROM payment_orders WHERE id = :id`, { id: Number(id) || 0 });
    if (!o) throw new NotFoundException('Buyurtma topilmadi');
    await this.assertPayer(req, Number(o.student_id));
    return { id: Number(o.id), status: o.status, amount: Number(o.amount), provider: o.provider, paid_at: o.paid_at };
  }

  /* ---------------------------------------------------- card screenshots */
  async createProof(req: any, body: any, file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('To‘lov skrinshotini yuklang');
    const studentId = Number(body?.student_id);
    const c = await this.assertPayer(req, studentId);
    await this.assertOnline(c);
    const [m] = await this.q<MethodRow>(
      `SELECT * FROM payment_methods WHERE id = :id AND center_id = :c AND enabled AND provider = 'card'`,
      { id: Number(body?.method_id) || 0, c },
    );
    if (!m) throw new BadRequestException('Karta orqali to‘lov mavjud emas');
    const amount = Math.round(Number(String(body?.amount ?? '').replace(/\s/g, '')));
    if (!Number.isFinite(amount) || amount < 1000 || amount > 100_000_000) throw new BadRequestException('Summani to‘g‘ri kiriting');
    const [pending] = await this.q(`SELECT COUNT(*)::int AS n FROM payment_proofs WHERE student_id = :s AND status = 'pending'`, { s: studentId });
    if (Number(pending?.n) >= 5) throw new BadRequestException('Tekshirilishi kutilayotgan skrinshotlar ko‘p. Admin tasdiqlashini kuting.');
    const { kind, id } = this.who(req);
    const [p] = await this.q(
      `INSERT INTO payment_proofs (center_id, method_id, student_id, amount, image, note, created_by_kind, created_by_id)
       VALUES (:c, :m, :s, :a, :img, :note, :k, :u) RETURNING *`,
      { c, m: m.id, s: studentId, a: amount, img: file.filename, note: String(body?.note || '').trim().slice(0, 500) || null, k: kind, u: id || null },
    );
    return this.shapeProof(p);
  }

  private shapeProof(p: any) {
    return {
      id: Number(p.id),
      student_id: Number(p.student_id),
      method_id: Number(p.method_id),
      amount: Number(p.amount),
      image: `uploads/payment-proofs/${p.image}`,
      note: p.note,
      status: p.status,
      reject_reason: p.reject_reason,
      created_at: p.created_at,
      reviewed_at: p.reviewed_at,
      ...(p.first_name !== undefined ? { student: { id: Number(p.student_id), first_name: p.first_name, last_name: p.last_name, phone_number: p.phone_number } } : {}),
      ...(p.method_title !== undefined ? { method: { title: p.method_title, card_number: p.card_number } } : {}),
    };
  }

  async myProofs(req: any, studentId: number) {
    await this.assertPayer(req, studentId);
    const rows = await this.q(`SELECT * FROM payment_proofs WHERE student_id = :s ORDER BY id DESC LIMIT 20`, { s: studentId });
    return rows.map((p) => this.shapeProof(p));
  }

  async adminProofs(req: any, status?: string) {
    const c = this.assertAdmin(req);
    const st = ['pending', 'approved', 'rejected'].includes(String(status)) ? String(status) : null;
    const rows = await this.q(
      `SELECT p.*, s.first_name, s.last_name, s.phone_number, COALESCE(m.title, 'Karta') AS method_title, m.config->>'card_number' AS card_number
       FROM payment_proofs p
       LEFT JOIN students s ON s.id = p.student_id
       LEFT JOIN payment_methods m ON m.id = p.method_id
       WHERE p.center_id = :c ${st ? 'AND p.status = :st' : ''}
       ORDER BY (p.status = 'pending') DESC, p.id DESC LIMIT 300`,
      { c, st },
    );
    return rows.map((p) => this.shapeProof(p));
  }

  async approveProof(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    const admin = Number(req.user?.sub ?? req.user?.id) || null;
    let ids: number[] = [];
    const out = await this.db.transaction(async (t) => {
      const [p] = await this.q(`SELECT * FROM payment_proofs WHERE id = :id AND center_id = :c FOR UPDATE`, { id, c }, t);
      if (!p) throw new NotFoundException('Skrinshot topilmadi');
      if (p.status !== 'pending') throw new BadRequestException('Bu skrinshot allaqachon ko‘rib chiqilgan');
      const amount = body?.amount !== undefined && body?.amount !== '' ? Math.round(Number(body.amount)) : Number(p.amount);
      if (!Number.isFinite(amount) || amount < 1000 || amount > 100_000_000) throw new BadRequestException('Summa noto‘g‘ri');
      ids = await this.payments.recordIncoming(
        { studentId: Number(p.student_id), amount, paymentType: 'karta', note: `Karta o‘tkazmasi (skrinshot #${p.id})` },
        t,
      );
      const [u] = await this.q(
        `UPDATE payment_proofs SET status = 'approved', amount = :a, reviewed_by = :r, reviewed_at = NOW(), payment_ids = CAST(:ids AS JSONB)
         WHERE id = :id RETURNING *`,
        { id, a: amount, r: admin, ids: JSON.stringify(ids) },
        t,
      );
      return this.shapeProof(u);
    });
    this.payments.notifyIncoming(ids).catch(() => {});
    return out;
  }

  async rejectProof(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    const reason = String(body?.reason || '').trim().slice(0, 300);
    if (!reason) throw new BadRequestException('Rad etish sababini yozing');
    const [u] = await this.q(
      `UPDATE payment_proofs SET status = 'rejected', reject_reason = :reason, reviewed_by = :r, reviewed_at = NOW()
       WHERE id = :id AND center_id = :c AND status = 'pending' RETURNING *`,
      { id, c, reason, r: Number(req.user?.sub ?? req.user?.id) || null },
    );
    if (!u) throw new BadRequestException('Skrinshot topilmadi yoki allaqachon ko‘rib chiqilgan');
    return this.shapeProof(u);
  }

  async adminTransactions(req: any, provider?: string) {
    const c = this.assertAdmin(req);
    const p = PROVIDERS.includes(provider as Provider) ? provider : null;
    const rows = await this.q(
      `SELECT t.*, s.first_name, s.last_name FROM payment_transactions t
       LEFT JOIN students s ON s.id = t.student_id
       WHERE t.center_id = :c ${p ? 'AND t.provider = :p' : ''}
       ORDER BY t.id DESC LIMIT 300`,
      { c, p },
    );
    return rows.map((r) => {
      const t = this.tx(r);
      return {
        id: t.id,
        provider: t.provider,
        ext_id: t.ext_id,
        order_id: t.order_id,
        amount: t.amount,
        state: t.state,
        status: t.state === 2 ? 'paid' : t.state === 1 ? 'pending' : t.state === -2 ? 'reversed' : 'cancelled',
        created_at: new Date(t.create_time).toISOString(),
        performed_at: t.perform_time ? new Date(t.perform_time).toISOString() : null,
        cancelled_at: t.cancel_time ? new Date(t.cancel_time).toISOString() : null,
        student: { id: t.student_id, first_name: r.first_name, last_name: r.last_name },
      };
    });
  }
}
