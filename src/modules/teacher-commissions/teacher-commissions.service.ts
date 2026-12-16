import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op } from 'sequelize';
import { TeacherCommissionModel } from './entities/teacher-commission.entity';
import { CreateTeacherCommissionDto } from './dto/create-teacher-commission.dto';
import { UpdateTeacherCommissionDto } from './dto/update-teacher-commission.dto';
import { TeacherModel } from '../teachers';
import { PaymentModel, PaymentStatus } from '../payments/entities/payment.entity';
import { GroupModel } from '../groups/model/group.entity';
import { StudentModel } from '../students/model/student.entity';
import { GroupStudentModel } from '../group_student_model';

@Injectable()
export class TeacherCommissionsService {
  private readonly logger = new Logger(TeacherCommissionsService.name);

  constructor(
    @InjectModel(TeacherCommissionModel) private commissionModel: typeof TeacherCommissionModel,
    @InjectModel(PaymentModel) private paymentModel: typeof PaymentModel,
    @InjectModel(GroupModel) private groupModel: typeof GroupModel,
    @InjectModel(TeacherModel) private teacherModel: typeof TeacherModel,
    @InjectModel(GroupStudentModel) private groupStudentModel: typeof GroupStudentModel,
  ) {}

  async findAll(center_id?: number) {
    const where: any = {};
    if (center_id) where.center_id = center_id;
    return this.commissionModel.findAll({
      where,
      include: [{ model: TeacherModel, attributes: ['id', 'first_name', 'last_name', 'phone_number', 'teacher_type'] }],
      order: [['created_at', 'DESC']],
    });
  }

  async findOne(id: number) {
    const commission = await this.commissionModel.findByPk(id, {
      include: [{ model: TeacherModel, attributes: ['id', 'first_name', 'last_name', 'phone_number', 'teacher_type'] }],
    });
    if (!commission) throw new NotFoundException('Commission not found');
    return commission;
  }

  async findByTeacherId(teacher_id: number) {
    return this.commissionModel.findOne({ where: { teacher_id } });
  }

  async create(dto: CreateTeacherCommissionDto) {
    const teacher = await this.teacherModel.findByPk(dto.teacher_id);
    if (!teacher) throw new NotFoundException('Teacher not found');

    const existing = await this.commissionModel.findOne({ where: { teacher_id: dto.teacher_id } });
    if (existing) {
      existing.percentage = dto.percentage;
      return existing.save();
    }

    return this.commissionModel.create(dto as any);
  }

  async update(id: number, dto: UpdateTeacherCommissionDto) {
    const commission = await this.findOne(id);
    if (dto.teacher_id !== undefined) {
      const teacher = await this.teacherModel.findByPk(dto.teacher_id);
      if (!teacher) throw new NotFoundException('Teacher not found');
    }
    await commission.update(dto as any);
    return this.findOne(id);
  }

  async remove(id: number) {
    const commission = await this.findOne(id);
    await commission.destroy();
  }

  async calculateTeacherSalary(teacherId: number, month: number, year: number, center_id?: number) {
    const teacher = await this.teacherModel.findByPk(teacherId, {
      attributes: ['id', 'first_name', 'last_name', 'phone_number', 'teacher_type', 'center_id'],
      include: [
        { model: GroupModel, as: 'mainGroups', attributes: ['id', 'name', 'monthly_price'] },
        { model: GroupModel, as: 'supportGroups', attributes: ['id', 'name', 'monthly_price'] },
      ],
    });
    if (!teacher) throw new NotFoundException('Teacher not found');

    const allSalaries = await this.calculateSalaries(month, year, center_id);
    const teacherSalary = allSalaries.find(s => Number(s.teacher_id) === teacherId);
    return teacherSalary || {
      teacher_id: teacherId,
      teacher_name: `${teacher.first_name} ${teacher.last_name}`,
      phone_number: teacher.phone_number || '',
      teacher_type: teacher.teacher_type === 'MAIN_TEACHER' ? 'Asosiy' : 'Yordamchi',
      percentage: 0,
      total_payments: 0,
      total_expected: 0,
      salary: 0,
      total_students: 0,
      total_groups: 0,
      paid_students: 0,
      unpaid_students: 0,
      groups: [],
    };
  }

