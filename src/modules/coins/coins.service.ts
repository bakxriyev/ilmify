import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize, Transaction } from 'sequelize';
import { int, SqlService, text } from '../../common/sql-service';
import { FeaturesService } from '../features/features.service';

const round2 = (n: number) => Math.round(n * 100) / 100;

@Injectable()
export class CoinsService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('Coins');

  constructor(@InjectConnection() db: Sequelize, private readonly features: FeaturesService) {
    super(db);
  }

  async onModuleInit() {
    const sql = [
      `CREATE TABLE IF NOT EXISTS coin_ledger (
        id BIGSERIAL PRIMARY KEY,
        center_id INTEGER NOT NULL,
        student_id BIGINT NOT NULL,
        delta NUMERIC(12,2) NOT NULL,
        reason VARCHAR(200),
        ref_type VARCHAR(32) NOT NULL,
        ref_id VARCHAR(80) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      // One award per thing per student: answering the same question twice never pays twice.
      `CREATE UNIQUE INDEX IF NOT EXISTS coin_ledger_once ON coin_ledger (ref_type, ref_id, student_id)`,
      `CREATE INDEX IF NOT EXISTS coin_ledger_student ON coin_ledger (student_id)`,
      `CREATE INDEX IF NOT EXISTS coin_ledger_center ON coin_ledger (center_id)`,
      `CREATE TABLE IF NOT EXISTS coin_products (
        id SERIAL PRIMARY KEY,
        center_id INTEGER NOT NULL,
        name VARCHAR(160) NOT NULL,
        category VARCHAR(60),
        description TEXT,
        image VARCHAR(255),
        price INTEGER NOT NULL,
        stock INTEGER NOT NULL DEFAULT 0,
        active BOOLEAN NOT NULL DEFAULT true,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`,
      `CREATE INDEX IF NOT EXISTS coin_products_center ON coin_products (center_id)`,
      `CREATE TABLE IF NOT EXISTS coin_orders (
        id SERIAL PRIMARY KEY,
        center_id INTEGER NOT NULL,
        student_id BIGINT NOT NULL,
        product_id INTEGER NOT NULL,
        product_name VARCHAR(160) NOT NULL,
        price INTEGER NOT NULL,
        qty INTEGER NOT NULL DEFAULT 1,
        status VARCHAR(16) NOT NULL DEFAULT 'pending',
        note VARCHAR(300),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        handled_at TIMESTAMPTZ,
        handled_by INTEGER
      )`,
      `CREATE INDEX IF NOT EXISTS coin_orders_center ON coin_orders (center_id, status)`,
      `CREATE INDEX IF NOT EXISTS coin_orders_student ON coin_orders (student_id)`,
    ];
    for (const s of sql) await this.exec(s);
  }

  /* ---------------------------------------------------------------- ledger */

  /**
   * Adds coins once per (refType, refId, student). Coins are counted even while the center has the
   * coin system switched off, so switching it on later shows what students already earned.
   */
  async award(o: { centerId: number; studentId: number; delta: number; reason: string; refType: string; refId: string }, t?: Transaction) {
    const delta = round2(o.delta);
    if (!delta) return false;
    const rows = await this.q(
      `INSERT INTO coin_ledger (center_id, student_id, delta, reason, ref_type, ref_id)
       VALUES (:c, :s, :d, :r, :rt, :ri) ON CONFLICT (ref_type, ref_id, student_id) DO NOTHING RETURNING id`,
      { c: o.centerId, s: o.studentId, d: delta, r: o.reason.slice(0, 200), rt: o.refType, ri: o.refId },
      t,
    );
    if (rows.length) await this.mirror(o.studentId, t);
    return rows.length > 0;
  }

  async balance(studentId: number, t?: Transaction): Promise<number> {
    const r = await this.one(`SELECT COALESCE(SUM(delta), 0) AS b FROM coin_ledger WHERE student_id = :s`, { s: studentId }, t);
    return round2(Number(r?.b) || 0);
  }

  /** Keeps the legacy student_coins.coins (old leaderboard) equal to the ledger. */
  private async mirror(studentId: number, t?: Transaction) {
    try {
      await this.exec(
        `INSERT INTO student_coins (student_id, coins, scores, "createdAt", "updatedAt")
         SELECT :s, 0, 0, NOW(), NOW() WHERE NOT EXISTS (SELECT 1 FROM student_coins WHERE student_id = :s)`,
        { s: studentId },
        t,
      );
      await this.exec(
        `UPDATE student_coins SET coins = (SELECT FLOOR(COALESCE(SUM(delta), 0)) FROM coin_ledger WHERE student_id = :s), "updatedAt" = NOW() WHERE student_id = :s`,
        { s: studentId },
        t,
      );
    } catch (e: any) {
      this.log.warn(`student_coins mirror: ${e.message}`);
    }
  }

  private async ranks(studentId: number, centerId: number) {
    const branch = await this.one(
      `WITH b AS (
         SELECT s.id, COALESCE((SELECT SUM(delta) FROM coin_ledger l WHERE l.student_id = s.id), 0) AS bal
           FROM students s WHERE s.center_id = :c
       )
       SELECT 1 + (SELECT COUNT(*) FROM b WHERE bal > (SELECT bal FROM b WHERE id = :s)) AS rank, (SELECT COUNT(*) FROM b) AS total`,
      { c: centerId, s: studentId },
    );
    const group = await this.one(
      `WITH g AS (
         SELECT gs.group_id FROM group_students gs WHERE gs.student_id = :s AND gs.left_date IS NULL ORDER BY gs.id DESC LIMIT 1
       ), b AS (
         SELECT gs.student_id AS id, COALESCE((SELECT SUM(delta) FROM coin_ledger l WHERE l.student_id = gs.student_id), 0) AS bal
           FROM group_students gs WHERE gs.group_id = (SELECT group_id FROM g) AND gs.left_date IS NULL
       )
       SELECT 1 + (SELECT COUNT(*) FROM b WHERE bal > COALESCE((SELECT bal FROM b WHERE id = :s), 0)) AS rank, (SELECT COUNT(*) FROM b) AS total`,
      { s: studentId },
    );
    return {
      branch: { rank: Number(branch?.rank) || 1, total: Number(branch?.total) || 1 },
      group: { rank: Number(group?.rank) || 1, total: Number(group?.total) || 0 },
    };
  }

  /* --------------------------------------------------------------- student */

  async me(req: any, studentIdRaw?: any) {
    const { studentId, centerId } = await this.resolveStudent(req, studentIdRaw);
    const f = await this.features.get(centerId);
    const [bal, totals, history, ranks] = await Promise.all([
      this.balance(studentId),
      this.one(
        `SELECT COALESCE(SUM(delta) FILTER (WHERE delta > 0), 0) AS earned, COALESCE(-SUM(delta) FILTER (WHERE delta < 0), 0) AS spent
           FROM coin_ledger WHERE student_id = :s`,
        { s: studentId },
      ),
      this.q(`SELECT id, delta, reason, ref_type, created_at FROM coin_ledger WHERE student_id = :s ORDER BY id DESC LIMIT 40`, { s: studentId }),
      this.ranks(studentId, centerId),
    ]);
    return {
      enabled: f.coins,
      balance: Math.floor(bal),
      earned: Math.floor(Number(totals?.earned) || 0),
      spent: Math.floor(Number(totals?.spent) || 0),
      ranks,
      history: history.map((h) => ({ id: Number(h.id), delta: round2(Number(h.delta)), reason: h.reason, type: h.ref_type, created_at: h.created_at })),
    };
  }

  private shapeProduct(p: any) {
    return {
      id: Number(p.id),
      name: p.name,
      category: p.category || null,
      description: p.description || null,
      image: p.image ? `uploads/market/${p.image}` : null,
      price: Number(p.price),
      stock: Number(p.stock),
      active: !!p.active,
      sort: Number(p.sort) || 0,
    };
  }

  async market(req: any, studentIdRaw?: any) {
    const { studentId, centerId } = await this.resolveStudent(req, studentIdRaw);
    const f = await this.features.get(centerId);
    if (!f.coins) return { enabled: false, balance: 0, categories: [], products: [] };
    const rows = await this.q(`SELECT * FROM coin_products WHERE center_id = :c AND active ORDER BY sort, id`, { c: centerId });
    const products = rows.map((p) => this.shapeProduct(p));
    const categories = [...new Set(products.map((p) => p.category).filter(Boolean))];
    return { enabled: true, balance: Math.floor(await this.balance(studentId)), categories, products };
  }

  async buy(req: any, body: any) {
    const { studentId, centerId } = await this.resolveStudent(req, body?.student_id);
    const { kind } = this.who(req);
    if (kind !== 'student' && kind !== 'parent') throw new ForbiddenException('Xaridni o‘quvchi yoki ota-ona qiladi');
    const f = await this.features.get(centerId);
    if (!f.coins) throw new ForbiddenException('Coin tizimi bu markazda yoqilmagan');
    const productId = int(body?.product_id, 'product_id', 1);
    return this.db.transaction(async (t) => {
      // One purchase at a time per student, so two quick taps cannot spend the same coins twice.
      await this.exec(`SELECT pg_advisory_xact_lock(91001, :s)`, { s: studentId }, t);
      const p = await this.one(`SELECT * FROM coin_products WHERE id = :id AND center_id = :c FOR UPDATE`, { id: productId, c: centerId }, t);
      if (!p || !p.active) throw new NotFoundException('Mahsulot topilmadi');
      if (Number(p.stock) <= 0) throw new BadRequestException('Mahsulot tugagan');
      const bal = await this.balance(studentId, t);
      if (bal < Number(p.price)) throw new BadRequestException(`Coin yetarli emas: kerak ${p.price}, sizda ${Math.floor(bal)}`);
      const order = await this.one(
        `INSERT INTO coin_orders (center_id, student_id, product_id, product_name, price, qty)
         VALUES (:c, :s, :p, :n, :price, 1) RETURNING *`,
        { c: centerId, s: studentId, p: productId, n: p.name, price: Number(p.price) },
        t,
      );
      await this.exec(`UPDATE coin_products SET stock = stock - 1, updated_at = NOW() WHERE id = :id`, { id: productId }, t);
      await this.award({ centerId, studentId, delta: -Number(p.price), reason: `Xarid: ${p.name}`, refType: 'order', refId: String(order.id) }, t);
      return { order: this.shapeOrder(order), balance: Math.floor(await this.balance(studentId, t)) };
    });
  }

  private shapeOrder(o: any) {
    return {
      id: Number(o.id),
      student_id: Number(o.student_id),
      product_id: Number(o.product_id),
      product_name: o.product_name,
      price: Number(o.price),
      status: o.status,
      note: o.note || null,
      created_at: o.created_at,
      handled_at: o.handled_at,
      ...(o.first_name !== undefined ? { student: { id: Number(o.student_id), first_name: o.first_name, last_name: o.last_name, phone_number: o.phone_number } } : {}),
      ...(o.image !== undefined ? { image: o.image ? `uploads/market/${o.image}` : null } : {}),
    };
  }

  async myOrders(req: any, studentIdRaw?: any) {
    const { studentId } = await this.resolveStudent(req, studentIdRaw);
    const rows = await this.q(
      `SELECT o.*, p.image FROM coin_orders o LEFT JOIN coin_products p ON p.id = o.product_id WHERE o.student_id = :s ORDER BY o.id DESC LIMIT 50`,
      { s: studentId },
    );
    return rows.map((o) => this.shapeOrder(o));
  }

  async leaderboard(req: any, scope: string, groupIdRaw?: any) {
    const { centerId, kind, id } = this.who(req);
    if (!centerId) throw new BadRequestException('Markaz tanlanmagan');
    let groupId = Number(groupIdRaw) || 0;
    if (scope === 'group' && !groupId && kind === 'student') {
      const g = await this.one(`SELECT group_id FROM group_students WHERE student_id = :s AND left_date IS NULL ORDER BY id DESC LIMIT 1`, { s: id });
      groupId = Number(g?.group_id) || 0;
    }
    if (scope === 'group' && groupId) await this.assertGroup(req, groupId);
    const rows = await this.q(
      scope === 'group' && groupId
        ? `SELECT s.id, s.first_name, s.last_name, s.photo, COALESCE(SUM(l.delta), 0) AS bal
             FROM group_students gs JOIN students s ON s.id = gs.student_id
             LEFT JOIN coin_ledger l ON l.student_id = s.id
            WHERE gs.group_id = :g AND gs.left_date IS NULL
            GROUP BY s.id ORDER BY bal DESC, s.first_name LIMIT 100`
        : `SELECT s.id, s.first_name, s.last_name, s.photo, COALESCE(SUM(l.delta), 0) AS bal
             FROM students s LEFT JOIN coin_ledger l ON l.student_id = s.id
            WHERE s.center_id = :c
            GROUP BY s.id ORDER BY bal DESC, s.first_name LIMIT 100`,
      { c: centerId, g: groupId },
    );
    return rows.map((r, i) => ({
      rank: i + 1,
      student_id: Number(r.id),
      name: [r.first_name, r.last_name ? `${String(r.last_name)[0]}.` : ''].filter(Boolean).join(' '),
      image: r.photo || null,
      coins: Math.floor(Number(r.bal) || 0),
    }));
  }

  /**
   * "Reyting": the whole center, one branch, or one group, by coins earned (what was spent in the
   * market does not push anybody down). Only people who study now: a trial or a former student is not
   * in it. The caller's own place comes separately, so it is known even below the first hundred.
   */
  async ranking(req: any, query: any) {
    const { kind, id, centerId } = this.who(req);
    if (!centerId) throw new BadRequestException('Markaz tanlanmagan');
    const learner = kind === 'student' || kind === 'parent';
    const me = kind === 'student' ? id : kind === 'parent' || Number(query?.student_id) ? (await this.resolveStudent(req, query?.student_id)).studentId : 0;

    const branches = await this.q(`SELECT id::int AS id, name FROM center_branches WHERE center_id = :c ORDER BY is_main DESC, sort_order, id`, { c: centerId });
    const mine = me
      ? await this.q(
          `SELECT g.id::int AS id, g.name, g.branch_id::int AS branch_id FROM group_students gs JOIN groups g ON g.id = gs.group_id
            WHERE gs.student_id = :s AND gs.left_date IS NULL AND NOT COALESCE(gs.is_trial, FALSE) AND g.center_id = :c ORDER BY gs.id DESC`,
          { s: me, c: centerId },
        )
      : [];
    const groups = learner || me
      ? mine
      : await this.q(
          `SELECT id::int AS id, name, branch_id::int AS branch_id FROM groups WHERE center_id = :c AND closed_at IS NULL ${kind === 'teacher' ? 'AND (teacher_id = :t OR support_teacher_id = :t)' : ''} ORDER BY name`,
          { c: centerId, t: id },
        );

    let scope = ['all', 'branch', 'group'].includes(query?.scope) ? (query.scope as 'all' | 'branch' | 'group') : 'all';
    let branch = 0;
    let group = 0;
    if (scope === 'branch') {
      branch = Number(query?.branch_id) || mine[0]?.branch_id || branches[0]?.id || 0;
      if (branch && !branches.some((b) => b.id === branch)) throw new NotFoundException('Filial topilmadi');
      if (!branch) scope = 'all';
    } else if (scope === 'group') {
      group = Number(query?.group_id) || groups[0]?.id || 0;
      if (group) await this.assertGroup(req, group);
    }

    const rows =
      scope === 'group' && !group
        ? []
        : await this.q(
            `WITH people AS (
               SELECT gs.student_id AS id, (ARRAY_AGG(g.name ORDER BY gs.id DESC))[1] AS group_name
                 FROM group_students gs JOIN groups g ON g.id = gs.group_id
                WHERE g.center_id = :c AND gs.left_date IS NULL AND NOT COALESCE(gs.is_trial, FALSE)
                  ${scope === 'group' ? 'AND g.id = :g' : scope === 'branch' ? 'AND g.branch_id = :b' : ''}
                GROUP BY gs.student_id
             ), scored AS (
               SELECT s.id::int AS id, s.first_name, s.last_name, s.photo, p.group_name,
                      GREATEST(0, FLOOR(COALESCE((SELECT SUM(l.delta) FROM coin_ledger l WHERE l.student_id = s.id AND l.center_id = :c AND l.ref_type NOT IN ('order', 'order_refund')), 0)))::int AS score
                 FROM people p JOIN students s ON s.id = p.id AND s.center_id = :c
             ), placed AS (
               SELECT scored.*, (RANK() OVER (ORDER BY score DESC))::int AS place, (ROW_NUMBER() OVER (ORDER BY score DESC, first_name, id))::int AS n, (COUNT(*) OVER ())::int AS total FROM scored
             )
             SELECT * FROM placed WHERE n <= 100 OR id = :me ORDER BY n`,
            { c: centerId, g: group, b: branch, me },
          );
    const shape = (r: any) => ({
      // Nobody has a place before the first coin.
      place: r.score > 0 ? r.place : null,
      student_id: r.id,
      // Other people's surnames stay with their center: a learner sees the first letter.
      first_name: r.first_name,
      last_name: !r.last_name || r.last_name === '-' ? '' : learner && r.id !== me ? `${String(r.last_name).trim()[0]}.` : r.last_name,
      photo: r.photo || null,
      group: r.group_name,
      score: r.score,
      me: r.id === me,
    });
    const own = rows.find((r) => r.id === me);
    return {
      scope,
      branch_id: branch || null,
      group_id: group || null,
      total: rows[0]?.total || 0,
      branches: branches.map((b) => ({ ...b, mine: mine.some((g) => g.branch_id === b.id) })),
      groups: groups.map((g) => ({ id: g.id, name: g.name })),
      me: me ? { ...(own ? shape(own) : { place: null, score: 0 }), listed: !!own, balance: Math.max(0, Math.floor(await this.balance(me))) } : null,
      items: rows.filter((r) => r.n <= 100).map(shape),
    };
  }

  /* ----------------------------------------------------------------- admin */

  async adminOrders(req: any, status?: string) {
    const c = this.assertAdmin(req);
    const st = ['pending', 'delivered', 'cancelled'].includes(String(status)) ? String(status) : null;
    const rows = await this.q(
      `SELECT o.*, s.first_name, s.last_name, s.phone_number, p.image
         FROM coin_orders o LEFT JOIN students s ON s.id = o.student_id LEFT JOIN coin_products p ON p.id = o.product_id
        WHERE o.center_id = :c ${st ? 'AND o.status = :st' : ''}
        ORDER BY (o.status = 'pending') DESC, o.id DESC LIMIT 300`,
      { c, st },
    );
    return rows.map((o) => this.shapeOrder(o));
  }

  async deliver(req: any, id: number) {
    const c = this.assertAdmin(req);
    const o = await this.one(
      `UPDATE coin_orders SET status = 'delivered', handled_at = NOW(), handled_by = :a WHERE id = :id AND center_id = :c AND status = 'pending' RETURNING *`,
      { id, c, a: this.who(req).id || null },
    );
    if (!o) throw new BadRequestException('Buyurtma topilmadi yoki allaqachon ko‘rib chiqilgan');
    return this.shapeOrder(o);
  }

  async cancelOrder(req: any, id: number, body: any) {
    const c = this.assertAdmin(req);
    return this.db.transaction(async (t) => {
      const o = await this.one(`SELECT * FROM coin_orders WHERE id = :id AND center_id = :c FOR UPDATE`, { id, c }, t);
      if (!o || o.status !== 'pending') throw new BadRequestException('Buyurtma topilmadi yoki allaqachon ko‘rib chiqilgan');
      const u = await this.one(
        `UPDATE coin_orders SET status = 'cancelled', note = :n, handled_at = NOW(), handled_by = :a WHERE id = :id RETURNING *`,
        { id, n: text(body?.reason, 300) || null, a: this.who(req).id || null },
        t,
      );
      await this.exec(`UPDATE coin_products SET stock = stock + 1, updated_at = NOW() WHERE id = :p`, { p: o.product_id }, t);
      await this.award({ centerId: c, studentId: Number(o.student_id), delta: Number(o.price), reason: `Qaytarildi: ${o.product_name}`, refType: 'order_refund', refId: String(o.id) }, t);
      return this.shapeOrder(u);
    });
  }

  /** The admin's own center (throws for anyone else). */
  adminCenter(req: any): number {
    return this.assertAdmin(req);
  }

  async adminProducts(req: any) {
    const c = this.assertAdmin(req);
    return this.productsOf(c);
  }

  /** Teacher or admin gives (or takes) coins by hand, e.g. for activity in class. */
  async grant(req: any, body: any) {
    const c = this.assertStaff(req);
    const { studentId } = await this.resolveStudent(req, body?.student_id);
    const amount = Number(body?.amount);
    if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 1000) throw new BadRequestException('Coin miqdori -1000 dan 1000 gacha bo‘lishi kerak');
    const by = this.isAdmin(req) ? 'Administrator' : 'Ustoz';
    const reason = text(body?.reason, 160) || (amount > 0 ? `${by} tomonidan` : `${by} tomonidan olib qo‘yildi`);
    if (amount < 0 && (await this.balance(studentId)) + amount < 0) throw new BadRequestException('O‘quvchida bunchalik coin yo‘q');
    const { kind, id } = this.who(req);
    await this.award({ centerId: c, studentId, delta: amount, reason, refType: 'grant', refId: `${kind}:${id}:${Date.now()}` });
    return { balance: Math.floor(await this.balance(studentId)) };
  }

  /* ----------------------------------------------------------- super admin */

  private async productsOf(centerId: number) {
    const rows = await this.q(`SELECT * FROM coin_products WHERE center_id = :c ORDER BY sort, id`, { c: centerId });
    return rows.map((p) => this.shapeProduct(p));
  }

  async superProducts(centerId: number) {
    await this.assertCenter(centerId);
    return this.productsOf(centerId);
  }

  private async assertCenter(centerId: number) {
    const c = await this.one(`SELECT id FROM education_centers WHERE id = :c`, { c: centerId });
    if (!c) throw new NotFoundException('Markaz topilmadi');
  }

  private cleanProduct(body: any, partial: boolean) {
    const out: any = {};
    if (!partial || 'name' in body) {
      out.name = text(body?.name, 160);
      if (!out.name) throw new BadRequestException('Mahsulot nomini yozing');
    }
    if ('category' in body) out.category = text(body.category, 60) || null;
    if ('description' in body) out.description = text(body.description, 2000) || null;
    if (!partial || 'price' in body) out.price = int(body?.price, 'Narx', 1, 10_000_000);
    if (!partial || 'stock' in body) out.stock = int(body?.stock ?? 0, 'Soni', 0, 1_000_000);
    if ('active' in body) out.active = body.active === true || body.active === 'true';
    if ('sort' in body) out.sort = int(body.sort, 'Tartib', 0, 9999);
    return out;
  }

  async createProduct(centerId: number, body: any, file?: Express.Multer.File) {
    await this.assertCenter(centerId);
    const v = this.cleanProduct(body || {}, false);
    const p = await this.one(
      `INSERT INTO coin_products (center_id, name, category, description, image, price, stock, active, sort)
       VALUES (:c, :name, :category, :description, :image, :price, :stock, :active, :sort) RETURNING *`,
      {
        c: centerId,
        name: v.name,
        category: v.category ?? null,
        description: v.description ?? null,
        image: file?.filename || null,
        price: v.price,
        stock: v.stock,
        active: v.active ?? true,
        sort: v.sort ?? 0,
      },
    );
    return this.shapeProduct(p);
  }

  async updateProduct(centerId: number, id: number, body: any, file?: Express.Multer.File) {
    const v = this.cleanProduct(body || {}, true);
    if (file) v.image = file.filename;
    if (body?.remove_image === true || body?.remove_image === 'true') v.image = null;
    const keys = Object.keys(v);
    if (!keys.length) throw new BadRequestException('O‘zgartirish yo‘q');
    const p = await this.one(
      `UPDATE coin_products SET ${keys.map((k) => `${k} = :${k}`).join(', ')}, updated_at = NOW() WHERE id = :id AND center_id = :c RETURNING *`,
      { ...v, id, c: centerId },
    );
    if (!p) throw new NotFoundException('Mahsulot topilmadi');
    return this.shapeProduct(p);
  }

  async deleteProduct(centerId: number, id: number) {
    const used = await this.one(`SELECT COUNT(*) AS n FROM coin_orders WHERE product_id = :id`, { id });
    if (Number(used?.n) > 0) {
      // Orders keep pointing at it: hide it instead.
      await this.exec(`UPDATE coin_products SET active = false, updated_at = NOW() WHERE id = :id AND center_id = :c`, { id, c: centerId });
      return { deleted: false, hidden: true };
    }
    const r = await this.q(`DELETE FROM coin_products WHERE id = :id AND center_id = :c RETURNING id`, { id, c: centerId });
    if (!r.length) throw new NotFoundException('Mahsulot topilmadi');
    return { deleted: true };
  }
}
