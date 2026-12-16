import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService, text } from '../../common/sql-service';
import { forgetBranches } from '../../common/branch-cache';
import { BRANCH_TABLES } from '../../common/branch-schema.service';

export interface BranchInput {
  name?: string;
  location?: string | null;
  phone?: string | null;
  is_main?: boolean;
  sort_order?: number;
}

/** Tables whose rows move with a branch when it is merged into another. */
const MOVABLE = [...BRANCH_TABLES, 'payments', 'admin'] as const;

@Injectable()
export class BranchesService extends SqlService {
  constructor(@InjectConnection() db: Sequelize) {
    super(db);
  }

  private center(req: any): number {
    const c = Number(req?.center_id) || 0;
    if (!c) throw new BadRequestException('Markaz tanlanmagan');
    return c;
  }

  private assertDirector(req: any) {
    const role = req?.user?.role;
    if (role !== 'director' && role !== 'super_admin') throw new ForbiddenException('Filiallarni faqat direktor boshqaradi');
  }

  /** Branches of the caller's center with live head counts. A branch-tied admin sees only theirs. */
  async list(req: any) {
    const centerId = this.center(req);
    const only = req?.branch_locked ? Number(req.branch_id) : null;
    return this.q(
      `SELECT b.id, b.name, b.location, b.phone, b.is_main, b.sort_order,
              (SELECT COUNT(*)::int FROM students s WHERE s.branch_id = b.id) AS students,
              (SELECT COUNT(*)::int FROM students s WHERE s.branch_id = b.id AND s."isActive") AS active_students,
              (SELECT COUNT(*)::int FROM teachers t WHERE t.branch_id = b.id) AS teachers,
              (SELECT COUNT(*)::int FROM groups g WHERE g.branch_id = b.id AND g.closed_at IS NULL) AS groups,
              (SELECT COUNT(*)::int FROM rooms r WHERE r.branch_id = b.id) AS rooms,
              (SELECT COUNT(*)::int FROM admin a WHERE a.branch_id = b.id) AS admins
         FROM center_branches b
        WHERE b.center_id = :c AND (CAST(:only AS BIGINT) IS NULL OR b.id = CAST(:only AS BIGINT))
        ORDER BY b.is_main DESC, b.sort_order ASC, b.id ASC`,
      { c: centerId, only },
    );
  }

  /** What the panel's switcher needs: the branches, the current one, and whether "Barchasi" is allowed. */
  async context(req: any) {
    const branches = await this.list(req);
    const locked = !!req?.branch_locked;
    return {
      branches,
      current_branch_id: req?.branch_id ? Number(req.branch_id) : null,
      locked_branch_id: locked ? Number(req.branch_id) : null,
      can_view_all: !locked,
      can_manage: !locked && ['director', 'super_admin'].includes(req?.user?.role),
    };
  }

  /** Per-branch figures side by side, for the director's "Barchasi" view. */
  async summary(req: any, monthRaw?: any, yearRaw?: any) {
    const centerId = this.center(req);
    if (req?.branch_locked) throw new ForbiddenException('Ruxsat yoʻq');
    const now = new Date();
    const month = Number(monthRaw) >= 1 && Number(monthRaw) <= 12 ? Number(monthRaw) : now.getMonth() + 1;
    const year = Number(yearRaw) >= 2020 && Number(yearRaw) <= 2100 ? Number(yearRaw) : now.getFullYear();
    const rows = await this.q(
      `SELECT b.id, b.name, b.is_main,
              (SELECT COUNT(*)::int FROM students s WHERE s.branch_id = b.id AND s."isActive") AS active_students,
              (SELECT COUNT(*)::int FROM students s WHERE s.branch_id = b.id) AS students,
              (SELECT COUNT(*)::int FROM teachers t WHERE t.branch_id = b.id) AS teachers,
              (SELECT COUNT(*)::int FROM groups g WHERE g.branch_id = b.id AND g.closed_at IS NULL) AS groups,
              (SELECT COALESCE(SUM(p.amount), 0)::float FROM payments p
                WHERE p.branch_id = b.id AND p.month = :m AND p.year = :y
                  AND p.cancelled_at IS NULL AND p.status IN ('paid', 'partial')) AS revenue,
              (SELECT COALESCE(SUM(e.amount), 0)::float FROM expenses e
                WHERE e.branch_id = b.id
                  AND EXTRACT(MONTH FROM COALESCE(e.date, e.created_at)) = :m
                  AND EXTRACT(YEAR FROM COALESCE(e.date, e.created_at)) = :y) AS expenses
         FROM center_branches b
        WHERE b.center_id = :c
        ORDER BY b.is_main DESC, b.sort_order ASC, b.id ASC`,
      { c: centerId, m: month, y: year },
    );
    return { month, year, branches: rows };
  }

  private clean(dto: BranchInput, creating: boolean) {
    const out: Record<string, any> = {};
    if (creating || dto.name !== undefined) {
      const name = text(dto.name, 120);
      if (!name) throw new BadRequestException('Filial nomini kiriting');
      out.name = name;
    }
    if (dto.location !== undefined) out.location = text(dto.location, 255) || null;
    if (dto.phone !== undefined) out.phone = text(dto.phone, 40) || null;
    if (dto.sort_order !== undefined) out.sort_order = Math.max(0, Math.min(1000, Number(dto.sort_order) || 0));
    return out;
  }

