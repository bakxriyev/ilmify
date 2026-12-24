import { jwtSecret } from '../../config/secrets';
// src/modules/teachers/teacher.service.ts
import { dropProfilePhoto, saveProfilePhoto } from '../../common/profile-photo';
import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op } from 'sequelize';
import * as jwt from 'jsonwebtoken';
import { TeacherModel } from './model/teacher.model';
import { GroupModel } from '../groups/model/group.entity';
import { GroupStudentModel } from '../group_student_model';
import { RoomModel } from '../rooms/entities/room.entity';
import { UserDeviceModel } from '../user_device/entities/user_device.entity';
import { GroupLessonModel } from '../group-lesson/entities/group-lesson.entity';
import { EducationCenterModel } from '../education-centers/entities/education-center.entity';
import { StudentModel } from '../students/model/student.entity';
import { PaymentModel, PaymentStatus } from '../payments/entities/payment.entity';
import { Sequelize } from 'sequelize';
import { CreateTeacherDto, UpdateTeacherDto, UpdateTeacherPasswordDto } from './dto';
import { ownPrice } from '../../common/price';
import { discounted, referralDiscounts } from '../../common/referral-discount';

@Injectable()
export class TeacherService {
  constructor(
    @InjectModel(TeacherModel)
    private teacherModel: typeof TeacherModel,
    @InjectModel(GroupModel)
    private groupModel: typeof GroupModel,
    @InjectModel(GroupStudentModel)
    private groupStudentModel: typeof GroupStudentModel,
    @InjectModel(StudentModel)
    private studentModel: typeof StudentModel,
    @InjectModel(PaymentModel)
    private paymentModel: typeof PaymentModel,
    @InjectModel(GroupLessonModel)
    private groupLessonModel: typeof GroupLessonModel,
  ) {}

