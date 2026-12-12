import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { QueryTypes, Sequelize } from 'sequelize';

export type Kind = 'super_admin' | 'admin' | 'teacher' | 'parent' | 'student' | '';

export interface Who {
  kind: Kind;
  id: number;
  centerId: number;
}

/**
 * Raw-SQL base for the newer modules (coins, homework, units). Production runs without
 * sequelize sync, so these modules create their own tables idempotently and query them directly.
 */
export abstract class SqlService {
  protected constructor(protected readonly db: Sequelize) {}

  q<T = any>(sql: string, replacements: Record<string, any> = {}, transaction?: any): Promise<T[]> {
    return this.db.query(sql, { replacements, type: QueryTypes.SELECT, transaction }) as Promise<T[]>;
  }

  async one<T = any>(sql: string, replacements: Record<string, any> = {}, transaction?: any): Promise<T | undefined> {
    return (await this.q<T>(sql, replacements, transaction))[0];
  }

  async exec(sql: string, replacements: Record<string, any> = {}, transaction?: any) {
    await this.db.query(sql, { replacements, transaction });
  }

  who(req: any): Who {
    return {
      kind: String(req?.user?.principal || '') as Kind,
      id: Number(req?.user?.sub ?? req?.user?.id) || 0,
      centerId: Number(req?.center_id) || 0,
    };
  }

  isAdmin(req: any) {
    const k = this.who(req).kind;
    return k === 'admin' || k === 'super_admin';
  }

  /** Center admin (or super admin acting inside a center). */
  assertAdmin(req: any): number {
    const { kind, centerId } = this.who(req);
    if (kind !== 'admin' && kind !== 'super_admin') throw new ForbiddenException('Faqat o‘quv markaz administratori uchun');
    if (!centerId) throw new BadRequestException('Markaz tanlanmagan');
    return centerId;
  }

  assertSuper(req: any) {
    if (this.who(req).kind !== 'super_admin') throw new ForbiddenException('Faqat super admin uchun');
  }

  /** Admin or teacher of the center. */
  assertStaff(req: any): number {
    const { kind, centerId } = this.who(req);
    if (!['admin', 'super_admin', 'teacher'].includes(kind)) throw new ForbiddenException('Faqat xodimlar uchun');
    if (!centerId) throw new BadRequestException('Markaz tanlanmagan');
    return centerId;
  }

  /** A group of the caller's center; teachers only their own groups. */
  async assertGroup(req: any, groupId: number) {
    const { kind, id, centerId } = this.who(req);
    if (!Number.isInteger(groupId) || groupId <= 0) throw new BadRequestException('group_id noto‘g‘ri');
    const g = await this.one(`SELECT id, center_id, teacher_id, support_teacher_id, name, level_id FROM groups WHERE id = :g`, { g: groupId });
    if (!g || Number(g.center_id) !== centerId) throw new NotFoundException('Guruh topilmadi');
    if (kind === 'admin' || kind === 'super_admin') return g;
    if (kind === 'teacher' && (Number(g.teacher_id) === id || Number(g.support_teacher_id) === id)) return g;
    if (kind === 'student') {
      const m = await this.one(`SELECT 1 AS ok FROM group_students WHERE group_id = :g AND student_id = :s AND left_date IS NULL`, { g: groupId, s: id });
      if (m) return g;
    }
    if (kind === 'parent') {
      const m = await this.one(
        `SELECT 1 AS ok FROM group_students gs JOIN parent_students ps ON ps.student_id = gs.student_id
         WHERE gs.group_id = :g AND ps.parent_id = :p AND gs.left_date IS NULL`,
        { g: groupId, p: id },
      );
      if (m) return g;
    }
    throw new ForbiddenException('Bu guruhga ruxsat yo‘q');
  }

  /**
   * Which student a request is about: the student themself, a parent's child, or (staff) any
   * student of the center. Teachers only students of their groups.
   */
  async resolveStudent(req: any, studentIdRaw?: any): Promise<{ studentId: number; centerId: number }> {
    const { kind, id, centerId } = this.who(req);
    const asked = Number(studentIdRaw) || 0;
    const studentId = kind === 'student' ? id : asked;
    if (!studentId) throw new BadRequestException('student_id kerak');
    const s = await this.one(`SELECT id, center_id FROM students WHERE id = :id`, { id: studentId });
    if (!s || Number(s.center_id) !== centerId) throw new NotFoundException('O‘quvchi topilmadi');
    if (kind === 'student') {
      if (asked && asked !== id) throw new ForbiddenException('Faqat o‘zingizning ma’lumotlaringiz');
      return { studentId, centerId };
    }
    if (kind === 'admin' || kind === 'super_admin') return { studentId, centerId };
    if (kind === 'parent') {
      const link = await this.one(`SELECT 1 AS ok FROM parent_students WHERE parent_id = :p AND student_id = :s`, { p: id, s: studentId });
      if (link) return { studentId, centerId };
    }
    if (kind === 'teacher') {
      const link = await this.one(
        `SELECT 1 AS ok FROM group_students gs JOIN groups g ON g.id = gs.group_id
         WHERE gs.student_id = :s AND (g.teacher_id = :t OR g.support_teacher_id = :t)`,
        { s: studentId, t: id },
      );
      if (link) return { studentId, centerId };
    }
    throw new ForbiddenException('Bu o‘quvchiga ruxsat yo‘q');
  }
}

/** Integer in range or a 400. */
export function int(v: any, name: string, min = 0, max = 2_000_000_000): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new BadRequestException(`${name} noto‘g‘ri`);
  return n;
}

/** Trimmed text with a length cap; '' when empty. */
export function text(v: any, max = 500): string {
  return String(v ?? '').trim().slice(0, max);
}