  private async nameTaken(centerId: number, name: string, exceptId?: number) {
    const row = await this.one(
      `SELECT id FROM center_branches WHERE center_id = :c AND lower(name) = lower(:n) AND (CAST(:x AS BIGINT) IS NULL OR id <> CAST(:x AS BIGINT))`,
      { c: centerId, n: name, x: exceptId ?? null },
    );
    if (row) throw new ConflictException('Bunday nomli filial allaqachon bor');
  }

  async create(req: any, dto: BranchInput) {
    this.assertDirector(req);
    const centerId = this.center(req);
    const v = this.clean(dto, true);
    await this.nameTaken(centerId, v.name);
    const row = await this.one(
      `INSERT INTO center_branches (center_id, name, location, phone, is_main, sort_order, "createdAt", "updatedAt")
       VALUES (:c, :name, :location, :phone,
               NOT EXISTS (SELECT 1 FROM center_branches WHERE center_id = :c), :sort, NOW(), NOW())
       RETURNING id`,
      { c: centerId, name: v.name, location: v.location ?? null, phone: v.phone ?? null, sort: v.sort_order ?? 0 },
    );
    forgetBranches(centerId);
    return this.get(req, Number(row.id));
  }

  async get(req: any, id: number) {
    const centerId = this.center(req);
    const all = await this.list({ ...req, branch_locked: false });
    const b = all.find((x: any) => Number(x.id) === Number(id));
    if (!b || !centerId) throw new NotFoundException('Filial topilmadi');
    return b;
  }

  private async own(centerId: number, id: number) {
    const b = await this.one(`SELECT id, center_id, is_main FROM center_branches WHERE id = :id`, { id });
    if (!b || Number(b.center_id) !== centerId) throw new NotFoundException('Filial topilmadi');
    return b;
  }

  async update(req: any, id: number, dto: BranchInput) {
    this.assertDirector(req);
    const centerId = this.center(req);
    await this.own(centerId, id);
    const v = this.clean(dto, false);
    if (v.name) await this.nameTaken(centerId, v.name, id);
    await this.db.transaction(async (t) => {
      if (dto.is_main === true) {
        await this.exec(`UPDATE center_branches SET is_main = false WHERE center_id = :c AND id <> :id`, { c: centerId, id }, t);
        await this.exec(`UPDATE center_branches SET is_main = true, "updatedAt" = NOW() WHERE id = :id`, { id }, t);
      }
      const sets = Object.keys(v).map((k) => `"${k}" = :${k}`);
      if (sets.length) {
        await this.exec(`UPDATE center_branches SET ${sets.join(', ')}, "updatedAt" = NOW() WHERE id = :id`, { ...v, id }, t);
      }
    });
    forgetBranches(centerId);
    return this.get(req, id);
  }

  /**
   * Deletes a branch. One with people or money in it needs `moveTo`: everything moves there first
   * (students, teachers, groups, rooms, payments, expenses, leads, admins), in one transaction.
   */
  async remove(req: any, id: number, moveToRaw?: any) {
    this.assertDirector(req);
    const centerId = this.center(req);
    const b = await this.own(centerId, id);
    const total = await this.one(`SELECT COUNT(*)::int AS n FROM center_branches WHERE center_id = :c`, { c: centerId });
    if (Number(total?.n) <= 1) throw new BadRequestException('Oxirgi filialni oʻchirib boʻlmaydi');

    const counts = await this.one(
      `SELECT ${MOVABLE.map((t) => `(SELECT COUNT(*)::int FROM "${t}" WHERE branch_id = :id) AS "${t}"`).join(', ')}`,
      { id },
    );
    const used = Object.values(counts || {}).some((n) => Number(n) > 0);
    const moveTo = Number(moveToRaw) || 0;
    if (used && !moveTo) {
      throw new ConflictException({ message: 'FILIAL_BOSH_EMAS', counts });
    }
    if (moveTo) {
      if (moveTo === id) throw new BadRequestException('Boshqa filialni tanlang');
      await this.own(centerId, moveTo);
    }

    await this.db.transaction(async (t) => {
      // At most one main branch per center: clear this one before handing the role on.
      if (b.is_main) await this.exec(`UPDATE center_branches SET is_main = false WHERE id = :id`, { id }, t);
      if (moveTo) {
        for (const table of MOVABLE) {
          await this.exec(`UPDATE "${table}" SET branch_id = :to WHERE branch_id = :id`, { to: moveTo, id }, t);
        }
        if (b.is_main) await this.exec(`UPDATE center_branches SET is_main = true WHERE id = :to`, { to: moveTo }, t);
      } else if (b.is_main) {
        await this.exec(
          `UPDATE center_branches SET is_main = true
            WHERE id = (SELECT MIN(id) FROM center_branches WHERE center_id = :c AND id <> :id)`,
          { c: centerId, id },
          t,
        );
      }
      await this.exec(`DELETE FROM center_branches WHERE id = :id`, { id }, t);
    });
    forgetBranches(centerId);
    return { deleted: true, moved_to: moveTo || null };
  }
}