  async findAll(params: {
    center_id?: number;
    page?: number;
    limit?: number;
    sort_by?: string;
    sort_order?: 'asc' | 'desc';
    first_name?: string;
    last_name?: string;
    gmail?: string;
    phone_number?: string;
    group_id?: number | 'notnull';
    month?: number;
    year?: number;
  } = {}) {
    const { center_id, page = 1, limit = 10, sort_by, sort_order, first_name, last_name, gmail, phone_number, group_id, month, year } = params;
    const offset = (page - 1) * limit;

    const where: any = {};
    if (center_id) where.center_id = center_id;
    if (first_name) where.first_name = { [Op.iLike]: `%${first_name}%` };
    if (last_name) where.last_name = { [Op.iLike]: `%${last_name}%` };
    if (gmail) where.gmail = { [Op.iLike]: `%${gmail}%` };
    if (phone_number) where.phone_number = { [Op.iLike]: `%${phone_number}%` };

    // Sort
    const order: any[] = [];
    if (sort_by && ['id', 'first_name', 'last_name', 'gmail', 'phone_number', 'created_at'].includes(sort_by)) {
      order.push([sort_by, sort_order === 'asc' ? 'ASC' : 'DESC']);
    } else {
      order.push(['id', 'DESC']);
    }

    const include: any[] = [
      { model: GroupModel, as: 'mainGroups', required: false },
      { model: GroupModel, as: 'supportGroups', required: false },
    ];

    // group_id filter: 'notnull' = guruhi bor, 0 = guruhsiz
    if (group_id === 'notnull') {
      // Faqat kamida bitta guruhi bor teacherlar
      const teacherIdsWithGroups = await this.teacherModel.findAll({
        attributes: ['id'],
        include: [
          { model: GroupModel, as: 'mainGroups', attributes: [], required: true },
          { model: GroupModel, as: 'supportGroups', attributes: [], required: true },
        ],
        where: center_id ? { center_id } : undefined,
      });
      const ids = [...new Set(teacherIdsWithGroups.map(t => t.id))];
      if (ids.length === 0) {
        return {
          data: [],
          pagination: { total: 0, page, limit, totalPages: 0 },
        };
      }
      where.id = { [Op.in]: ids };
    } else if (group_id === 0) {
      // Faqat guruhi yo'q teacherlar
      const teacherIdsWithGroups = await this.teacherModel.findAll({
        attributes: ['id'],
        include: [
          { model: GroupModel, as: 'mainGroups', attributes: [], required: true },
          { model: GroupModel, as: 'supportGroups', attributes: [], required: true },
        ],
        where: center_id ? { center_id } : undefined,
      });
      const idsWithGroups = [...new Set(teacherIdsWithGroups.map(t => t.id))];
      if (idsWithGroups.length > 0) {
        where.id = { [Op.notIn]: idsWithGroups };
      }
    }

    const { count, rows } = await this.teacherModel.findAndCountAll({
      where,
      include,
      order,
      limit,
      offset,
      distinct: true,
    });

    // ---- Payment report stats (monthly) per teacher ----
    const targetMonth = month || new Date().getMonth() + 1;
    const targetYear = year || new Date().getFullYear();
    let enriched: any[] = rows;
    try {
      const teacherGroupIds = new Map<number, number[]>();
      const allGroupIds: number[] = [];
      for (const row of rows) {
        const gs = [...((row as any).mainGroups || []), ...((row as any).supportGroups || [])].map((g: any) => Number(g.id));
        teacherGroupIds.set(Number(row.id), gs);
        allGroupIds.push(...gs);
      }
      const uniqueGroupIds = [...new Set(allGroupIds)];
      const statusMap = uniqueGroupIds.length > 0
        ? await this.computeMonthStatusMap(uniqueGroupIds, targetMonth, targetYear)
        : new Map<string, any>();

      enriched = rows.map((row) => {
        const json = row.toJSON() as any;
        const groups = teacherGroupIds.get(Number(row.id)) || [];
        const groupSet = new Set(groups.map(String));
        const entries: any[] = [];
        for (const [key, val] of statusMap) {
          const parts = key.split('-');
          if (groupSet.has(parts[parts.length - 1])) entries.push(val);
        }
        const paid = entries.filter(e => e.status === PaymentStatus.PAID).length;
        const unpaid = entries.filter(e => e.status === PaymentStatus.UNPAID).length;
        const partial = entries.filter(e => e.status === PaymentStatus.PARTIAL).length;
        const totalPaid = entries.reduce((s, e) => s + Number(e.paid_amount), 0);
        const totalDebt = entries.reduce((s, e) => s + Number(e.debt), 0);
        json.groups_count = groups.length;
        json.students_count = entries.length;
        json.paid_count = paid;
        json.unpaid_count = unpaid;
        json.partial_count = partial;
        json.paid_percent = entries.length > 0 ? Math.round((paid / entries.length) * 100) : 0;
        json.total_paid_amount = totalPaid;
        json.total_debt = totalDebt;
        return json;
      });
    } catch (err) {
      // Stat hisoblashdagi xatolik ro'yxatni buzmasligi kerak
      console.error(`[TeacherService] payment stats error:`, (err as any)?.message);
    }

    return {
      data: enriched,
      pagination: {
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit),
      },
    };
  }

  /**
   * O'qituvchining bir oydagi to'lov holatlarini hisoblab beradigan umumiy mexanizm.
   * Guruhlar ro'yxati va oy/yil beriladi. Natija: `${student_id}-${group_id}` -> { student, group, payment, status, ... }
   */
  private async computeMonthStatusMap(groupIds: number[], month: number, year: number): Promise<Map<string, any>> {
    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month, 0, 23, 59, 59);

    const relations = await this.groupStudentModel.findAll({
      where: {
        group_id: groupIds,
        joined_date: { [Op.lte]: monthEnd },
        [Op.or]: [
          { left_date: null },
          { left_date: { [Op.gte]: monthStart } },
        ],
      },
      include: [
        { model: StudentModel, as: 'student', attributes: ['id', 'first_name', 'last_name', 'phone_number', 'password'] },
        { model: GroupModel, as: 'group', attributes: ['id', 'name', 'monthly_price', 'parity', 'weekdays'] },
      ],
    });

    const payments = await this.paymentModel.findAll({
      where: { group_id: groupIds, month, year, cancelled_at: null },
    });

    const uniqueGroupIds = [...new Set(groupIds)];
    const lessonRows = await this.groupLessonModel.findAll({
      attributes: ['group_id', [Sequelize.fn('COUNT', Sequelize.col('id')), 'count']],
      where: { group_id: uniqueGroupIds, date: { [Op.gte]: monthStart, [Op.lt]: monthEnd } },
      group: ['group_id'],
      raw: true,
    }) as any[];
    const totalLessonsMap = new Map<number, number>();
    for (const row of lessonRows) totalLessonsMap.set(Number(row.group_id), Number(row.count));

    // Join/left sana xaritalari (per student-group)
    const joinDateMap = new Map<string, Date>();
    const leftDateMap = new Map<string, Date>();
    for (const rel of relations) {
      const key = `${rel.student_id}-${rel.group_id}`;
      const jd = new Date(rel.joined_date);
      if (!joinDateMap.has(key) || jd < joinDateMap.get(key)!) joinDateMap.set(key, jd);
      if (rel.left_date) {
        const ld = new Date(rel.left_date);
        if (!leftDateMap.has(key) || ld > leftDateMap.get(key)!) leftDateMap.set(key, ld);
      }
    }

    const remainingJoinLessons = new Map<string, number>();
    const remainingLeftLessons = new Map<string, number>();
    for (const key of joinDateMap.keys()) {
      const [sid, gid] = key.split('-');
      const groupIdNum = Number(gid);
      const total = totalLessonsMap.get(groupIdNum) || 0;
      if (total === 0) continue;
      const jd = joinDateMap.get(key)!;
      if (Date.UTC(jd.getFullYear(), jd.getMonth(), jd.getDate()) > Date.UTC(year, month - 1, 1)) {
        const count = await this.groupLessonModel.count({
          where: { group_id: groupIdNum, date: { [Op.gte]: jd, [Op.lt]: monthEnd } },
        });
        remainingJoinLessons.set(key, count);
      }
      const ld = leftDateMap.get(key);
      if (ld && Date.UTC(ld.getFullYear(), ld.getMonth(), ld.getDate()) < monthEnd.getTime()) {
        const count = await this.groupLessonModel.count({
          where: { group_id: groupIdNum, date: { [Op.gte]: monthStart, [Op.lt]: ld } },
        });
        remainingLeftLessons.set(key, count);
      }
    }

    const referral = await referralDiscounts(this.paymentModel.sequelize as any, { month, year });
    const result = new Map<string, any>();
    for (const rel of relations) {
      const relJson = rel.toJSON() as any;
      const student = relJson.student;
      const group = relJson.group;
      if (!student || !group) continue;
      const key = `${student.id}-${group.id}`;
      if (result.has(key)) continue;

      const monthlyPrice = ownPrice(Number(group.monthly_price) || 0, relJson);
      const totalLessons = totalLessonsMap.get(Number(group.id)) || 0;

      // O'tgan oylarda dars o'tkazilmagan guruh o'quvchilari hisobotga kirmaydi
      // (payments sahifasidagi students-overview bilan bir xil tartib)
      const nowForLessonCheck = new Date();
      const isCurrentMonthForLessonCheck =
        month === nowForLessonCheck.getMonth() + 1 && year === nowForLessonCheck.getFullYear();
      if (totalLessons === 0 && !isCurrentMonthForLessonCheck) continue;

      let effectivePrice = monthlyPrice;
      if (totalLessons > 0) {
        const pricePerLesson = monthlyPrice / totalLessons;
        const joinCount = remainingJoinLessons.get(key);
        if (joinCount !== undefined) {
          effectivePrice = joinCount > 0 ? Math.round(pricePerLesson * joinCount) : 0;
        }
        const leftCount = remainingLeftLessons.get(key);
        if (leftCount !== undefined) {
          effectivePrice = leftCount > 0 ? Math.min(effectivePrice, Math.round(pricePerLesson * leftCount)) : 0;
        }
      }

      const pct = referral.get(`${student.id}-${month}-${year}`) || 0;
      effectivePrice = discounted(effectivePrice, pct);

      const studentPayments = payments.filter(p =>
        Number(p.student_id) === Number(student.id) && Number(p.group_id) === Number(group.id),
      );
      // Faqat haqiqiy to'langan to'lovlar hisobga olinadi.
      // UNPAID yozuvlar (cron orqali avtomatik yaratilgan) to'langan summaga qo'shilmasligi kerak.
      const settledPayments = studentPayments.filter(p =>
        p.status === PaymentStatus.PAID || p.status === PaymentStatus.PARTIAL,
      );
      const paidAmount = settledPayments.reduce((sum, p) => sum + Number(p.amount), 0);
      const latestPayment = settledPayments.length > 0
        ? settledPayments.reduce((latest, p) =>
            new Date(p.paid_at || p.created_at) > new Date(latest.paid_at || latest.created_at) ? p : latest,
          )
        : null;

      let status = PaymentStatus.UNPAID;
      if (paidAmount >= effectivePrice && (effectivePrice > 0 || (pct >= 100 && totalLessons > 0))) status = PaymentStatus.PAID;
      else if (paidAmount > 0) status = PaymentStatus.PARTIAL;

      const debt = Math.max(0, effectivePrice - paidAmount);

      result.set(key, {
        student: {
          id: Number(student.id),
          first_name: student.first_name,
          last_name: student.last_name,
          phone_number: student.phone_number,
          password: (student as any).password,
        },
        group: {
          id: Number(group.id),
          name: group.name,
          monthly_price: monthlyPrice,
          parity: group.parity,
          weekdays: group.weekdays,
        },
        payment: latestPayment ? {
          id: latestPayment.id,
          amount: Number(latestPayment.amount),
          status: latestPayment.status,
          paid_at: latestPayment.paid_at,
          payment_type: latestPayment.payment_type,
          cash_amount: latestPayment.cash_amount != null ? Number(latestPayment.cash_amount) : null,
          card_amount: latestPayment.card_amount != null ? Number(latestPayment.card_amount) : null,
          note: latestPayment.note,
        } : null,
        status,
        month,
        year,
        monthly_price: monthlyPrice,
        effective_price: effectivePrice,
        paid_amount: paidAmount,
        debt,
        joined_date: joinDateMap.get(key)?.toISOString().split('T')[0] || null,
        left_date: leftDateMap.get(key)?.toISOString().split('T')[0] || null,
      });
    }

    return result;
  }

  /**
   * Barcha o'qituvchilar to'lov hisoboti:
   * o'qituvchi, guruhlar soni, o'quvchilar soni, to'lagan/to'lamagan/qisman va foiz.
   */
  async getPaymentReport(month?: number, year?: number, center_id?: number) {
    const now = new Date();
    const m = month || now.getMonth() + 1;
    const y = year || now.getFullYear();

    const teachers = await this.teacherModel.findAll({
      where: center_id ? { center_id } : undefined,
      attributes: ['id', 'first_name', 'last_name', 'phone_number', 'gmail', 'photo', 'teacher_type', 'center_id'],
      include: [
        { model: GroupModel, as: 'mainGroups', attributes: ['id', 'name', 'monthly_price', 'parity', 'weekdays', 'teacher_id', 'support_teacher_id'] },
        { model: GroupModel, as: 'supportGroups', attributes: ['id', 'name', 'monthly_price', 'parity', 'weekdays', 'teacher_id', 'support_teacher_id'] },
      ],
      order: [['first_name', 'ASC']],
    });

    const teacherGroups = new Map<number, any[]>();
    const allGroupIds: number[] = [];
    for (const t of teachers) {
      const gs = [...(t.mainGroups || []), ...(t.supportGroups || [])];
      teacherGroups.set(Number(t.id), gs);
      allGroupIds.push(...gs.map(g => Number(g.id)));
    }

    const statusMap = allGroupIds.length > 0
      ? await this.computeMonthStatusMap([...new Set(allGroupIds)], m, y)
      : new Map<string, any>();

    const result = teachers.map((t) => {
      const groups = teacherGroups.get(Number(t.id)) || [];
      const groupSet = new Set(groups.map(g => String(g.id)));
      const entries: any[] = [];
      for (const [key, val] of statusMap) {
        const parts = key.split('-');
        if (groupSet.has(parts[parts.length - 1])) entries.push(val);
      }
      const paid = entries.filter(e => e.status === PaymentStatus.PAID).length;
      const unpaid = entries.filter(e => e.status === PaymentStatus.UNPAID).length;
      const partial = entries.filter(e => e.status === PaymentStatus.PARTIAL).length;
      const totalPaid = entries.reduce((sum, e) => sum + Number(e.paid_amount), 0);
      const totalDebt = entries.reduce((sum, e) => sum + Number(e.debt), 0);

      return {
        teacher: {
          id: Number(t.id),
          first_name: t.first_name,
          last_name: t.last_name,
          phone_number: t.phone_number,
          gmail: t.gmail,
          photo: t.photo,
          teacher_type: t.teacher_type,
        },
        month: m,
        year: y,
        groups_count: groups.length,
        students_count: entries.length,
        paid_count: paid,
        unpaid_count: unpaid,
        partial_count: partial,
        paid_percent: entries.length > 0 ? Math.round((paid / entries.length) * 100) : 0,
        total_paid_amount: totalPaid,
        total_debt: totalDebt,
        groups: groups.map(g => ({ id: Number(g.id), name: g.name, monthly_price: Number(g.monthly_price) || 0, parity: g.parity, weekdays: g.weekdays })),
      };
    });

    const totalStudents = result.reduce((s, r) => s + r.students_count, 0);
    const totalPaid = result.reduce((s, r) => s + r.paid_count, 0);
    const totalUnpaid = result.reduce((s, r) => s + r.unpaid_count, 0);
    const totalPartial = result.reduce((s, r) => s + r.partial_count, 0);

    return {
      month: m,
      year: y,
      summary: {
        teachers_count: result.length,
        students_count: totalStudents,
        paid_count: totalPaid,
        unpaid_count: totalUnpaid,
        partial_count: totalPartial,
        paid_percent: totalStudents > 0 ? Math.round((totalPaid / totalStudents) * 100) : 0,
        total_paid_amount: result.reduce((s, r) => s + r.total_paid_amount, 0),
        total_debt: result.reduce((s, r) => s + r.total_debt, 0),
      },
      data: result,
    };
  }

  /**
   * Bitta o'qituvchining barcha o'quvchilarining oylik to'lov hisoboti.
   * Odamlar jadval: ism-familiya, telefon, guruh, toq/juft kun, vaqt, to'lov, qisman/qarzdorlik.
   */
  async getTeacherPaymentDetail(
    teacherId: number,
    month?: number,
    year?: number,
    group_id?: number,
    center_id?: number,
  ) {
    const now = new Date();
    const m = month || now.getMonth() + 1;
    const y = year || now.getFullYear();

    const teacher = await this.teacherModel.findByPk(teacherId, {
      attributes: ['id', 'first_name', 'last_name', 'phone_number', 'gmail', 'photo', 'teacher_type', 'center_id'],
    });
    if (!teacher) throw new NotFoundException(`Teacher with ID ${teacherId} not found`);
    if (center_id && teacher.center_id && Number(teacher.center_id) !== center_id) {
      throw new NotFoundException(`Teacher with ID ${teacherId} not found`);
    }

    const groupWhere: any = {
      [Op.or]: [
        { teacher_id: teacherId },
        { support_teacher_id: teacherId },
      ],
    };
    if (group_id) groupWhere.id = group_id;

    const groups = await this.groupModel.findAll({
      where: groupWhere,
      attributes: ['id', 'name', 'monthly_price', 'parity', 'weekdays', 'teacher_id', 'support_teacher_id', 'center_id'],
    });

    const groupIds = groups.map(g => Number(g.id));
    const statusMap = groupIds.length > 0
      ? await this.computeMonthStatusMap(groupIds, m, y)
      : new Map<string, any>();

    // Har bir guruh uchun dars vaqtini olamiz
    const lessonTimes = new Map<number, any>();
    for (const gid of groupIds) {
      const lesson = await this.groupLessonModel.findOne({
        where: { group_id: gid },
        attributes: ['time', 'start_time', 'end_time', 'parity'],
        order: [['date', 'ASC']],
      });
      if (lesson) lessonTimes.set(gid, lesson.toJSON() as any);
    }

    const groupMap = new Map(groups.map(g => [Number(g.id), g]));

    const rows: any[] = [];
    for (const [key, val] of statusMap) {
      const parts = key.split('-');
      const gid = parts[parts.length - 1];
      if (!groupMap.has(Number(gid))) continue;
      const group = groupMap.get(Number(gid))!;
      const lt = lessonTimes.get(Number(gid));
      rows.push({
        ...val,
        group: {
          ...val.group,
          parity: group.parity || lt?.parity || null,
          weekdays: group.weekdays || null,
          lesson_time: lt?.start_time || lt?.time || null,
        },
      });
    }

    rows.sort((a, b) => {
      const an = `${a.student.last_name} ${a.student.first_name}`;
      const bn = `${b.student.last_name} ${b.student.first_name}`;
      return an.localeCompare(bn);
    });

    const paid = rows.filter(r => r.status === PaymentStatus.PAID).length;
    const unpaid = rows.filter(r => r.status === PaymentStatus.UNPAID).length;
    const partial = rows.filter(r => r.status === PaymentStatus.PARTIAL).length;

    return {
      teacher: {
        id: Number(teacher.id),
        first_name: teacher.first_name,
        last_name: teacher.last_name,
        phone_number: teacher.phone_number,
        gmail: teacher.gmail,
        photo: teacher.photo,
        teacher_type: teacher.teacher_type,
        center_id: teacher.center_id,
      },
      month: m,
      year: y,
      groups: groups.map(g => ({ id: Number(g.id), name: g.name, monthly_price: Number(g.monthly_price) || 0 })),
      summary: {
        students_count: rows.length,
        paid_count: paid,
        unpaid_count: unpaid,
        partial_count: partial,
        paid_percent: rows.length > 0 ? Math.round((paid / rows.length) * 100) : 0,
        total_paid_amount: rows.reduce((s, r) => s + Number(r.paid_amount), 0),
        total_debt: rows.reduce((s, r) => s + Number(r.debt), 0),
        total_monthly_price: rows.reduce((s, r) => s + Number(r.monthly_price), 0),
      },
      rows,
    };
  }

  async findOne(id: number, includeGroups: boolean = false) {
    const include: any[] = [];
    if (includeGroups) {
      include.push(
        {
          model: GroupModel,
          as: 'mainGroups',
          include: [
            { model: RoomModel, as: 'room' },
            { model: GroupLessonModel, as: 'lessons', attributes: ['id', 'date', 'time', 'parity'] },
          ],
        },
        {
          model: GroupModel,
          as: 'supportGroups',
          include: [
            { model: RoomModel, as: 'room' },
            { model: GroupLessonModel, as: 'lessons', attributes: ['id', 'date', 'time', 'parity'] },
          ],
        },
      );
    }

    const teacher = await this.teacherModel.findByPk(id, { include });

    if (!teacher) {
      throw new NotFoundException(`Teacher with ID ${id} not found`);
    }

    const json = teacher.toJSON() as any;

    // Har bir guruh uchun student_count ni hisoblash
    if (includeGroups) {
      for (const g of json.mainGroups || []) {
        g.student_count = await this.groupStudentModel.count({ where: { group_id: g.id } });
        if (g.room) {
          g.room.occupied_seats = g.student_count;
          g.room.available_seats = g.room.capacity - g.student_count;
        }
      }
      for (const g of json.supportGroups || []) {
        g.student_count = await this.groupStudentModel.count({ where: { group_id: g.id } });
        if (g.room) {
          g.room.occupied_seats = g.student_count;
          g.room.available_seats = g.room.capacity - g.student_count;
        }
      }
    }

    return json;
  }

  async findByEmail(gmail: string) {
    return await this.teacherModel.findOne({ where: { gmail } });
  }

  async create(createTeacherDto: CreateTeacherDto, center_id?: number) {
    if (createTeacherDto.gmail) {
      const existingTeacher = await this.findByEmail(createTeacherDto.gmail);
      if (existingTeacher) {
        throw new ConflictException('Teacher with this email already exists');
      }
    }

    return await this.teacherModel.create({
      ...createTeacherDto,
      center_id: center_id || null,
    });
  }

  async update(id: number, updateTeacherDto: UpdateTeacherDto) {
    const teacher = await this.teacherModel.findByPk(id);
    if (!teacher) throw new NotFoundException('Teacher topilmadi');

    if (updateTeacherDto.gmail && updateTeacherDto.gmail !== teacher.gmail) {
      const existingTeacher = await this.findByEmail(updateTeacherDto.gmail);
      if (existingTeacher) {
        throw new ConflictException('Teacher with this email already exists');
      }
    }

    // password plain text saqlanadi

    await teacher.update(updateTeacherDto);
    return this.findOne(id);
  }

  /** Saves a new profile photo, or removes it when `file` is null. */
  async setPhoto(id: number, center_id: number | undefined, file: Express.Multer.File | null | undefined) {
    const teacher = await this.teacherModel.findByPk(id);
    if (!teacher || (center_id && Number(teacher.center_id) !== Number(center_id))) throw new NotFoundException('Teacher topilmadi');
    const old = teacher.photo;
    const photo = file === null ? null : saveProfilePhoto('teachers', id, file);
    await teacher.update({ photo } as any);
    dropProfilePhoto('teachers', old);
    return { photo, photo_url: photo ? `uploads/teachers/${photo}` : null };
  }

  async updatePassword(id: number, dto: UpdateTeacherPasswordDto) {
    const teacher = await this.teacherModel.findByPk(id);
    if (!teacher) throw new NotFoundException('Teacher topilmadi');
    teacher.password = dto.password;
    await teacher.save();
    return { message: 'Parol muvaffaqiyatli yangilandi' };
  }

  /**
   * Deletes a teacher after removing all associations:
   * - Sets teacher_id to NULL in groups where this teacher was the main teacher.
   * - Sets support_teacher_id to NULL in groups where this teacher was the support teacher.
   * Then deletes the teacher record.
   */
  async remove(id: number) {
    const teacher = await this.teacherModel.findByPk(id);
    if (!teacher) throw new NotFoundException(`Teacher with ID ${id} not found`);

    await GroupModel.update(
      { teacher_id: null },
      { where: { teacher_id: id } }
    );
    await GroupModel.update(
      { support_teacher_id: null },
      { where: { support_teacher_id: id } }
    );

    await teacher.destroy();

    return { message: `Teacher with ID ${id} has been deleted and removed from all groups` };
  }

  async getTeacherGroups(id: number) {
    const teacher = await this.findOne(id, true);

    const mainGroups = teacher.mainGroups || [];
    const supportGroups = teacher.supportGroups || [];

    return {
      teacher_id: id,
      teacher_name: `${teacher.first_name} ${teacher.last_name}`,
      teacher_type: teacher.teacher_type,
      main_groups: mainGroups,
      support_groups: supportGroups,
      total_groups: mainGroups.length + supportGroups.length,
    };
  }

  async validatePassword(gmail: string, password: string): Promise<boolean> {
    const teacher = await this.findByEmail(gmail);
    if (!teacher) return false;
    return teacher.password === password;
  }

  async login(phone_number: string, password: string) {
  const teacher = await this.teacherModel.findOne({
    where: { phone_number },
    include: [{ model: EducationCenterModel }],
  });

  if (!teacher) {
    throw new NotFoundException('Teacher not found');
  }

  const isMatch = teacher.password === password;

  if (!isMatch) {
    throw new ConflictException('Password incorrect');
  }

  const teacherJson = teacher.toJSON() as any;
  const center = teacherJson.center;

  const access_token = jwt.sign(
    {
      sub: teacher.id,
      id: teacher.id,
      type: 'teacher',
      phone_number: teacher.phone_number,
    },
    jwtSecret(),
    { expiresIn: '7d' },
  );

  return {
    access_token,
    teacher: {
      id: teacher.id,
      first_name: teacher.first_name,
      last_name: teacher.last_name,
      phone_number: teacher.phone_number,
      gmail: teacher.gmail,
      photo: teacher.photo,
      teacher_type: teacher.teacher_type,
      center_id: teacher.center_id,
      center: center ? {
        id: center.id,
        name: center.name,
        logo: center.logo,
        location: center.location,
        phone: center.phone,
        is_active: center.is_active,
      } : null,
    },
  };
}
}