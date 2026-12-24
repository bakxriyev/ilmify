import { Injectable, NotFoundException, BadRequestException, Logger, Optional } from '@nestjs/common';
import { FamilyService } from '../telegram-bot/family.service';
import { BotRuntimeService } from '../telegram-bot/bot-runtime.service';
import { InjectModel, InjectConnection } from '@nestjs/sequelize';
import { Op, Sequelize, WhereOptions } from 'sequelize';
import { QueryTypes } from 'sequelize';
import { scopedBranchId } from '../../common/tenant-context';
import { PaymentModel, PaymentStatus } from './entities/payment.entity';
import { ReceiptModel, ReceiptStatus } from '../receipt/entities/receipt.entity';
import { StudentModel } from '../students/model/student.entity';
import { GroupModel } from '../groups/model/group.entity';
import { GroupStudentModel } from '../group_student_model';
import { GroupLessonModel } from '../group-lesson/entities/group-lesson.entity';
import { ParentStudentModel } from '../parents/entities/parent-student.entity';
import { ParentModel } from '../parents/entities/parent.entity';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { UpdatePaymentDto } from './dto/update-payment.dto';
import { NotificationService } from '../notification/notification.service';
import { AuditService } from '../audit/audit.service';
import { CacheService } from '../../services/cache.service';
import { TelegramChatModel } from '../telegram-bot/entities/telegram-chat.entity';
import { EducationCenterModel } from '../education-centers/entities/education-center.entity';
import axios from 'axios';
import { dayRange, localDateStr } from '../../common/time';
import { ownPrice } from '../../common/price';
import { discountNote, discounted, referralDiscounts } from '../../common/referral-discount';

const monthNames = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];

@Injectable()
export class PaymentService {
  private readonly logger = new Logger(PaymentService.name);

  constructor(
    @InjectModel(PaymentModel) private paymentModel: typeof PaymentModel,
    @InjectModel(StudentModel) private studentModel: typeof StudentModel,
    @InjectModel(GroupModel) private groupModel: typeof GroupModel,
    @InjectModel(GroupStudentModel) private groupStudentModel: typeof GroupStudentModel,
    @InjectModel(GroupLessonModel) private groupLessonModel: typeof GroupLessonModel,
    @InjectModel(ReceiptModel) private receiptModel: typeof ReceiptModel,
    @InjectModel(ParentStudentModel) private parentStudentModel: typeof ParentStudentModel,
    @InjectModel(ParentModel) private parentModel: typeof ParentModel,
    @InjectModel(TelegramChatModel) private telegramChatModel: typeof TelegramChatModel,
    @InjectModel(EducationCenterModel) private centerModel: typeof EducationCenterModel,
    private notificationService: NotificationService,
    private auditService: AuditService,
    private cacheService: CacheService,
    @InjectConnection() private sequelize: Sequelize,
    @Optional() private readonly family?: FamilyService,
    @Optional() private readonly tgBot?: BotRuntimeService,
  ) {}