  async calculateSalaries(month: number, year: number, center_id?: number) {
    const centerFilter = center_id ? { center_id } : {};

    // Money actually received FOR this month/year (full and partial payments)
    const paymentsThisMonth = await this.paymentModel.findAll({
      where: {
        month,
        year,
        status: { [Op.in]: [PaymentStatus.PAID, PaymentStatus.PARTIAL] },
        cancelled_at: null,
        ...centerFilter,
      },
      include: [
        { model: GroupModel, attributes: ['id', 'name', 'teacher_id', 'support_teacher_id', 'monthly_price'] },
        { model: StudentModel, attributes: ['id', 'first_name', 'last_name'] },
      ],
    });



    const commissions = await this.commissionModel.findAll({
      where: centerFilter,
      include: [{ model: TeacherModel, attributes: ['id', 'first_name', 'last_name', 'phone_number', 'teacher_type'] }],
    });

    const commissionMap = new Map<number, number>();
    for (const c of commissions) {
      commissionMap.set(Number(c.teacher_id), Number(c.percentage));
    }

    // Salary follows attendance: a student's money counts in proportion to the lessons they came to.
    // lessons held in the month per group, and present marks per (group, student).
    const monthStart = new Date(Date.UTC(year, month - 1, 1));
    const nextMonth = new Date(Date.UTC(year, month, 1));
    const lessonRows: any[] = await this.paymentModel.sequelize!.query(
      `SELECT group_id, COUNT(*)::int AS n FROM group_lessons
        WHERE date >= :a AND date < :b AND COALESCE(day_type, 'lesson') <> 'holiday' GROUP BY group_id`,
      { replacements: { a: monthStart, b: nextMonth }, type: 'SELECT' as any },
    );
    const lessonsInMonth = new Map<number, number>(lessonRows.map((r) => [Number(r.group_id), Number(r.n)]));
    const presentRows: any[] = await this.paymentModel.sequelize!.query(
      `SELECT a.group_id, a.student_id, COUNT(*) FILTER (WHERE a.is_present)::int AS present
         FROM attendances a JOIN group_lessons l ON l.id = a.lesson_id
        WHERE l.date >= :a AND l.date < :b GROUP BY a.group_id, a.student_id`,
      { replacements: { a: monthStart, b: nextMonth }, type: 'SELECT' as any },
    );
    const presentMap = new Map<string, number>(presentRows.map((r) => [`${Number(r.student_id)}-${Number(r.group_id)}`, Number(r.present)]));
    const attendRatio = (studentId: number, groupId: number) => {
      const total = lessonsInMonth.get(groupId) || 0;
      if (!total) return 0;
      return Math.min(1, (presentMap.get(`${studentId}-${groupId}`) || 0) / total);
    };

    const allTeachers = await this.teacherModel.findAll({
      where: centerFilter,
      attributes: ['id', 'first_name', 'last_name', 'phone_number', 'teacher_type'],
      include: [
        { model: GroupModel, as: 'mainGroups', attributes: ['id', 'name', 'monthly_price'] },
        { model: GroupModel, as: 'supportGroups', attributes: ['id', 'name', 'monthly_price'] },
      ],
    });

    // Build a set of (student_id, group_id) that paid FOR this month
    const paidKeySet = new Set<string>();
    for (const p of paymentsThisMonth) {
      paidKeySet.add(`${Number(p.student_id)}-${Number(p.group_id)}`);
    }

    // Group payments by group_id with teacher weight
    const paymentsByGroup = new Map<number, { group: any; payments: any[] }>();
    for (const p of paymentsThisMonth) {
      const gid = Number(p.group_id);
      if (!paymentsByGroup.has(gid)) {
        paymentsByGroup.set(gid, { group: p.group, payments: [] });
      }
      paymentsByGroup.get(gid)!.payments.push(p);
    }

    const result: any[] = [];

    for (const teacher of allTeachers) {
      const tid = Number(teacher.id);
      const pct = commissionMap.get(tid) || 0;

      // Collect all groups this teacher is assigned to
      const allGroups = [...(teacher.mainGroups || []), ...(teacher.supportGroups || [])];
      const uniqueGroups = new Map<number, { id: number; name: string; monthly_price: number }>();
      for (const g of allGroups) {
        if (!uniqueGroups.has(Number(g.id))) {
          uniqueGroups.set(Number(g.id), { id: Number(g.id), name: g.name, monthly_price: Number(g.monthly_price) || 0 });
        }
      }

      const groupIds = Array.from(uniqueGroups.keys());

      if (groupIds.length === 0) {
        result.push({
          teacher_id: tid,
          teacher_name: `${teacher.first_name} ${teacher.last_name}`,
          phone_number: teacher.phone_number || '',
          teacher_type: teacher.teacher_type === 'MAIN_TEACHER' ? 'Asosiy' : 'Yordamchi',
          percentage: pct,
          total_payments: 0,
          total_expected: 0,
          salary: 0,
          total_students: 0,
          total_groups: 0,
          paid_students: 0,
          unpaid_students: 0,
          groups: [],
        });
        continue;
      }

      // Active students in these groups (with student details)
      const groupStudents = await this.groupStudentModel.findAll({
        where: { group_id: { [Op.in]: groupIds }, left_date: null },
        include: [{ model: StudentModel, attributes: ['id', 'first_name', 'last_name', 'phone_number'] }],
      });

      // Group active students by group with full info
      const studentsByGroup = new Map<number, any[]>();
      for (const gs of groupStudents) {
        const gid = Number(gs.group_id);
        if (!studentsByGroup.has(gid)) studentsByGroup.set(gid, []);
        const s = gs.student;
        const studentId = Number(s?.id || gs.student_id);
        studentsByGroup.get(gid)!.push({
          id: studentId,
          first_name: s?.first_name || '',
          last_name: s?.last_name || '',
          phone_number: s?.phone_number || '',
        });
      }

      // Build per-group stats
      const teacherGroups: any[] = [];

      for (const [gid, students] of studentsByGroup) {
        const g = uniqueGroups.get(gid)!;
        const groupPayments = paymentsByGroup.get(gid)?.payments || [];

        const weight = Number(groupPayments[0]?.group?.teacher_id) === tid ? 1 :
                       Number(groupPayments[0]?.group?.support_teacher_id) === tid ? 0.5 : 0;

        // If no payments in this group this month, weight defaults to 1 for main, 0.5 for support
        const defaultWeight = teacher.teacher_type === 'MAIN_TEACHER' ? 1 : 0.5;
        const effectiveWeight = weight || defaultWeight;

        // Each payment counts by the share of the month's lessons this student attended.
        let groupTotal = 0;
        let groupPaid = 0;
        const paidByStudent = new Map<number, number>();
        for (const payment of groupPayments) {
          const sid = Number(payment.student_id);
          paidByStudent.set(sid, (paidByStudent.get(sid) || 0) + Number(payment.amount));
          groupPaid += Number(payment.amount);
          groupTotal += Number(payment.amount) * effectiveWeight * attendRatio(sid, gid);
        }

        let paidCount = 0;
        let unpaidCount = 0;
        const studentDetails: any[] = [];
        for (const s of students) {
          const key = `${Number(s.id)}-${gid}`;
          const paid = paidKeySet.has(key);
          if (paid) paidCount++; else unpaidCount++;
          const paidAmount = paidByStudent.get(Number(s.id)) || 0;
          const ratio = attendRatio(Number(s.id), gid);
          studentDetails.push({
            id: s.id,
            first_name: s.first_name,
            last_name: s.last_name,
            phone_number: s.phone_number,
            paid,
            paid_amount: Math.round(paidAmount),
            attended: presentMap.get(`${Number(s.id)}-${gid}`) || 0,
            lessons: lessonsInMonth.get(gid) || 0,
            counted: Math.round(paidAmount * effectiveWeight * ratio),
            share: Math.round(paidAmount * effectiveWeight * ratio * (pct / 100)),
          });
        }

        const expected = students.length * (g?.monthly_price || 0);

        teacherGroups.push({
          group_id: gid,
          group_name: g?.name || `Group #${gid}`,
          monthly_price: Math.round(g?.monthly_price || 0),
          total: Math.round(groupTotal),
          paid_total: Math.round(groupPaid),
          lessons: lessonsInMonth.get(gid) || 0,
          expected: Math.round(expected),
          total_students: students.length,
          paid_students: paidCount,
          unpaid_students: unpaidCount,
          students: studentDetails,
        });
      }

      const totalPayments = teacherGroups.reduce((sum, g) => sum + g.total, 0);
      const totalExpected = teacherGroups.reduce((sum, g) => sum + g.expected, 0);
      const totalStudents = teacherGroups.reduce((sum, g) => sum + g.total_students, 0);
      const totalPaid = teacherGroups.reduce((sum, g) => sum + g.paid_students, 0);
      const totalUnpaid = teacherGroups.reduce((sum, g) => sum + g.unpaid_students, 0);

      const salary = Math.round(totalPayments * (pct / 100));

      result.push({
        teacher_id: tid,
        teacher_name: `${teacher.first_name} ${teacher.last_name}`,
        phone_number: teacher.phone_number || '',
        teacher_type: teacher.teacher_type === 'MAIN_TEACHER' ? 'Asosiy' : 'Yordamchi',
        percentage: pct,
        total_payments: Math.round(totalPayments),
        total_expected: Math.round(totalExpected),
        salary,
        total_students: totalStudents,
        total_groups: uniqueGroups.size,
        paid_students: totalPaid,
        unpaid_students: totalUnpaid,
        groups: teacherGroups,
      });
    }

    return result.sort((a, b) => b.salary - a.salary);
  }
}