  async create(dto: CreatePaymentDto, user?: any) {
    const amount = Number(dto.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException("To'lov summasi 0 dan katta bo'lishi kerak");
    if (!(Number(dto.month) >= 1 && Number(dto.month) <= 12)) throw new BadRequestException("Oy noto'g'ri");
    if (dto.payment_type === 'yarim_naqt_yarim_karta') {
      const parts = (Number(dto.cash_amount) || 0) + (Number(dto.card_amount) || 0);
      if (Math.abs(parts - amount) > 0.5) {
        throw new BadRequestException("Naqd va karta qismlari yig'indisi to'lov summasiga teng bo'lishi kerak");
      }
    }
    // One payment at a time per student, group and month: a double click or two
    // admins at once must not record the same payment twice.
    return this.sequelize.transaction(async (transaction) => {
      await this.sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:k))', {
        replacements: { k: `payment:${dto.student_id}:${dto.group_id}:${dto.year}:${dto.month}` },
        transaction,
      });
      return this.createLocked(dto, user, transaction);
    }).then(async ({ payment, student }) => {
      this.cacheService.del(`cache:${payment.center_id || 'global'}:/payments`);
      const fullPayment = await this.paymentModel.findByPk(payment.id, {
        include: [
          { model: StudentModel, attributes: ['id', 'first_name', 'last_name', 'phone_number'] },
          { model: GroupModel, attributes: ['id', 'name', 'monthly_price'] },
        ],
      });
      this.notifyTelegramOnPayment(fullPayment, student, 'created').catch(err =>
        this.logger.error(`Failed to send telegram notification: ${err.message}`)
      );
      return fullPayment;
    });
  }

  /** Atomic change of a center's cached balance (never below zero). */
  private async addToBalance(centerId: number | null | undefined, delta: number, transaction?: any) {
    if (!centerId || !delta) return;
    await this.sequelize.query(
      'UPDATE education_centers SET balance = GREATEST(0, COALESCE(balance, 0) + :delta) WHERE id = :id',
      { replacements: { delta, id: centerId }, transaction },
    );
  }

  private async createLocked(dto: CreatePaymentDto, user: any, transaction: any) {
    const student = await this.studentModel.findByPk(dto.student_id, { transaction });
    if (!student) throw new NotFoundException('Student topilmadi');
    const group = await this.groupModel.findByPk(dto.group_id, { transaction });
    if (!group) throw new NotFoundException('Guruh topilmadi');

    const existing = await this.paymentModel.findOne({
      where: { student_id: dto.student_id, group_id: dto.group_id, month: dto.month, year: dto.year, cancelled_at: null, status: PaymentStatus.PAID },
      transaction,
    });
    if (existing) {
      throw new BadRequestException(`Bu oy uchun ushbu guruhga to'lov allaqachon to'langan`);
    }

    // Money received (paid or partial) is stamped with the moment it came in,
    // so it shows up in today's cash report.
    let paid_at = dto.paid_at || null;
    const newStatus = dto.status || PaymentStatus.PAID;
    if ((newStatus === PaymentStatus.PAID || newStatus === PaymentStatus.PARTIAL) && !paid_at) {
      paid_at = new Date().toISOString();
    }

    // The student's own center, never a center id sent by the client.
    const centerId = student.center_id || null;
    const adminId = user?.id || user?.sub || null;
    const adminName = user?.full_name || user?.name || 'Unknown';

    const payment = await this.paymentModel.create({
      student_id: dto.student_id,
      group_id: dto.group_id,
      amount: dto.amount,
      cash_amount: dto.payment_type === 'yarim_naqt_yarim_karta' ? (dto.cash_amount || 0) : null,
      card_amount: dto.payment_type === 'yarim_naqt_yarim_karta' ? (dto.card_amount || 0) : null,
      month: dto.month,
      year: dto.year,
      status: dto.status || PaymentStatus.PAID,
      paid_at,
      payment_type: dto.payment_type || null,
      note: dto.note || null,
      created_by: adminId,
      center_id: centerId,
    }, { transaction });

    const studentFullName = `${student.first_name} ${student.last_name}`.trim();
    const monthLabel = monthNames[dto.month - 1] || dto.month;

    this.auditService.log({
      admin_id: adminId || 0,
      admin_name: adminName,
      action: 'create',
      entity_type: 'payment',
      entity_id: payment.id,
      entity_name: studentFullName,
      description: `To'lov qabul qilindi: ${studentFullName} | ${dto.amount} so'm | ${monthLabel} ${dto.year} | Admin: ${adminName}`,
      center_id: centerId,
      details: {
        student_name: studentFullName,
        amount: dto.amount,
        month: dto.month,
        year: dto.year,
        admin_name: adminName,
        admin_id: adminId,
      },
    });

    if (payment.status === PaymentStatus.PAID || payment.status === PaymentStatus.PARTIAL) {
      await this.addToBalance(centerId, Number(payment.amount), transaction);
    }
    return { payment, student };
  }

  async findAll(group_id?: number, student_id?: number, month?: number, year?: number, status?: string, payment_type?: string, date_from?: string, date_to?: string, center_id?: number) {
    const where: WhereOptions<any> = { cancelled_at: null };
    if (center_id) where.center_id = center_id;
    if (group_id) where.group_id = group_id;
    if (student_id) where.student_id = student_id;
    if (month) where.month = month;
    if (year) where.year = year;
    if (status) where.status = status;
    if (payment_type) where.payment_type = payment_type;
    if (date_from || date_to) {
      const paidAtWhere: any = {};
      if (date_from) paidAtWhere[Op.gte] = dayRange(date_from).start;
      if (date_to) paidAtWhere[Op.lt] = dayRange(date_to).end;
      where.paid_at = paidAtWhere;
    }

    return this.paymentModel.findAll({
      where,
      include: [
        { model: StudentModel, attributes: ['id', 'first_name', 'last_name', 'phone_number'] },
        { model: GroupModel, attributes: ['id', 'name', 'monthly_price'] },
      ],
      order: [['year', 'DESC'], ['month', 'DESC'], ['created_at', 'DESC']],
    });
  }

  async findCancelled(center_id?: number) {
    const where: any = { cancelled_at: { [Op.ne]: null } };
    if (center_id) where.center_id = center_id;

    return this.paymentModel.findAll({
      where,
      include: [
        { model: StudentModel, attributes: ['id', 'first_name', 'last_name', 'phone_number'] },
        { model: GroupModel, attributes: ['id', 'name', 'monthly_price'] },
      ],
      order: [['cancelled_at', 'DESC']],
    });
  }

  async findByStudent(studentId: number) {
    return this.paymentModel.findAll({
      where: { student_id: studentId, cancelled_at: null },
      include: [{ model: GroupModel, attributes: ['id', 'name', 'monthly_price'] }],
      order: [['year', 'DESC'], ['month', 'DESC']],
    });
  }

  /** The dashboard's money-and-people counts for the current month (branch-scoped like the rest). */
  async dashboardSummary(center_id?: number) {
    if (!center_id) throw new BadRequestException('Markaz tanlanmagan');
    const branch = scopedBranchId() ?? null;
    const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Tashkent' }));
    const month = now.getMonth() + 1;
    const year = now.getFullYear();
    const one = async (sql: string) => {
      const rows: any[] = await this.sequelize.query(sql, { replacements: { c: center_id, b: branch, m: month, y: year }, type: QueryTypes.SELECT });
      return Number(rows[0]?.n) || 0;
    };
    const inBranch = `AND (:b::bigint IS NULL OR g.branch_id = :b::bigint)`;
    const [active, trial, left, leads] = await Promise.all([
      one(`SELECT COUNT(DISTINCT s.id) AS n FROM students s JOIN group_students gs ON gs.student_id = s.id AND gs.left_date IS NULL AND COALESCE(gs.is_trial, false) = false
            JOIN groups g ON g.id = gs.group_id WHERE s.center_id = :c AND s."isActive" = true ${inBranch}`),
      one(`SELECT COUNT(DISTINCT gs.student_id) AS n FROM group_students gs JOIN groups g ON g.id = gs.group_id
            WHERE g.center_id = :c AND gs.is_trial = true AND gs.left_date IS NULL ${inBranch}`),
      // Left a group this month and is in no group now.
      one(`SELECT COUNT(DISTINCT gs.student_id) AS n FROM group_students gs JOIN groups g ON g.id = gs.group_id
            WHERE g.center_id = :c AND COALESCE(gs.is_trial, false) = false AND gs.left_date IS NOT NULL
              AND EXTRACT(MONTH FROM gs.left_date) = :m AND EXTRACT(YEAR FROM gs.left_date) = :y ${inBranch}
              AND NOT EXISTS (SELECT 1 FROM group_students o WHERE o.student_id = gs.student_id AND o.left_date IS NULL)`),
      one(`SELECT COUNT(*) AS n FROM leads l WHERE l.center_id = :c AND l.status IN ('new', 'contacted', 'interested', 'trial_registered')
            AND (:b::bigint IS NULL OR l.branch_id IS NULL OR l.branch_id = :b::bigint)`),
    ]);
    const overview = await this.getStudentsOverview(month, year, center_id);
    const debtors = new Set<number>();
    const paid = new Set<number>();
    const partial = new Set<number>();
    for (const o of overview as any[]) {
      const id = Number(o.student?.id);
      if ((o.debt || 0) > 0) debtors.add(id);
      if (o.status === PaymentStatus.PAID) paid.add(id);
      else if (o.status === PaymentStatus.PARTIAL) partial.add(id);
    }
    // A student who owes for any group counts as a debtor, not as paid.
    for (const id of debtors) paid.delete(id);
    return {
      month,
      year,
      active_students: active,
      trial_students: trial,
      left_this_month: left,
      active_leads: leads,
      debtors: debtors.size,
      paid_students: paid.size,
      partial_students: [...partial].filter((id) => debtors.has(id)).length,
    };
  }

  /** Hand-set amounts due: (student-group) -> amount, for one month, or every month of one student. */
  private async adjustmentsOf(by: { month: number; year: number; center_id?: number; group_id?: number } | { student_id: number }) {
    const out = new Map<string, any>();
    try {
      const rows: any[] = await this.sequelize.query(
        'student_id' in by
          ? `SELECT * FROM payment_adjustments WHERE student_id = :student_id`
          : `SELECT * FROM payment_adjustments WHERE month = :month AND year = :year
               ${by.center_id ? 'AND center_id = :center_id' : ''} ${by.group_id ? 'AND group_id = :group_id' : ''}`,
        { replacements: by as any, type: QueryTypes.SELECT },
      );
      for (const r of rows) out.set(`${r.student_id}-${r.group_id}-${r.month}-${r.year}`, r);
    } catch {
      /* the table is created on start-up; until then nothing is adjusted */
    }
    return out;
  }

  /** Sets, or with `due_amount` null removes, what a student owes for one month of a group. */
  async setAdjustment(center_id: number, body: any, by?: string) {
    const student_id = Number(body?.student_id);
    const group_id = Number(body?.group_id);
    const month = Number(body?.month);
    const year = Number(body?.year);
    if (!student_id || !group_id || month < 1 || month > 12 || year < 2020 || year > 2100) throw new BadRequestException('Oy, yil yoki guruh notoʻgʻri');
    const st = await this.studentModel.findOne({ where: { id: student_id, center_id }, attributes: ['id'] });
    if (!st) throw new NotFoundException('Oʻquvchi topilmadi');
    const gr = await this.groupModel.findOne({ where: { id: group_id, center_id }, attributes: ['id'] });
    if (!gr) throw new NotFoundException('Guruh topilmadi');
    const raw = body?.due_amount;
    if (raw === null || raw === '' || raw === undefined) {
      await this.sequelize.query(`DELETE FROM payment_adjustments WHERE student_id = :student_id AND group_id = :group_id AND month = :month AND year = :year`, {
        replacements: { student_id, group_id, month, year },
      });
      this.cacheService.del(`cache:${center_id}:/payments`);
      return { removed: true };
    }
    const due = Number(raw);
    if (!Number.isFinite(due) || due < 0 || due > 100_000_000) throw new BadRequestException('Summa 0 dan 100 000 000 gacha boʻlsin');
    const reason = String(body?.reason ?? '').trim().slice(0, 200) || null;
    await this.sequelize.query(
      `INSERT INTO payment_adjustments (center_id, student_id, group_id, month, year, due_amount, base_amount, reason, created_by)
       VALUES (:center_id, :student_id, :group_id, :month, :year, :due, :base, :reason, :by)
       ON CONFLICT (student_id, group_id, month, year)
       DO UPDATE SET due_amount = EXCLUDED.due_amount, reason = EXCLUDED.reason, created_by = EXCLUDED.created_by, updated_at = NOW()`,
      { replacements: { center_id, student_id, group_id, month, year, due, base: Number(body?.base_amount) || null, reason, by: by || null } },
    );
    this.cacheService.del(`cache:${center_id}:/payments`);
    return { removed: false, due_amount: due };
  }

  async getStudentsOverview(month: number, year: number, center_id?: number) {
    const now = new Date();
    const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const requestedMonthStart = new Date(year, month - 1, 1);
    if (year < 2020 || year > new Date().getFullYear() + 5) return [];

    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month, 0, 23, 59, 59);
    const isCurrentMonth = month === now.getMonth() + 1 && year === now.getFullYear();
    const isFutureMonth = requestedMonthStart > currentMonthStart;

    const relationWhere: any = {};
    if (isCurrentMonth || isFutureMonth) {
      relationWhere.left_date = null;
      relationWhere.joined_date = { [Op.lte]: monthEnd };
    } else {
      const groupsWithLessons = await GroupLessonModel.findAll({
        where: { date: { [Op.gte]: monthStart, [Op.lte]: monthEnd } },
        attributes: ['group_id'],
      });
      const groupIdsWithLessons = [...new Set(groupsWithLessons.map(g => Number(g.group_id)))];
      if (groupIdsWithLessons.length === 0) return [];

      relationWhere.group_id = { [Op.in]: groupIdsWithLessons };
      relationWhere.joined_date = { [Op.lte]: monthEnd };
      relationWhere[Op.or] = [
        { left_date: null },
        { left_date: { [Op.gte]: monthStart } },
      ];
    }

    const studentInclude: any = { model: StudentModel, as: 'student', attributes: ['id', 'first_name', 'last_name', 'phone_number'] };
    if (center_id) {
      studentInclude.where = { center_id };
    }

    const relations = await this.groupStudentModel.findAll({
      where: relationWhere,
      include: [
        studentInclude,
        // Includes skip the branch hooks: the roster follows the group's branch explicitly.
        {
          model: GroupModel,
          as: 'group',
          attributes: ['id', 'name', 'monthly_price'],
          ...(scopedBranchId() ? { where: { branch_id: scopedBranchId() }, required: true } : {}),
        },
      ],
    });

    const paymentsWhere: any = { month, year, cancelled_at: null };
    if (center_id) paymentsWhere.center_id = center_id;
    const allPayments = await this.paymentModel.findAll({ where: paymentsWhere });

    const studentMap = new Map<string, any>();

    for (const rel of relations) {
      const relJson = rel.toJSON() as any;
      const student = relJson.student;
      const group = relJson.group;
      if (!student || !group) continue;
      const compositeKey = `${student.id}-${group.id}`;

      if (!studentMap.has(compositeKey)) {
        studentMap.set(compositeKey, {
          student: { id: Number(student.id), first_name: student.first_name, last_name: student.last_name, phone_number: student.phone_number },
          group: { id: Number(group.id), name: group.name, monthly_price: Number(group.monthly_price) || 0 },
          month, year, relationGroupId: Number(group.id),
        });
      }
    }

    const paymentStudentsToLoad: number[] = [];
    for (const p of allPayments) {
      if (!p.group_id) continue;
      const ck = `${p.student_id}-${p.group_id}`;
      if (!studentMap.has(ck)) {
        paymentStudentsToLoad.push(Number(p.student_id));
      }
    }
    const uniqueStudentIds = [...new Set(paymentStudentsToLoad)];
    if (uniqueStudentIds.length > 0) {
      const extraStudents = await this.studentModel.findAll({
        where: { id: uniqueStudentIds },
        attributes: ['id', 'first_name', 'last_name', 'phone_number'],
      });
      const extraStudentMap = new Map(extraStudents.map(s => [Number(s.id), s]));
      const extraGroupIds = [...new Set(allPayments.filter(p => uniqueStudentIds.includes(Number(p.student_id)) && p.group_id).map(p => Number(p.group_id)))];
      const extraGroups = extraGroupIds.length > 0 ? await this.groupModel.findAll({
        where: { id: extraGroupIds },
        attributes: ['id', 'name', 'monthly_price'],

      }) : [];
      const extraGroupMap = new Map(extraGroups.map(g => [Number(g.id), g]));

      for (const p of allPayments) {
        const ck = `${p.student_id}-${p.group_id}`;
        if (studentMap.has(ck)) continue;
        const stu = extraStudentMap.get(Number(p.student_id));
        if (!stu || !p.group_id) continue;
        const grp = extraGroupMap.get(Number(p.group_id));
        if (!grp) continue;
        studentMap.set(ck, {
          student: { id: Number(p.student_id), first_name: stu.first_name, last_name: stu.last_name, phone_number: stu.phone_number },
          group: { id: Number(grp.id), name: grp.name, monthly_price: Number(grp.monthly_price) || 0 },
          month, year, relationGroupId: Number(grp.id),
        });
      }
    }
    // All lessons of these groups in this month, fetched once and counted in memory
    // (previously one COUNT query per student).
    const groupIds = [...new Set([...studentMap.values()].map(e => Number(e.relationGroupId)))];
    const monthLessons = new Map<number, number[]>();
    if (groupIds.length > 0) {
      const rows = await this.groupLessonModel.findAll({
        attributes: ['group_id', 'date'],
        where: { group_id: groupIds, day_type: { [Op.ne]: 'holiday' }, date: { [Op.gte]: monthStart, [Op.lt]: monthEnd } },
        raw: true,
      }) as any[];
      for (const r of rows) {
        const g = Number(r.group_id);
        if (!monthLessons.has(g)) monthLessons.set(g, []);
        monthLessons.get(g)!.push(new Date(r.date).getTime());
      }
      for (const list of monthLessons.values()) list.sort((a, b) => a - b);
    }
    const countIn = (list: number[] | undefined, from: number, to: number) =>
      list ? list.filter(t => t >= from && t < to).length : 0;
    const dayUtc = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());

    // Same pricing rule as the group page and the student card: a student who
    // joined after the 1st pays for the lessons from joining; one who left pays
    // for the lessons before leaving.
    const priceFor = (monthlyPrice: number, groupId: number, relation: any) => {
      const lessons = monthLessons.get(groupId);
      const totalLessons = lessons?.length || 0;
      // No lessons in the month (schedule ended or paused): nothing to pay.
      if (totalLessons === 0) return 0;
      let price = monthlyPrice;
      if (!relation) return price;
      const perLesson = monthlyPrice / totalLessons;
      const joinDate = new Date(relation.joined_date);
      if (dayUtc(joinDate) > Date.UTC(year, month - 1, 1)) {
        const remaining = countIn(lessons, joinDate.getTime(), monthEnd.getTime());
        price = remaining > 0 ? Math.round(perLesson * remaining) : 0;
      }
      if (relation.left_date) {
        const leftDate = new Date(relation.left_date);
        if (dayUtc(leftDate) < monthEnd.getTime()) {
          const attended = countIn(lessons, monthStart.getTime(), leftDate.getTime());
          price = Math.min(price, Math.round(perLesson * attended));
        }
      }
      return price;
    };

    const result: any[] = [];
    const pending: Array<{ item: any; groupId: number; since: number }> = [];
    const adjusted = await this.adjustmentsOf({ month, year, center_id });
    const referral = await referralDiscounts(this.sequelize, { month, year, center_id });
    for (const [, entry] of studentMap) {
      const monthlyPrice = entry.group.monthly_price;
      const groupId = entry.relationGroupId;
      const adj = adjusted.get(`${entry.student.id}-${groupId}-${month}-${year}`);

      const studentPayments = allPayments.filter(p => Number(p.student_id) === entry.student.id && Number(p.group_id) === groupId);
      const paidPayments = studentPayments.filter(p => p.status === PaymentStatus.PAID);
      const partialPayments = studentPayments.filter(p => p.status === PaymentStatus.PARTIAL);
      // A group with no lessons this month is not billed and not listed, unless money came in.
      if (!(monthLessons.get(groupId)?.length) && paidPayments.length + partialPayments.length === 0 && !adj) continue;
      const totalPaidAmount = paidPayments.reduce((sum, p) => sum + Number(p.amount), 0) +
        partialPayments.reduce((sum, p) => sum + Number(p.amount), 0);
      const latestPayment = studentPayments.length > 0 ? studentPayments.reduce((latest, p) =>
        new Date(p.created_at) > new Date(latest.created_at) ? p : latest
      ) : null;

      const relation = relations.find(r => Number(r.student_id) === entry.student.id && Number(r.group_id) === groupId);
      const studentPrice = ownPrice(monthlyPrice, relation);
      const pct = referral.get(`${entry.student.id}-${month}-${year}`) || 0;
      const computedPrice = discounted(priceFor(studentPrice, groupId, relation), pct);
      const effectivePrice = adj ? Number(adj.due_amount) : computedPrice;

      let status = PaymentStatus.UNPAID;
      if (totalPaidAmount >= effectivePrice && (effectivePrice > 0 || adj || pct >= 100)) {
        status = PaymentStatus.PAID;
      } else if (totalPaidAmount > 0) {
        status = PaymentStatus.PARTIAL;
      }

      const debt = Math.max(0, effectivePrice - totalPaidAmount);

      // Overdue lessons (past and current months only): counted below in one query.
      let overdueLessons = 0;
      let since: number | null = null;
      if (status !== PaymentStatus.PAID && relation && !isFutureMonth) {
        const allPaymentRecords = [...paidPayments, ...partialPayments];
        const lastPayment = allPaymentRecords.length > 0 ? allPaymentRecords.reduce((latest, p) =>
          new Date(p.paid_at || p.created_at) > new Date(latest.paid_at || latest.created_at) ? p : latest
        ) : null;
        since = (lastPayment?.paid_at ? new Date(lastPayment.paid_at) : new Date(relation.joined_date)).getTime();
      }

      result.push({
        student: entry.student,
        group: entry.group,
        payment: latestPayment ? { id: latestPayment.id, amount: latestPayment.amount, status: latestPayment.status, paid_at: latestPayment.paid_at, payment_type: latestPayment.payment_type, note: latestPayment.note, created_by: latestPayment.created_by, created_at: latestPayment.created_at, updated_at: latestPayment.updated_at, student_id: latestPayment.student_id, group_id: latestPayment.group_id, month, year } : null,
        status,
        month,
        year,
        monthly_price: studentPrice,
        effective_price: effectivePrice,
        adjusted: !!adj,
        computed_price: computedPrice,
        adjust_reason: adj?.reason || null,
        discount_percent: adj ? 0 : pct,
        discount_note: pct && !adj ? discountNote(pct) : null,
        paid_amount: totalPaidAmount,
        // Every payment behind paid_amount: the receipt of this row lists them all.
        payment_ids: [...paidPayments, ...partialPayments].map(p => Number(p.id)),
        debt,
        overdue_lessons: overdueLessons,
      });
      if (since !== null) pending.push({ item: result[result.length - 1], groupId, since });
    }

    if (pending.length > 0) {
      const minSince = new Date(Math.min(...pending.map(p => p.since)));
      const rows = await this.groupLessonModel.findAll({
        attributes: ['group_id', 'date'],
        where: { group_id: [...new Set(pending.map(p => p.groupId))], day_type: { [Op.ne]: 'holiday' }, date: { [Op.gte]: minSince, [Op.lt]: now } },
        raw: true,
      }) as any[];
      const byGroup = new Map<number, number[]>();
      for (const r of rows) {
        const g = Number(r.group_id);
        if (!byGroup.has(g)) byGroup.set(g, []);
        byGroup.get(g)!.push(new Date(r.date).getTime());
      }
      for (const p of pending) p.item.overdue_lessons = countIn(byGroup.get(p.groupId), p.since, now.getTime());
    }

    return result;
  }

  async getYearOverview(year: number, center_id?: number) {
    const now = new Date();
    const months = [];
    for (let m = 1; m <= 12; m++) {
      if (year < 2020 || year > new Date().getFullYear() + 5) {
        months.push({ month: m, year, total: 0, paid: 0, unpaid: 0, partial: 0 });
        continue;
      }
      const overview = await this.getStudentsOverview(m, year, center_id);
      const total = overview.length;
      const paid = overview.filter(i => i.status === 'paid').length;
      const unpaid = overview.filter(i => i.status === 'unpaid').length;
      const partial = overview.filter(i => i.status === 'partial').length;
      months.push({ month: m, year, total, paid, unpaid, partial });
    }
    return months;
  }

  async getMonthlyIncome(year: number, center_id?: number) {
    const where: any = { year, status: { [Op.in]: [PaymentStatus.PAID, PaymentStatus.PARTIAL] }, cancelled_at: null };
    if (center_id) where.center_id = center_id;
    const payments = await this.paymentModel.findAll({ where, raw: true });
    const result = [];
    for (let m = 1; m <= 12; m++) {
      const monthly = payments.filter((p: any) => p.month === m);
      const total = monthly.reduce((sum: number, p: any) => sum + Number(p.amount), 0);
      result.push({ month: m, year, total });
    }
    return result;
  }

  async getTotalDebt(month?: number, year?: number, center_id?: number) {
    const now = new Date();
    const m = month || now.getMonth() + 1;
    const y = year || now.getFullYear();
    const overview = await this.getStudentsOverview(m, y, center_id);
    const totalDebt = overview.reduce((sum: number, item: any) => sum + (item.debt || 0), 0);
    const debtorsCount = overview.filter((item: any) => (item.debt || 0) > 0).length;
    return { total_debt: totalDebt, debtors_count: debtorsCount, total_students: overview.length };
  }

  async getAllTimeTotal(center_id?: number) {
    const where: any = { status: { [Op.in]: [PaymentStatus.PAID, PaymentStatus.PARTIAL] }, cancelled_at: null };
    if (center_id) where.center_id = center_id;
    const total = await this.paymentModel.sum('amount', { where });
    return { total_income: total || 0 };
  }

  async findByGroup(groupId: number, month?: number, year?: number) {
    const now = new Date();
    const targetMonth = month || now.getMonth() + 1;
    const targetYear = year || now.getFullYear();

    const monthStart = new Date(targetYear, targetMonth - 1, 1);
    const monthEnd = new Date(targetYear, targetMonth, 0, 23, 59, 59);

    const group = await this.groupModel.findByPk(groupId, {
      attributes: ['id', 'name', 'monthly_price', 'closed_at'],
    });
    if (!group) {
      return [];
    }

    const groupMonthlyPrice = Number(group.monthly_price) || 0;
    const groupClosedAt = group?.closed_at;

    // Agar guruh yopilgan bo'lsa va target oy yopilgan oydan keyin bo'lsa, bo'sh qaytaramiz
    if (groupClosedAt) {
      const closeDate = new Date(groupClosedAt);
      const closeMonthStart = new Date(closeDate.getFullYear(), closeDate.getMonth(), 1);
      const requestedMonthStart = new Date(targetYear, targetMonth - 1, 1);
      if (requestedMonthStart > closeMonthStart) {
        return [];
      }
    }

    // Shu oyda guruhda faol bo'lgan studentlarni olish
    const isCurrentMonth = targetMonth === now.getMonth() + 1 && targetYear === now.getFullYear();
    const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const requestedMonthStart = new Date(targetYear, targetMonth - 1, 1);
    const isFutureMonth = requestedMonthStart > currentMonthStart;
    const groupStudentWhere: any = { group_id: groupId };
    groupStudentWhere.joined_date = { [Op.lte]: monthEnd };
    if (isCurrentMonth || isFutureMonth) {
      groupStudentWhere.left_date = null;
    } else {
      groupStudentWhere[Op.or] = [
        { left_date: null },
        { left_date: { [Op.gte]: monthStart } },
      ];
    }

    const groupStudents = await this.groupStudentModel.findAll({
      where: groupStudentWhere,
    });

    // Build student join_date map and left_date map
    const joinDateMap = new Map<number, Date>();
    const leftDateMap = new Map<number, Date>();
    for (const gs of groupStudents) {
      const sid = Number(gs.student_id);
      if (!joinDateMap.has(sid) || (gs.joined_date && (!joinDateMap.get(sid) || new Date(gs.joined_date) < joinDateMap.get(sid)!))) {
        joinDateMap.set(sid, new Date(gs.joined_date));
      }
      if (gs.left_date) {
        if (!leftDateMap.has(sid) || new Date(gs.left_date) > leftDateMap.get(sid)!) {
          leftDateMap.set(sid, new Date(gs.left_date));
        }
      }
    }

    const studentIds = groupStudents.map(gs => gs.student_id);
    const students = await this.studentModel.findAll({
      where: { id: studentIds },
      attributes: ['id', 'first_name', 'last_name', 'phone_number', 'password'],
    });

    const payments = await this.paymentModel.findAll({
      where: { group_id: groupId, month: targetMonth, year: targetYear, cancelled_at: null },
    });

    // Count total lessons in this month for the group (for proration)
    const totalLessonsInMonth = await this.groupLessonModel.count({
      where: {
        group_id: groupId,
        day_type: { [Op.ne]: 'holiday' },
        date: { [Op.gte]: monthStart, [Op.lt]: monthEnd },
      },
    });

    const overdueDays = Math.max(0, Math.floor((now.getTime() - monthStart.getTime()) / (1000 * 60 * 60 * 24)));

    // O'tgan oylarda dars o'tkazilmagan guruh o'quvchilari hisobotga kirmaydi
    // (students-overview sahifasi bilan bir xil tartib)
    // No lessons this month: nobody is billed; only students who still paid are shown.
    const reportStudents = totalLessonsInMonth === 0
      ? students.filter(s => payments.some(p => Number(p.student_id) === Number(s.id) && (p.status === PaymentStatus.PAID || p.status === PaymentStatus.PARTIAL)))
      : students;

    const studentsNeedingJoinProration = students.filter(s => {
      if (totalLessonsInMonth === 0) return false;
      const joinDate = joinDateMap.get(Number(s.id));
      if (!joinDate) return false;
      return Date.UTC(joinDate.getFullYear(), joinDate.getMonth(), joinDate.getDate()) > Date.UTC(targetYear, targetMonth - 1, 1);
    });
    const remainingLessonsMap = new Map<number, number>();
    if (studentsNeedingJoinProration.length > 0) {
      for (const s of studentsNeedingJoinProration) {
        const joinDate = joinDateMap.get(Number(s.id))!;
        const key = Number(s.id);
        const count = await this.groupLessonModel.count({
          where: { group_id: groupId, day_type: { [Op.ne]: 'holiday' }, date: { [Op.gte]: joinDate, [Op.lt]: monthEnd } },
        });
        remainingLessonsMap.set(key, count);
      }
    }

    const studentsNeedingLeftProration = students.filter(s => {
      if (totalLessonsInMonth === 0) return false;
      const leftDate = leftDateMap.get(Number(s.id));
      if (!leftDate) return false;
      return Date.UTC(leftDate.getFullYear(), leftDate.getMonth(), leftDate.getDate()) < monthEnd.getTime();
    });
    const leftRemainingLessonsMap = new Map<number, number>();
    if (studentsNeedingLeftProration.length > 0) {
      for (const s of studentsNeedingLeftProration) {
        const leftDate = leftDateMap.get(Number(s.id))!;
        const key = Number(s.id);
        const count = await this.groupLessonModel.count({
          where: { group_id: groupId, day_type: { [Op.ne]: 'holiday' }, date: { [Op.gte]: monthStart, [Op.lt]: leftDate } },
        });
        leftRemainingLessonsMap.set(key, count);
      }
    }

    // Each student's own price, when one is set for this group.
    const customPrices = new Map<number, any>();
    for (const gs of groupStudents as any[]) {
      if (gs.custom_price !== null && gs.custom_price !== undefined) customPrices.set(Number(gs.student_id), gs.custom_price);
    }
    const adjusted = await this.adjustmentsOf({ month: targetMonth, year: targetYear, group_id: groupId });
    const referral = await referralDiscounts(this.sequelize, { month: targetMonth, year: targetYear });
    const result = reportStudents.map((s) => {
      const monthlyPrice = ownPrice(groupMonthlyPrice, { custom_price: customPrices.get(Number(s.id)) });
      const adj = adjusted.get(`${s.id}-${groupId}-${targetMonth}-${targetYear}`);
      const rowJoinDate = joinDateMap.get(Number(s.id));
      const rowLeftDate = leftDateMap.get(Number(s.id));
      const studentPayments = payments.filter(p => Number(p.student_id) === Number(s.id));
      // Faqat haqiqiy to'langan to'lovlar hisobga olinadi (UNPAID avto-yozuvlar emas)
      const settledPayments = studentPayments.filter(p =>
        p.status === PaymentStatus.PAID || p.status === PaymentStatus.PARTIAL,
      );
      const paidAmount = settledPayments.reduce((sum, p) => sum + Number(p.amount), 0);
      const payment = settledPayments.length > 0
        ? settledPayments.reduce((latest, p) =>
            new Date(p.paid_at || p.created_at) > new Date(latest.paid_at || latest.created_at) ? p : latest,
          )
        : null;

      let effectivePrice = totalLessonsInMonth > 0 ? monthlyPrice : 0;
      if (totalLessonsInMonth > 0) {
        const joinDate = joinDateMap.get(Number(s.id));
        if (joinDate && Date.UTC(joinDate.getFullYear(), joinDate.getMonth(), joinDate.getDate()) > Date.UTC(targetYear, targetMonth - 1, 1)) {
          const remainingLessons = remainingLessonsMap.get(Number(s.id)) || 0;
          if (remainingLessons > 0) {
            const pricePerLesson = monthlyPrice / totalLessonsInMonth;
            effectivePrice = Math.round(pricePerLesson * remainingLessons);
          } else {
            effectivePrice = 0;
          }
        }
        const leftDate = leftDateMap.get(Number(s.id));
        if (leftDate && Date.UTC(leftDate.getFullYear(), leftDate.getMonth(), leftDate.getDate()) < monthEnd.getTime()) {
          const remainingLessons = leftRemainingLessonsMap.get(Number(s.id));
          if (remainingLessons !== undefined) {
            const pricePerLesson = monthlyPrice / totalLessonsInMonth;
            effectivePrice = Math.min(effectivePrice, Math.round(pricePerLesson * remainingLessons));
          }
        }
      }

      const pct = referral.get(`${s.id}-${targetMonth}-${targetYear}`) || 0;
      effectivePrice = discounted(effectivePrice, pct);
      const computedPrice = effectivePrice;
      if (adj) effectivePrice = Number(adj.due_amount);

      let status = PaymentStatus.UNPAID;
      if (paidAmount >= effectivePrice && (effectivePrice > 0 || adj || (pct >= 100 && totalLessonsInMonth > 0))) status = PaymentStatus.PAID;
      else if (paidAmount > 0) status = PaymentStatus.PARTIAL;

      const debt = Math.max(0, effectivePrice - paidAmount);

      const paymentType = payment?.payment_type || null;

      return {
        student: { id: s.id, first_name: s.first_name, last_name: s.last_name, phone_number: s.phone_number, password: (s as any).password },
        group: { id: groupId, name: group?.name || '', monthly_price: monthlyPrice },
        payment: payment || null,
        payment_type: paymentType,
        status,
        month: targetMonth,
        year: targetYear,
        monthly_price: monthlyPrice,
        effective_price: effectivePrice,
        adjusted: !!adj,
        computed_price: computedPrice,
        discount_percent: adj ? 0 : pct,
        discount_note: pct && !adj ? discountNote(pct) : null,
        paid_amount: paidAmount,
        debt,
        overdue_days: status === PaymentStatus.PAID ? 0 : overdueDays,
        joined_date: rowJoinDate ? localDateStr(rowJoinDate) : null,
        left_date: rowLeftDate ? localDateStr(rowLeftDate) : null,
      };
    });

    return result;
  }

  /**
   * An administrator's correction of a recorded payment: the amount, how it was paid (cash, card,
   * both, online), the date, the note and the status. It is checked more strictly than `update`
   * (which the pay flows use), stamped with who changed it and when, and written to the audit log
   * with the old and the new values.
   */
  async edit(id: number, body: any, user?: any) {
    const payment = await this.paymentModel.findByPk(id);
    if (!payment) throw new NotFoundException("To'lov topilmadi");
    if (payment.cancelled_at) throw new BadRequestException("Bekor qilingan to'lovni tahrirlab bo'lmaydi");
    const amount = body?.amount !== undefined ? Number(body.amount) : Number(payment.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 100_000_000) throw new BadRequestException("Summa 1 dan 100 000 000 gacha bo'lsin");
    const type = body?.payment_type !== undefined ? String(body.payment_type || '') : payment.payment_type || '';
    const allowed = ['naqt', 'karta', 'click', 'payme', 'uzum', 'paynet', 'yarim_naqt_yarim_karta'];
    if (type && !allowed.includes(type)) throw new BadRequestException("To'lov turi noto'g'ri");
    const dto: any = { amount, payment_type: type || undefined };
    if (type === 'yarim_naqt_yarim_karta') {
      const cash = Number(body?.cash_amount ?? payment.cash_amount ?? 0);
      const card = Number(body?.card_amount ?? payment.card_amount ?? 0);
      if (!(cash > 0) || !(card > 0)) throw new BadRequestException('Naqd va karta summalarini kiriting');
      if (Math.abs(cash + card - amount) > 0.5) throw new BadRequestException("Naqd va karta yig'indisi to'lov summasiga teng bo'lsin");
      dto.cash_amount = cash;
      dto.card_amount = card;
    }
    if (body?.note !== undefined) dto.note = String(body.note ?? '').trim().slice(0, 250);
    if (body?.status !== undefined) {
      if (![PaymentStatus.PAID, PaymentStatus.PARTIAL].includes(body.status)) throw new BadRequestException("Holat 'paid' yoki 'partial' bo'lsin");
      dto.status = body.status;
    }
    if (body?.paid_at) {
      const d = new Date(body.paid_at);
      if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 60_000) throw new BadRequestException("Sana noto'g'ri yoki kelajakda");
      dto.paid_at = d.toISOString();
    }
    const before = {
      amount: Number(payment.amount),
      payment_type: payment.payment_type,
      note: payment.note,
      status: payment.status,
      paid_at: payment.paid_at,
    };
    const by = String(user?.full_name || user?.name || [user?.first_name, user?.last_name].filter(Boolean).join(' ') || 'Administrator');
    const updated = await this.update(id, dto, user);
    await this.sequelize.query(`UPDATE payments SET edited_at = NOW(), edited_by = :by, edit_count = COALESCE(edit_count, 0) + 1 WHERE id = :id`, {
      replacements: { by, id },
    });
    this.auditService.log({
      admin_id: user?.id || user?.sub || 0,
      admin_name: by,
      action: 'update',
      entity_type: 'payment',
      entity_id: id,
      entity_name: 'To\'lov tahrirlandi',
      description: `To'lov tahrirlandi: ${before.amount} -> ${amount} so'm | ${before.payment_type || '-'} -> ${type || '-'} | Admin: ${by}`,
      center_id: payment.center_id,
      details: { before, after: { amount, payment_type: type, note: dto.note, status: dto.status, paid_at: dto.paid_at }, admin_name: by },
    });
    this.cacheService.del(`cache:${payment.center_id || 'global'}:/payments`);
    return updated;
  }

  async update(id: number, dto: UpdatePaymentDto, user?: any) {
    const payment = await this.paymentModel.findByPk(id, {
      include: [
        { model: StudentModel, attributes: ['id', 'first_name', 'last_name', 'phone_number'] },
        { model: GroupModel, attributes: ['id', 'name'] },
      ],
    });
    if (!payment) throw new NotFoundException('To\'lov topilmadi');
    if (payment.cancelled_at) throw new BadRequestException("Bekor qilingan to'lovni tahrirlab bo'lmaydi");
    if (dto.amount !== undefined && !(Number(dto.amount) > 0)) throw new BadRequestException("To'lov summasi 0 dan katta bo'lishi kerak");
    delete (dto as any).center_id; // a payment never moves between centers
    
    // Agar status "paid" o'zgartirilsa, avtomatik paid_at-ni bugunning sanasiga tenglash
    if ((dto.status === PaymentStatus.PAID || dto.status === PaymentStatus.PARTIAL) && !dto.paid_at && !payment.paid_at) {
      dto.paid_at = new Date().toISOString();
    }
    
    // Agar paid_at berilsa, lekin status berilmasa, status PAID bo'ladi
    if (dto.paid_at && !dto.status) {
      dto.status = PaymentStatus.PAID;
    }

    const oldStatus = payment.status;
    const oldAmount = Number(payment.amount);
    
    const newStatus = dto.status || oldStatus;
    const newAmount = dto.amount !== undefined ? Number(dto.amount) : oldAmount;

    // Split payment handling
    if (dto.payment_type === 'yarim_naqt_yarim_karta') {
      (dto as any).cash_amount = dto.cash_amount || 0;
      (dto as any).card_amount = dto.card_amount || 0;
    } else if (dto.payment_type && dto.payment_type !== 'yarim_naqt_yarim_karta') {
      (dto as any).cash_amount = null;
      (dto as any).card_amount = null;
    }

    // Payment row and center balance change together or not at all.
    let balanceDiff = 0;
    if (oldStatus === PaymentStatus.PAID || oldStatus === PaymentStatus.PARTIAL) balanceDiff -= oldAmount;
    if (newStatus === PaymentStatus.PAID || newStatus === PaymentStatus.PARTIAL) balanceDiff += newAmount;
    await this.sequelize.transaction(async (transaction) => {
      await payment.update(dto, { transaction });
      await this.addToBalance(payment.center_id, balanceDiff, transaction);
    });

    // Agar receipt bo'lsa, uning ham summasini yangilash
    if (dto.amount !== undefined || dto.status !== undefined) {
      try {
        const receipts = await this.receiptModel.findAll({
          where: { payment_id: id },
        });
        for (const receipt of receipts) {
          const updateData: any = {};
          if (dto.amount !== undefined) {
            updateData.amount = dto.amount;
            updateData.total = dto.amount - Number(receipt.discount) + Number(receipt.penalty);
          }
          if (dto.status !== undefined) {
            if (dto.status === PaymentStatus.UNPAID) {
              updateData.status = 'pending';
            }
          }
          if (Object.keys(updateData).length > 0) {
            await receipt.update(updateData);
          }
        }
      } catch (err) {
        this.logger.error(`Failed to update receipt for payment ${id}: ${(err as any).message}`);
      }
    }
    
    const adminName = user?.full_name || user?.name || 'Unknown';
    const adminId = user?.id || user?.sub || 0;
    const studentName = payment.student ? `${(payment.student as any).first_name} ${(payment.student as any).last_name}`.trim() : (payment as any).student_name || '';
    const monthLabel = monthNames[Number(payment.month) - 1] || payment.month;

    this.auditService.log({
      admin_id: adminId,
      admin_name: adminName,
      action: 'update',
      entity_type: 'payment',
      entity_id: id,
      entity_name: studentName,
      description: `To'lov yangilandi: ${studentName} | ${newAmount} so'm | ${monthLabel} ${payment.year} | ${oldStatus} -> ${newStatus} | Admin: ${adminName}`,
      center_id: payment.center_id,
      details: {
        student_name: studentName,
        old_amount: oldAmount,
        new_amount: newAmount,
        old_status: oldStatus,
        new_status: newStatus,
        month: payment.month,
        year: payment.year,
        admin_name: adminName,
      },
    });

    this.cacheService.del(`cache:${payment.center_id || 'global'}:/payments`);

    const updatedPayment = await this.paymentModel.findByPk(id, {
      include: [
        { model: StudentModel, attributes: ['id', 'first_name', 'last_name'] },
        { model: GroupModel, attributes: ['id', 'name'] },
      ],
    });

    // Send Telegram notification if status changed
    const student = await this.studentModel.findByPk(payment.student_id);
    if ((newStatus === PaymentStatus.PAID && oldStatus !== PaymentStatus.PAID) ||
        (newStatus === PaymentStatus.PARTIAL && oldStatus !== PaymentStatus.PARTIAL)) {
      this.notifyTelegramOnPayment(updatedPayment, student, 'updated').catch(err =>
        this.logger.error(`Failed to send telegram notification: ${err.message}`)
      );
    }

    return updatedPayment;
  }

  async remove(id: number, user?: any, why?: { reason?: string; confirm?: string }) {
    const payment = await this.paymentModel.findByPk(id, {
      include: [
        { model: StudentModel, attributes: ['id', 'first_name', 'last_name'] },
      ],
    });
    if (!payment) throw new NotFoundException('To\'lov topilmadi');
    // Cancelling twice would take the money off the balance twice.
    if (payment.cancelled_at) throw new BadRequestException("To'lov allaqachon bekor qilingan");
    // Cancelling takes the money off the books: it needs a reason and a typed confirmation, checked here
    // as well so no other client can skip the screen's prompts.
    const reason = String(why?.reason ?? '').trim();
    if (reason.length < 5) throw new BadRequestException("Bekor qilish sababini yozing (kamida 5 belgi)");
    if (String(why?.confirm ?? '').trim().toUpperCase() !== 'BEKOR') throw new BadRequestException("Tasdiqlash uchun BEKOR so'zini yozing");

    const studentName = payment.student ? `${(payment.student as any).first_name} ${(payment.student as any).last_name}`.trim() : '';
    const monthLabel = monthNames[Number(payment.month) - 1] || payment.month;
    const adminName = user?.full_name || user?.name || 'Unknown';
    const adminId = user?.id || user?.sub || 0;
    const amount = Number(payment.amount);

    // Soft-delete and balance change in one transaction.
    await this.sequelize.transaction(async (transaction) => {
      await payment.update({ cancelled_at: new Date(), cancel_reason: reason.slice(0, 300), cancelled_by: String(adminName).slice(0, 120) } as any, { transaction });
      if (payment.status === PaymentStatus.PAID || payment.status === PaymentStatus.PARTIAL) {
        await this.addToBalance(payment.center_id, -amount, transaction);
      }
    });

    // Update associated receipts to cancelled
    try {
      const receipts = await this.receiptModel.findAll({ where: { payment_id: id } });
      for (const receipt of receipts) {
        await receipt.update({ status: ReceiptStatus.CANCELLED } as any);
      }
    } catch (err) {
      this.logger.error(`Failed to update receipt status for payment ${id}: ${(err as any).message}`);
    }

    this.auditService.log({
      admin_id: adminId,
      admin_name: adminName,
      action: 'delete',
      entity_type: 'payment',
      entity_id: id,
      entity_name: studentName,
      description: `To'lov bekor qilindi: ${studentName} | ${amount} so'm | ${monthLabel} ${payment.year} | Sabab: ${reason} | Admin: ${adminName}`,
      center_id: payment.center_id,
      details: {
        student_name: studentName,
        reason,
        amount,
        month: payment.month,
        year: payment.year,
        admin_name: adminName,
      },
    });

    this.cacheService.del(`cache:${payment.center_id || 'global'}:/payments`);

    return { message: 'To\'lov bekor qilindi' };
  }

  async removeAllByCenter(center_id: number) {
    const payments = await this.paymentModel.findAll({
      where: { center_id },
      attributes: ['id'],
    });
    const paymentIds = payments.map(p => p.id);

    if (paymentIds.length > 0) {
      await this.receiptModel.destroy({ where: { payment_id: paymentIds } });
      const deleteCount = await this.paymentModel.destroy({
        where: { id: paymentIds },
      });
      this.cacheService.del(`cache:${center_id}:/payments`);
      this.cacheService.del(`cache:global:/payments`);
      return { message: `${deleteCount} ta to'lov o'chirildi`, deleted_count: deleteCount };
    }

    return { message: 'To\'lov topilmadi', deleted_count: 0 };
  }

  async getStats(center_id?: number) {
    const where: any = { cancelled_at: null };
    if (center_id) where.center_id = center_id;
    const [totalPayments, paidCount, unpaidCount, partialCount, totalAmount] = await Promise.all([
      this.paymentModel.count({ where }),
      this.paymentModel.count({ where: { ...where, status: PaymentStatus.PAID } }),
      this.paymentModel.count({ where: { ...where, status: PaymentStatus.UNPAID } }),
      this.paymentModel.count({ where: { ...where, status: PaymentStatus.PARTIAL } }),
      this.paymentModel.sum('amount', { where: { ...where, status: { [Op.in]: [PaymentStatus.PAID, PaymentStatus.PARTIAL] } } }),
    ]);
    return { total: totalPayments, paid: paidCount, unpaid: unpaidCount, partial: partialCount, total_amount: totalAmount || 0 };
  }

  async getTodayStats(center_id?: number) {
    const { start, end } = dayRange();
    const todayStart = localDateStr(start);
    const where: any = {
      paid_at: { [Op.gte]: start, [Op.lt]: end },
      status: { [Op.in]: [PaymentStatus.PAID, PaymentStatus.PARTIAL] },
      cancelled_at: null,
    };
    if (center_id) where.center_id = center_id;

    const payments = await this.paymentModel.findAll({ where, raw: true });

    let totalAmount = 0;
    let totalCash = 0;
    let totalCard = 0;
    let splitCount = 0;
    let splitCashAmount = 0;
    let splitCardAmount = 0;
    let naqtCount = 0;
    let naqtAmount = 0;
    let kartaCount = 0;
    let kartaAmount = 0;
    let clickCount = 0;
    let clickAmount = 0;
    let otherCount = 0;
    let count = 0;

    for (const p of payments as any[]) {
      const amount = Number(p.amount) || 0;
      totalAmount += amount;
      count++;

      if (p.payment_type === 'yarim_naqt_yarim_karta') {
        splitCount++;
        const cashPart = Number(p.cash_amount) || 0;
        const cardPart = Number(p.card_amount) || 0;
        splitCashAmount += cashPart;
        splitCardAmount += cardPart;
        totalCash += cashPart;
        totalCard += cardPart;
      } else if (p.payment_type === 'naqt') {
        naqtCount++;
        naqtAmount += amount;
        totalCash += amount;
      } else if (p.payment_type === 'karta') {
        kartaCount++;
        kartaAmount += amount;
        totalCard += amount;
      } else if (p.payment_type === 'click') {
        // Click is an electronic transfer: it never lands in the cash drawer.
        clickCount++;
        clickAmount += amount;
        totalCard += amount;
      } else {
        otherCount++;
        totalCash += amount;
      }
    }

    return {
      date: todayStart,
      total_count: count,
      total_amount: totalAmount,
      total_cash: totalCash,
      total_card: totalCard,
      split_count: splitCount,
      split_cash_amount: splitCashAmount,
      split_card_amount: splitCardAmount,
      naqt_count: naqtCount,
      naqt_amount: naqtAmount,
      karta_count: kartaCount,
      karta_amount: kartaAmount,
      click_count: clickCount,
      click_amount: clickAmount,
      other_count: otherCount,
    };
  }

  async autoGenerateMonthlyPayments() {
    const now = new Date();
    const month = now.getMonth() + 1;
    const year = now.getFullYear();
    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month, 0, 23, 59, 59);
    const groups = await this.groupModel.findAll({ where: { monthly_price: { [Op.gt]: 0 } } });
    if (groups.length === 0) return { created: 0, month, year };

    const groupIds = groups.map(g => Number(g.id));
    let created = 0;

    const totalLessonsByGroup = new Map<number, number>();
    const lessonRows = await this.groupLessonModel.findAll({
      attributes: ['group_id', [Sequelize.fn('COUNT', Sequelize.col('id')), 'count']],
      where: { group_id: groupIds, day_type: { [Op.ne]: 'holiday' }, date: { [Op.gte]: monthStart, [Op.lt]: monthEnd } },
      group: ['group_id'],
      raw: true,
    }) as any[];
    for (const row of lessonRows) {
      totalLessonsByGroup.set(Number(row.group_id), Number(row.count));
    }

    const existingPayments = await this.paymentModel.findAll({
      where: { month, year, group_id: groupIds },
      attributes: ['student_id', 'group_id'],
      raw: true,
    });
    const existingSet = new Set<string>();
    for (const p of existingPayments as any[]) {
      existingSet.add(`${p.student_id}-${p.group_id}`);
    }

    const studentCenterIds = new Map<number, number | null>();
    const referral = await referralDiscounts(this.sequelize, { month, year });
    for (const group of groups) {
      const totalLessonsInMonth = totalLessonsByGroup.get(Number(group.id)) || 0;
      const monthlyPrice = Number(group.monthly_price);
      const relations = await this.groupStudentModel.findAll({
        where: { group_id: group.id, left_date: null },
        attributes: ['student_id', 'joined_date', 'custom_price'],
      });

      for (const rel of relations) {
        const key = `${rel.student_id}-${group.id}`;
        if (existingSet.has(key)) continue;

        const relPrice = ownPrice(monthlyPrice, rel);
        let amount = relPrice;
        if (totalLessonsInMonth > 0 && rel.joined_date) {
          const joinDate = new Date(rel.joined_date);
          if (Date.UTC(joinDate.getFullYear(), joinDate.getMonth(), joinDate.getDate()) > Date.UTC(year, month - 1, 1)) {
            const remainingLessons = await this.groupLessonModel.count({
              where: { group_id: group.id, day_type: { [Op.ne]: 'holiday' }, date: { [Op.gte]: joinDate, [Op.lt]: monthEnd } },
            });
            if (remainingLessons > 0) {
              amount = Math.round((relPrice / totalLessonsInMonth) * remainingLessons);
            } else {
              amount = 0;
            }
          }
        }

        const pct = referral.get(`${rel.student_id}-${month}-${year}`) || 0;
        amount = discounted(amount, pct);
        if (pct && amount === 0) continue; // the whole month is a gift: nothing to collect

        let centerId = studentCenterIds.get(Number(rel.student_id));
        if (centerId === undefined) {
          const stu = await this.studentModel.findByPk(rel.student_id, { attributes: ['center_id'] });
          centerId = stu?.center_id || null;
          studentCenterIds.set(Number(rel.student_id), centerId);
        }

        await this.paymentModel.create({
          student_id: rel.student_id,
          group_id: group.id,
          amount,
          month,
          year,
          status: PaymentStatus.UNPAID,
          center_id: centerId,
        });
        created++;
      }
    }
    return { created, month, year };
  }

  async sendPaymentReminders() {
    const now = new Date();
    const month = now.getMonth() + 1;
    const year = now.getFullYear();
    const unpaidPayments = await this.paymentModel.findAll({
      where: { month, year, status: PaymentStatus.UNPAID },
      include: [{ model: StudentModel, attributes: ['id', 'first_name', 'last_name'] }],
    });
    let sent = 0;
    for (const payment of unpaidPayments) {
      const student = payment.student as any;
      if (!student) continue;
      await this.notificationService.send({
        userId: Number(student.id),
        title: "To'lov eslatmasi",
        description: `Hurmatli ${student.first_name}, ${(payment as any).month}-oy uchun to'lov qilish muddati yaqin. Iltimos, to'lovni amalga oshiring.`,
        link: '/payments',
      } as any);
      sent++;
    }
    return { sent };
  }

  async checkLessonReminders(groupId: number) {
    const now = new Date();
    const month = now.getMonth() + 1;
    const year = now.getFullYear();
    const startOfMonth = new Date(year, month - 1, 1);

    const lessonCount = await GroupLessonModel.count({
      where: { group_id: groupId, date: { [Op.gte]: startOfMonth } },
    });

    if (lessonCount < 3) return { sent: 0, reason: `${lessonCount} ta dars o'tkazilgan, 3 ta bo'lishi kerak` };

    const unpaid = await this.paymentModel.findAll({
      where: { group_id: groupId, month, year, status: PaymentStatus.UNPAID },
      include: [{ model: StudentModel, attributes: ['id', 'first_name', 'last_name'] }],
    });

    let sent = 0;
    for (const p of unpaid) {
      const student = p.student as any;
      if (!student) continue;
      await this.notificationService.send({
        userId: Number(student.id),
        title: "To'lov eslatmasi",
        description: `Hurmatli ${student.first_name}, guruhda 3 ta dars o'tdi. Iltimos, ${month}-oy uchun to'lovni amalga oshiring!`,
        link: '/payments',
      } as any);
      sent++;
    }
    return { sent, total_unpaid: unpaid.length };
  }

  async sendAbsenceNotification(studentId: number, lessonDate: string) {
    const student = await this.studentModel.findByPk(studentId, {
      attributes: ['id', 'first_name', 'last_name'],
      include: [{ model: ParentStudentModel, as: 'parent_links' }],
    });
    if (!student) throw new NotFoundException('Student topilmadi');

    await this.notificationService.send({
      userId: Number(studentId),
      title: 'Darsga kelmadingiz',
      description: `${student.first_name}, siz ${lessonDate} sanasidagi darsga kelmadingiz.`,
      link: '/attendance',
    } as any);

    const parentLinks = (student as any).parent_links || [];
    for (const link of parentLinks) {
      const parent = await this.parentModel.findByPk(link.parent_id);
      if (parent) {
        await this.notificationService.send({
          userId: Number(parent.id),
          title: "Farzandingiz darsga kelmadi",
          description: `Farzandingiz ${student.first_name} ${lessonDate} sanasidagi darsga kelmadi.`,
          link: '/attendance',
        } as any);
      }
    }
    return { message: 'Bildirishnoma yuborildi' };
  }

  async exportToExcel(month: number, year: number, center_id?: number) {
    const data = await this.getStudentsOverview(month, year, center_id);
    const monthNames = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];

    const paymentTypeLabel = (type: string | null | undefined) => {
      if (!type) return '-';
      const map: any = { click: 'Click', naqt: 'Naqd', karta: 'Karta', yarim_naqt_yarim_karta: 'Yarim naqd/karta' };
      return map[type] || type;
    };

    const exportData = data.map((item: any, index: number) => ({
      'No': index + 1,
      'Student Ismi': `${item.student.first_name} ${item.student.last_name}`,
      'Telefon': item.student.phone_number || '-',
      'Guruh': item.group?.name || '-',
      'Oy': monthNames[month - 1],
      'Yil': year,
      'Oylik narx': item.monthly_price,
      'Unumli narx': item.effective_price,
      'To\'langan': item.paid_amount,
      'Qarz': item.debt,
      'Status': item.status === 'paid' ? 'To\'langan' : item.status === 'unpaid' ? 'To\'lanmagan' : 'Qisman',
      'To\'lov turi': paymentTypeLabel(item.payment?.payment_type),
      'Kechikkan darslar': item.overdue_lessons || 0,
      'Izoh': item.payment?.note || '',
    }));

    const totalStudents = data.length;
    const totalPaid = data.filter((i: any) => i.status === 'paid').length;
    const totalUnpaid = data.filter((i: any) => i.status === 'unpaid').length;
    const totalPartial = data.filter((i: any) => i.status === 'partial').length;
    const sumOylik = data.reduce((s: number, i: any) => s + Number(i.monthly_price), 0);
    const sumEffective = data.reduce((s: number, i: any) => s + Number(i.effective_price), 0);
    const sumPaid = data.reduce((s: number, i: any) => s + Number(i.paid_amount), 0);
    const sumDebt = data.reduce((s: number, i: any) => s + Number(i.debt), 0);

    return { exportData, summary: { totalStudents, totalPaid, totalUnpaid, totalPartial, sumOylik, sumEffective, sumPaid, sumDebt, month, year } };
  }

  async getStudentDebts(studentId: number, center_id?: number) {
    const student = await this.studentModel.findByPk(studentId, {
      attributes: ['id', 'first_name', 'last_name', 'phone_number', 'password', 'center_id'],
    });
    if (!student) throw new NotFoundException('Student topilmadi');
    if (center_id && Number(student.center_id) !== center_id) {
      throw new NotFoundException('Student topilmadi');
    }

    const now = new Date();
    const debts: any[] = [];
    const paidPayments: any[] = [];
    const orphanedPayments: any[] = [];
    const processedMonths = new Set<string>();

    const allPayments = await this.paymentModel.findAll({
      where: { student_id: studentId, cancelled_at: null },
      include: [{ model: GroupModel, attributes: ['id', 'name', 'monthly_price'] }],
    });

    const groupStudents = await this.groupStudentModel.findAll({
      where: { student_id: studentId },
      include: [{ model: GroupModel, as: 'group', attributes: ['id', 'name', 'monthly_price'] }],
    });

    const adjusted = await this.adjustmentsOf({ student_id: studentId });
    const referral = await referralDiscounts(this.sequelize, { student_id: studentId });
    const groupIds = groupStudents.map(gs => Number(gs.group_id)).filter(Boolean);
    const lessonCountByGroupMonth = new Map<string, number>();
    if (groupIds.length > 0) {
      const lessonRows = await this.sequelize.query(`
        SELECT
          group_id,
          EXTRACT(YEAR FROM date)::int as year,
          EXTRACT(MONTH FROM date)::int as month,
          COUNT(*)::int as count
        FROM group_lessons
        WHERE group_id = ANY($1::int[]) AND COALESCE(day_type, 'lesson') <> 'holiday'
        GROUP BY group_id, EXTRACT(YEAR FROM date), EXTRACT(MONTH FROM date)
      `, {
        bind: [groupIds],
        type: QueryTypes.SELECT,
      }) as any[];
      for (const row of lessonRows) {
        const key = `${row.group_id}-${row.year}-${row.month}`;
        lessonCountByGroupMonth.set(key, row.count);
      }
    }

    for (const groupStudent of groupStudents) {
      const group = (groupStudent as any).group;
      if (!group) continue;

      const monthlyPrice = ownPrice(Number(group.monthly_price) || 0, groupStudent as any);
      const joinedDate = new Date(groupStudent.joined_date);
      const leftDate = groupStudent.left_date ? new Date(groupStudent.left_date) : null;
      const groupId = Number(group.id);

      let currentDate = new Date(joinedDate.getFullYear(), joinedDate.getMonth(), 1);
      const currentNow = new Date(now.getFullYear(), now.getMonth(), 1);

      while (currentDate <= currentNow && (!leftDate || currentDate <= new Date(leftDate.getFullYear(), leftDate.getMonth(), 1))) {
        const month = currentDate.getMonth() + 1;
        const year = currentDate.getFullYear();
        const monthKey = `${groupId}-${year}-${month}`;

        if (processedMonths.has(monthKey)) {
          currentDate = new Date(year, month, 1);
          continue;
        }
        processedMonths.add(monthKey);

        const monthStart = new Date(year, month - 1, 1);
        const monthEnd = new Date(year, month, 0, 23, 59, 59);
        const lessonKey = `${groupId}-${year}-${month}`;
        const totalLessons = lessonCountByGroupMonth.get(lessonKey) || 0;

        const monthPayments = allPayments.filter(p =>
          Number(p.month) === month &&
          Number(p.year) === year &&
          Number(p.group_id) === groupId
        );
        // Faqat haqiqiy to'langan to'lovlar hisobga olinadi (UNPAID avto-yozuvlar emas)
        const settledMonthPayments = monthPayments.filter(p =>
          p.status === PaymentStatus.PAID || p.status === PaymentStatus.PARTIAL,
        );
        const payment = settledMonthPayments.length > 0
          ? settledMonthPayments.reduce((latest, p) =>
              new Date(p.paid_at || p.created_at) > new Date(latest.paid_at || latest.created_at) ? p : latest,
            )
          : null;

        const adj = adjusted.get(`${studentId}-${groupId}-${month}-${year}`);
        if (totalLessons === 0 && !payment && !adj) {
          currentDate = new Date(year, month, 1);
          continue;
        }

        let effectivePrice = 0;
        if (totalLessons > 0) {
          effectivePrice = monthlyPrice;
          if (Date.UTC(joinedDate.getFullYear(), joinedDate.getMonth(), joinedDate.getDate()) > Date.UTC(year, month - 1, 1)) {
            const remainingLessons = await this.groupLessonModel.count({
              where: { group_id: groupId, day_type: { [Op.ne]: 'holiday' }, date: { [Op.gte]: joinedDate, [Op.lt]: monthEnd } },
            });
            if (remainingLessons > 0) {
              effectivePrice = Math.round((monthlyPrice / totalLessons) * remainingLessons);
            } else {
              effectivePrice = 0;
            }
          }
          if (leftDate && Date.UTC(leftDate.getFullYear(), leftDate.getMonth(), leftDate.getDate()) < monthEnd.getTime()) {
            const remainingLessons = await this.groupLessonModel.count({
              where: { group_id: groupId, day_type: { [Op.ne]: 'holiday' }, date: { [Op.gte]: monthStart, [Op.lt]: leftDate } },
            });
            if (remainingLessons > 0) {
              effectivePrice = Math.min(effectivePrice, Math.round((monthlyPrice / totalLessons) * remainingLessons));
            } else {
              effectivePrice = 0;
            }
          }
        }

        const paymentType = payment?.payment_type || null;
        // A hand-set amount replaces the computed one for this month.
        const pct = referral.get(`${studentId}-${month}-${year}`) || 0;
        const fullPrice = effectivePrice;
        effectivePrice = discounted(effectivePrice, pct);
        const computedPrice = effectivePrice;
        if (adj) effectivePrice = Number(adj.due_amount);
        const mark = { due_amount: effectivePrice, computed_amount: computedPrice, adjusted: !!adj, adjust_reason: adj?.reason || null, discount_percent: adj ? 0 : pct, discount_note: pct && !adj ? discountNote(pct) : null, price_before_discount: fullPrice };

        if (payment) {
          const paidAmount = settledMonthPayments.reduce((sum, p) => sum + Number(p.amount), 0);
          const isPaid = paidAmount >= effectivePrice && (effectivePrice > 0 || !!adj || pct >= 100);
          if (isPaid) {
            paidPayments.push({
              id: payment.id, month, year,
              group_id: groupId, group_name: group.name,
              amount: paidAmount, status: 'paid',
              paid_at: payment.paid_at,
              payment_type: paymentType,
              ...mark,
            });
          } else if (paidAmount > 0) {
            paidPayments.push({
              id: payment.id, month, year,
              group_id: groupId, group_name: group.name,
              amount: paidAmount, status: 'partial',
              paid_at: payment.paid_at,
              payment_type: paymentType,
              ...mark,
            });
            if (effectivePrice > paidAmount) {
              debts.push({
                month, year,
                group_id: groupId, group_name: group.name,
                amount: effectivePrice - paidAmount,
                full_amount: effectivePrice, paid_amount: paidAmount,
                status: 'partial',
                ...mark,
              });
            }
          } else {
            if (effectivePrice > 0) {
              debts.push({
                id: payment.id, month, year,
                group_id: groupId, group_name: group.name,
                amount: effectivePrice, status: payment.status || 'unpaid',
                ...mark,
              });
            }
          }
        } else {
          if ((totalLessons > 0 || adj) && monthStart <= now && effectivePrice > 0) {
            debts.push({
              month, year,
              group_id: groupId, group_name: group.name,
              amount: effectivePrice,
              status: 'unpaid',
              is_auto_generated: true,
              ...mark,
            });
          }
        }

        currentDate = new Date(year, month, 1);
      }
    }

    // 4. ORPHANED TO'LOVLAR (group_id = null) → alohida field
    for (const payment of allPayments) {
      if (!payment.group_id) {
        const exists = [...debts, ...paidPayments].some(
          item => item.month === Number(payment.month) && item.year === Number(payment.year)
        );
        if (!exists) {
          orphanedPayments.push({
            id: payment.id,
            month: payment.month, year: payment.year,
            amount: Number(payment.amount),
            status: payment.status,
            paid_at: payment.paid_at,
            payment_type: payment.payment_type,
            created_at: payment.created_at,
            note: payment.note,
          });
        }
      }
    }

    // 5. Sortirlash
    debts.sort((a, b) => (b.year - a.year) || (b.month - a.month));
    paidPayments.sort((a, b) => (b.year - a.year) || (b.month - a.month));
    orphanedPayments.sort((a, b) => (b.year - a.year) || (b.month - a.month));

    const monthNames = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];

    const activeGroups = groupStudents
      .filter(gs => !gs.left_date)
      .map(gs => ({ id: Number((gs as any).group?.id || gs.group_id), name: (gs as any).group?.name || '' }))
      .filter(g => g.id > 0);

    return {
      student: {
        id: student.id,
        first_name: student.first_name,
        last_name: student.last_name,
        phone_number: student.phone_number,
        password: (student as any).password,
      },
      debts: debts.map(d => ({ ...d, month_name: monthNames[d.month - 1] })),
      paid_payments: paidPayments.map(p => ({ ...p, month_name: monthNames[p.month - 1] })),
      orphaned_payments: orphanedPayments.map(p => ({ ...p, month_name: monthNames[p.month - 1] })),
      total_debt: debts.reduce((sum, d) => sum + (d.amount || 0), 0),
      paid_total: paidPayments.reduce((sum, p) => sum + (p.amount || 0), 0),
      student_groups: activeGroups,
      // The student's groups with the group price and their own price (if any), for the finance card.
      memberships: groupStudents
        .map((gs) => {
          const g = (gs as any).group;
          if (!g) return null;
          const groupPrice = Number(g.monthly_price) || 0;
          return {
            group_id: Number(g.id),
            group_name: g.name,
            group_price: groupPrice,
            custom_price: (gs as any).custom_price !== null && (gs as any).custom_price !== undefined ? Number((gs as any).custom_price) : null,
            monthly_price: ownPrice(groupPrice, gs as any),
            joined_date: gs.joined_date,
            left_date: gs.left_date || null,
            active: !gs.left_date,
          };
        })
        .filter(Boolean),
      // Months whose amount due was set by hand, newest first.
      adjustments: [...adjusted.values()]
        .map((a: any) => ({
          group_id: Number(a.group_id),
          month: Number(a.month),
          year: Number(a.year),
          month_name: monthNames[Number(a.month) - 1],
          due_amount: Number(a.due_amount),
          reason: a.reason || null,
          by: a.created_by || null,
          at: a.updated_at,
        }))
        .sort((a, b) => b.year - a.year || b.month - a.month),
    };
  }

  /* ------------------------------------------------------------------------ */
  /* Money that arrives online (Payme, Click, Uzum, Paynet, a card transfer    */
  /* the admin confirmed). It is booked as ordinary payments, so reports,      */
  /* debts and receipts see it like cash.                                     */
  /* ------------------------------------------------------------------------ */

  /**
   * Books `amount` so'm for a student inside the caller's transaction: the months in
   * `prefer` first, then the oldest debts, then (if anything is left) the coming months
   * of the student's group as a prepayment. Returns the new payment ids.
   */
  async recordIncoming(
    o: {
      studentId: number;
      amount: number;
      paymentType: string;
      note: string;
      prefer?: { group_id: number; month: number; year: number }[];
    },
    transaction: any,
  ): Promise<number[]> {
    const amount = Math.round(Number(o.amount) * 100) / 100;
    if (!(amount > 0)) return [];
    // One booking at a time per student: two providers confirming at once must not
    // both see the same month as unpaid.
    await this.sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:k))', {
      replacements: { k: `incoming:${o.studentId}` },
      transaction,
    });
    const student = await this.studentModel.findByPk(o.studentId, { transaction });
    if (!student) throw new NotFoundException('Student topilmadi');
    const centerId = student.center_id || null;
    const info = await this.getStudentDebts(o.studentId);

    const key = (g: number, m: number, y: number) => `${g}-${y}-${m}`;
    const preferred = new Set((o.prefer || []).map((p) => key(Number(p.group_id), Number(p.month), Number(p.year))));
    const debts = [...info.debts]
      .filter((d: any) => d.group_id && d.amount > 0)
      .sort((a: any, b: any) => {
        const pa = preferred.has(key(a.group_id, a.month, a.year)) ? 0 : 1;
        const pb = preferred.has(key(b.group_id, b.month, b.year)) ? 0 : 1;
        return pa - pb || a.year - b.year || a.month - b.month;
      });

    const rows: { group_id: number | null; month: number; year: number; amount: number; status: PaymentStatus; note: string }[] = [];
    let left = amount;
    for (const d of debts as any[]) {
      if (left <= 0) break;
      const pay = Math.min(left, Number(d.amount));
      rows.push({ group_id: d.group_id, month: d.month, year: d.year, amount: pay, status: pay >= Number(d.amount) ? PaymentStatus.PAID : PaymentStatus.PARTIAL, note: o.note });
      left = Math.round((left - pay) * 100) / 100;
    }

    if (left > 0) {
      // Prepayment: the coming months of the student's (first) active group.
      const g = info.student_groups[0];
      const group = g ? await this.groupModel.findByPk(g.id, { transaction }) : null;
      const rel = group
        ? await this.groupStudentModel.findOne({ where: { group_id: group.id, student_id: o.studentId, left_date: null }, attributes: ['custom_price'], transaction })
        : null;
      const price = ownPrice(Number(group?.monthly_price) || 0, rel as any);
      if (group && price > 0) {
        const referral = await referralDiscounts(this.sequelize, { student_id: o.studentId });
        const now = new Date();
        let month = now.getMonth() + 1;
        let year = now.getFullYear();
        for (let i = 0; i < 24 && left > 0; i++) {
          const [row] = (await this.sequelize.query(
            `SELECT COALESCE(SUM(amount), 0)::float AS paid FROM payments
             WHERE student_id = :s AND group_id = :g AND month = :m AND year = :y
               AND cancelled_at IS NULL AND status IN ('paid', 'partial')`,
            { replacements: { s: o.studentId, g: group.id, m: month, y: year }, type: QueryTypes.SELECT, transaction },
          )) as any[];
          const already = Number(row?.paid || 0) + rows.filter((r) => r.group_id === Number(group.id) && r.month === month && r.year === year).reduce((s, r) => s + r.amount, 0);
          const open = Math.max(0, discounted(price, referral.get(`${o.studentId}-${month}-${year}`)) - already);
          if (open > 0) {
            const pay = Math.min(left, open);
            rows.push({ group_id: Number(group.id), month, year, amount: pay, status: pay >= open ? PaymentStatus.PAID : PaymentStatus.PARTIAL, note: `${o.note} (oldindan)` });
            left = Math.round((left - pay) * 100) / 100;
          }
          month += 1;
          if (month > 12) { month = 1; year += 1; }
        }
      }
      if (left > 0) {
        const now = new Date();
        rows.push({ group_id: null, month: now.getMonth() + 1, year: now.getFullYear(), amount: left, status: PaymentStatus.PAID, note: `${o.note} (ortiqcha summa)` });
        left = 0;
      }
    }

    const paidAt = new Date().toISOString();
    const ids: number[] = [];
    for (const r of rows) {
      const p = await this.paymentModel.create({
        student_id: o.studentId,
        group_id: r.group_id,
        amount: r.amount,
        month: r.month,
        year: r.year,
        status: r.status,
        paid_at: paidAt,
        payment_type: o.paymentType,
        note: r.note,
        created_by: null,
        center_id: centerId,
      } as any, { transaction });
      ids.push(Number(p.id));
    }
    await this.addToBalance(centerId, amount, transaction);
    this.auditService.log({
      admin_id: 0,
      admin_name: o.paymentType,
      action: 'create',
      entity_type: 'payment',
      entity_id: ids[0] || 0,
      entity_name: `${student.first_name} ${student.last_name || ''}`.trim(),
      description: `Onlayn to'lov: ${student.first_name} ${student.last_name || ''} | ${amount} so'm | ${o.paymentType} | ${o.note}`,
      center_id: centerId,
      details: { amount, payment_type: o.paymentType, payment_ids: ids },
    });
    return ids;
  }

  /** Undoes payments booked by `recordIncoming` (a provider reversed the money). */
  async cancelIncoming(ids: number[], transaction: any) {
    if (!ids?.length) return;
    const rows = (await this.sequelize.query(
      `UPDATE payments SET cancelled_at = NOW() WHERE id IN (:ids) AND cancelled_at IS NULL
       RETURNING center_id, amount, status`,
      { replacements: { ids }, type: QueryTypes.SELECT, transaction },
    )) as any[];
    const byCenter = new Map<number, number>();
    for (const r of rows) {
      if (r.status === PaymentStatus.UNPAID || !r.center_id) continue;
      byCenter.set(Number(r.center_id), (byCenter.get(Number(r.center_id)) || 0) + Number(r.amount));
    }
    for (const [c, sum] of byCenter) await this.addToBalance(c, -sum, transaction);
  }

  /** After the booking committed: clear caches and tell the family (Telegram + in-app). */
  async notifyIncoming(ids: number[]) {
    if (!ids?.length) return;
    try {
      const payments = await this.paymentModel.findAll({
        where: { id: ids },
        include: [{ model: GroupModel, attributes: ['id', 'name', 'monthly_price'] }],
      });
      const first = payments[0];
      if (!first) return;
      this.cacheService.del(`cache:${first.center_id || 'global'}:/payments`);
      const student = await this.studentModel.findByPk(first.student_id);
      for (const p of payments) {
        if (p.group_id) await this.notifyTelegramOnPayment(p, student, 'created');
      }
    } catch (e: any) {
      this.logger.error(`notifyIncoming: ${e.message}`);
    }
  }

  private async notifyTelegramOnPayment(payment: any, student: any, action: 'created' | 'updated') {
    try {
      if (!payment || !student) return;

      const studentId = Number(payment.student_id || student.id);
      const centerId = payment.center_id || student.center_id;

      // Student Telegram chat topish
      const chat = await this.telegramChatModel.findOne({
        where: { student_id: studentId, center_id: centerId },
      });

      const monthLabel = monthNames[Number(payment.month) - 1] || payment.month;
      const amount = Number(payment.amount) || 0;
      const paymentStatus = payment.status;

      // Qolgan qarzdorlikni hisoblash
      let remainingDebt = 0;
      try {
        const overview = await this.getStudentsOverview(payment.month, payment.year, centerId);
        const entry = overview.find((o: any) => Number(o.student.id) === studentId);
        if (entry) {
          remainingDebt = entry.debt || 0;
        }
      } catch (e) {
        // Agar hisoblashda xatolik bo'lsa, payment ma'lumotidan foydalanamiz
        const monthlyPrice = Number(payment.group?.monthly_price) || 0;
        remainingDebt = Math.max(0, monthlyPrice - amount);
      }

      let message = '';
      let notifTitle = '';
      let notifDesc = '';

      if (paymentStatus === PaymentStatus.PAID) {
        const paidDate = payment.paid_at ? new Date(payment.paid_at).toLocaleDateString('uz-UZ', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
        message =
          `✅ <b>To'lov qabul qilindi!</b>\n\n` +
          `👤 Student: ${student.first_name} ${student.last_name || ''}\n` +
          `📚 Guruh: ${payment.group?.name || 'N/A'}\n` +
          `📅 Oy: ${monthLabel} ${payment.year}\n` +
          `💰 To'lov: ${amount.toLocaleString()} so'm\n` +
          `📆 To'lov sanasi: ${paidDate || 'N/A'}\n` +
          `✅ Holat: To'liq to'langan\n\n` +
          `✨ ${monthLabel} oyi uchun barcha qarzdorlik yopildi. Rahmat!`;

        notifTitle = `✅ To'lov qabul qilindi — ${monthLabel} ${payment.year}`;
        notifDesc =
          `${student.first_name}, ${monthLabel} oyi uchun ` +
          `${amount.toLocaleString()} so'm to'lov qabul qilindi. Barcha qarzdorlik yopildi.`;

        if (chat?.chat_id) {
          const botConfig = await this.sequelize.model('TelegramBotModel').findOne({
            where: { center_id: centerId },
          }) as any;

          if (botConfig?.bot_token && botConfig?.is_active) {
            try {
              await axios.post(
                `https://api.telegram.org/bot${botConfig.bot_token}/sendMessage`,
                { chat_id: chat.chat_id, text: message, parse_mode: 'HTML' },
                { timeout: 10000 },
              );
            } catch (err: any) {
              this.logger.error(`Failed to send telegram message: ${err.message}`);
            }
          }
        }
      } else if (paymentStatus === PaymentStatus.PARTIAL) {
        const paidDate = payment.paid_at ? new Date(payment.paid_at).toLocaleDateString('uz-UZ', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
        message =
          `🟡 <b>Qisman to'lov qabul qilindi</b>\n\n` +
          `👤 Student: ${student.first_name} ${student.last_name || ''}\n` +
          `📚 Guruh: ${payment.group?.name || 'N/A'}\n` +
          `📅 Oy: ${monthLabel} ${payment.year}\n` +
          `💰 To'langan: ${amount.toLocaleString()} so'm\n` +
          `📆 To'lov sanasi: ${paidDate || 'N/A'}\n` +
          `⚠️ Qolgan qarz: ${remainingDebt.toLocaleString()} so'm\n\n` +
          `Iltimos, qolgan qarzdorlikni ham to'lab qo'ying!`;

        notifTitle = `🟡 Qisman to'lov — ${monthLabel} ${payment.year}`;
        notifDesc =
          `${student.first_name}, ${monthLabel} oyi uchun ` +
          `${amount.toLocaleString()} so'm qisman to'lov qabul qilindi. ` +
          `Qolgan qarz: ${remainingDebt.toLocaleString()} so'm.`;

        if (chat?.chat_id) {
          const botConfig = await this.sequelize.model('TelegramBotModel').findOne({
            where: { center_id: centerId },
          }) as any;

          if (botConfig?.bot_token && botConfig?.is_active) {
            try {
              await axios.post(
                `https://api.telegram.org/bot${botConfig.bot_token}/sendMessage`,
                { chat_id: chat.chat_id, text: message, parse_mode: 'HTML' },
                { timeout: 10000 },
              );
            } catch (err: any) {
              this.logger.error(`Failed to send telegram message: ${err.message}`);
            }
          }
        }
      }

      // The family's Telegram group (parents' chat with the center's bot).
      if (message && this.family) {
        // The student's own chat got the receipt above; families and parents' private chats get it here.
        await this.family.toFamilies(Number(centerId), studentId, message.replace('👤 Student:', '👤 Farzandingiz:'), chat?.chat_id ?? null);
      }
      // The receipt as a PDF (student, parents, family groups).
      if (message && this.tgBot && payment.id) void this.tgBot.sendReceipt(Number(payment.id));

      // The class group gets a short notice (no amounts).
      if (message && this.tgBot) {
        if (payment.group_id) {
          await this.tgBot
            .classPayment(Number(payment.group_id), `${student.first_name || ''} ${student.last_name || ''}`.trim(), Number(payment.month), Number(payment.year), remainingDebt <= 0)
            .catch(() => undefined);
        }
      }

      // In-app notification yuborish
      if (this.notificationService && notifTitle) {
        try {
          await this.notificationService.send({
            student_id: studentId,
            title: notifTitle,
            description: notifDesc,
            link: '/payments',
            sender_type: 'system',
            center_id: centerId,
          } as any);
        } catch (e) {
          this.logger.error(`Failed to send in-app notification: ${(e as any).message}`);
        }
      }
    } catch (err: any) {
      this.logger.error(`Error in notifyTelegramOnPayment: ${err.message}`);
    }
  }
}
