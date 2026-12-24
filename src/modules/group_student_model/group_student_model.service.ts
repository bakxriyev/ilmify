import { Injectable, NotFoundException, ConflictException,BadRequestException } from '@nestjs/common';
import { InjectModel, InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { GroupStudentModel } from './model/group_student_model.entity';
import { GroupModel } from '../groups/model/group.entity';
import { StudentModel } from '../students/model/student.entity';
import { LevelModel } from '../level/model/level.entity';
import { ParentStudentModel } from '../parents/entities/parent-student.entity';
import { ParentModel } from '../parents/entities/parent.entity';
import { CreateGroupStudentDto } from './dto';
import { UpdateGroupStudentDto } from './dto';
import { QueryGroupStudentDto } from './dto';
import { Op } from 'sequelize';
import { ChatRoomModel, ChatRoomType } from '../chat/entities/chat-room.entity';
import { scopedBranchId, scopedCenterId } from '../../common/tenant-context';
import { ReferralService } from '../referrals/referral.service';
import { LeadFlowService } from '../leads/lead-flow.service';

/** Several rows may exist for one student in one group; the open one is what counts, then the newest. */
const OPEN_FIRST: any = [['left_date', 'DESC NULLS FIRST'], ['id', 'DESC']];

@Injectable()
export class GroupStudentService {
  private get studentModel(): typeof StudentModel {
    return this.sequelize.model('StudentModel') as typeof StudentModel;
  }

  private get groupModel(): typeof GroupModel {
    return this.sequelize.model('GroupModel') as typeof GroupModel;
  }

  private groupScope(extra: Record<string, any> = {}) {
    const centerId = scopedCenterId();
    const branchId = scopedBranchId();
    return {
      ...extra,
      ...(centerId ? { center_id: centerId } : {}),
      ...(branchId ? { branch_id: branchId } : {}),
    };
  }

  private studentScope(extra: Record<string, any> = {}) {
    const centerId = scopedCenterId();
    const branchId = scopedBranchId();
    return {
      ...extra,
      ...(centerId ? { center_id: centerId } : {}),
      ...(branchId ? { branch_id: branchId } : {}),
    };
  }

  private parentScope() {
    const centerId = scopedCenterId();
    return centerId ? { center_id: centerId } : {};
  }

  private async requireGroup(groupId: number): Promise<GroupModel> {
    const group = await this.groupModel.findByPk(groupId);
    if (!group) {
      throw new NotFoundException('Guruh topilmadi');
    }
    return group;
  }

  private async requireStudent(studentId: number): Promise<StudentModel> {
    const student = await this.studentModel.findByPk(studentId);
    if (!student) {
      throw new NotFoundException('Student topilmadi');
    }
    return student;
  }

  private async requireStudents(studentIds: number[]): Promise<number[]> {
    const uniqueIds = [...new Set(studentIds.map(Number))];
    if (uniqueIds.length === 0) return [];
    const students = await this.studentModel.findAll({
      where: { id: { [Op.in]: uniqueIds } },
    });
    if (students.length !== uniqueIds.length) {
      const found = new Set(students.map((s) => Number(s.id)));
      const missing = uniqueIds.filter((id) => !found.has(id));
      throw new NotFoundException(`Student topilmadi: ${missing.join(', ')}`);
    }
    return uniqueIds;
  }

  constructor(
    @InjectModel(GroupStudentModel)
    private readonly groupStudentModel: typeof GroupStudentModel,

    @InjectModel(ChatRoomModel)
    private readonly chatRoomModel: typeof ChatRoomModel,

    @InjectConnection() private readonly sequelize: Sequelize,
    private readonly referrals: ReferralService,
    private readonly flow: LeadFlowService,
  ) {}

  async create(createGroupStudentDto: CreateGroupStudentDto): Promise<GroupStudentModel> {
    const group = await this.requireGroup(createGroupStudentDto.group_id);
    await this.requireStudent(createGroupStudentDto.student_id);

    const existingRelation = await this.groupStudentModel.findOne({
      where: {
        group_id: createGroupStudentDto.group_id,
        student_id: createGroupStudentDto.student_id,
      },
      // The open row first: a student may have a refused trial here and a newer one.
      order: OPEN_FIRST,
    });

    if (existingRelation) {
      if (!existingRelation.left_date && !existingRelation.is_trial) {
        throw new ConflictException('Bu o‘quvchi shu guruhda o‘qiydi');
      }
      const joinedDate = createGroupStudentDto.joined_date
        ? new Date(createGroupStudentDto.joined_date)
        : new Date();
      // A trial (waiting or refused) becomes a place in the group, never a second row or an error.
      await this.sequelize.transaction(async (transaction) => {
        await this.flow.toMember(existingRelation.id, transaction);
        await existingRelation.update({ joined_date: joinedDate }, { transaction });
      });
      await this.flow.moved(group.center_id, [createGroupStudentDto.student_id], true);
      return this.findOne(existingRelation.id);
    }

    const joinedDate = createGroupStudentDto.joined_date
      ? new Date(createGroupStudentDto.joined_date)
      : new Date();

    const result = await this.groupStudentModel.create({
      ...createGroupStudentDto,
      joined_date: joinedDate,
    });

    for (const type of [ChatRoomType.STUDENT, ChatRoomType.PARENT]) {
      await this.chatRoomModel.findOrCreate({
        where: { group_id: createGroupStudentDto.group_id, type },
        defaults: { group_id: createGroupStudentDto.group_id, type },
      });
    }

    await this.flow.moved(group.center_id, [createGroupStudentDto.student_id], true);
    return result;
  }

  async findAll(queryDto: QueryGroupStudentDto) {
    const { page, limit, group_id, student_id, student_name, group_name } = queryDto;
    const offset = (page - 1) * limit;

    const whereClause: any = {};

    if (group_id) {
      await this.requireGroup(group_id);
      whereClause.group_id = group_id;
    }

    if (student_id) {
      await this.requireStudent(student_id);
      whereClause.student_id = student_id;
    }

    const include = [
      {
        model: GroupModel,
        as: 'group',
        required: true,
        where: this.groupScope(
          group_name ? { name: { [Op.iLike]: `%${group_name}%` } } : {},
        ),
      },
      {
        model: StudentModel,
        as: 'student',
        required: true,
        where: this.studentScope(
          student_name
            ? {
                [Op.or]: [
                  { first_name: { [Op.iLike]: `%${student_name}%` } },
                  { last_name: { [Op.iLike]: `%${student_name}%` } },
                ],
              }
            : {},
        ),
      },
    ];

    const { count, rows } = await this.groupStudentModel.findAndCountAll({
      where: whereClause,
      include,
      limit,
      offset,
      order: [
        [{ model: StudentModel, as: 'student' }, 'first_name', 'ASC'],
      ],
    });

    const active = rows.filter(r => !r.left_date);
    const removed = rows.filter(r => r.left_date).sort((a, b) => new Date(b.left_date).getTime() - new Date(a.left_date).getTime());

    return {
      data: [...active, ...removed],
      pagination: {
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit),
      },
    };
  }

  async findOne(id: number): Promise<GroupStudentModel> {
    const groupStudent = await this.groupStudentModel.findByPk(id, {
      include: [
        {
          model: GroupModel,
          as: 'group',
          required: true,
          where: this.groupScope(),
        },
        {
          model: StudentModel,
          as: 'student',
          required: true,
          where: this.studentScope(),
        },
      ],
    });

    if (!groupStudent) {
      throw new NotFoundException(`GroupStudent with ID ${id} not found`);
    }

    return groupStudent;
  }

  async findByGroupId(groupId: number): Promise<GroupStudentModel[]> {
    await this.requireGroup(groupId);
    const rows = await this.groupStudentModel.findAll({
      where: { group_id: groupId },
      include: [
        {
          model: StudentModel,
          as: 'student',
          required: true,
          where: this.studentScope(),
          include: [{
            model: ParentStudentModel,
            as: 'parent_links',
            required: false,
            include: [{
              model: ParentModel,
              as: 'parent',
              required: false,
              where: this.parentScope(),
              attributes: ['id', 'first_name', 'last_name', 'phone_number'],
            }],
          }],
        },
      ],
      order: [['joined_date', 'ASC']],
    });

    const active = rows.filter(r => !r.left_date);
    const removed = rows.filter(r => r.left_date).sort((a, b) => new Date(b.left_date).getTime() - new Date(a.left_date).getTime());

    return [...active, ...removed];
  }

  async findByStudentId(studentId: number): Promise<GroupStudentModel[]> {
    await this.requireStudent(studentId);
    return await this.groupStudentModel.findAll({
      where: { student_id: studentId },
      include: [
        {
          model: GroupModel,
          as: 'group',
          required: true,
          where: this.groupScope(),
        },
      ],
      order: [['joined_date', 'DESC']],
    });
  }

  async update(id: number, updateGroupStudentDto: UpdateGroupStudentDto): Promise<GroupStudentModel> {
    const groupStudent = await this.findOne(id);

    if (updateGroupStudentDto.group_id) {
      await this.requireGroup(updateGroupStudentDto.group_id);
    }
    if (updateGroupStudentDto.student_id) {
      await this.requireStudent(updateGroupStudentDto.student_id);
    }

    if (updateGroupStudentDto.group_id || updateGroupStudentDto.student_id) {
      const newGroupId = updateGroupStudentDto.group_id || groupStudent.group_id;
      const newStudentId = updateGroupStudentDto.student_id || groupStudent.student_id;

      const existingRelation = await this.groupStudentModel.findOne({
        where: {
          group_id: newGroupId,
          student_id: newStudentId,
          id: { [Op.ne]: id },
        },
      });

      if (existingRelation && !existingRelation.left_date) {
        throw new ConflictException('Student is already in this group');
      }
    }

    await groupStudent.update(updateGroupStudentDto);
    return await this.findOne(id);
  }

  async remove(id: number): Promise<void> {
    const groupStudent = await this.findOne(id);
    await groupStudent.update({ left_date: new Date() });
    await StudentModel.update({ group_id: null }, { where: { id: groupStudent.student_id } });
    await this.flow.moved(groupStudent.group.center_id, [groupStudent.student_id]);
  }

  async removeByGroupAndStudent(groupId: number, studentId: number): Promise<void> {
    const group = await this.requireGroup(groupId);
    await this.requireStudent(studentId);
    const groupStudent = await this.groupStudentModel.findOne({
      where: {
        group_id: groupId,
        student_id: studentId,
      },
      order: OPEN_FIRST,
    });

    if (!groupStudent) {
      throw new NotFoundException('GroupStudent relation not found');
    }

    await groupStudent.update({ left_date: new Date() });
    await StudentModel.update({ group_id: null }, { where: { id: studentId } });
    await this.flow.moved(group.center_id, [studentId]);
  }

  async bulkAddStudentsToGroup(
    groupId: number,
    studentIds: number[],
    joined_date?: string,
  ) {
    if (!studentIds || studentIds.length === 0) {
      throw new BadRequestException('studentIds array is required');
    }
    const group = await this.requireGroup(groupId);
    const uniqueIds = await this.requireStudents(studentIds);
    const joinDate = joined_date ? new Date(joined_date) : new Date();

    const added = await this.sequelize.transaction(async (transaction) => {
      const results = [];
      for (const studentId of uniqueIds) {
        const existing = await this.groupStudentModel.findOne({
          where: {
            group_id: groupId,
            student_id: studentId,
          },
          order: OPEN_FIRST,
          transaction,
        });

        if (!existing) {
          const created = await this.groupStudentModel.create({
            group_id: groupId,
            student_id: studentId,
            joined_date: joinDate,
          }, { transaction });
          results.push(created);
        } else if (existing.left_date || existing.is_trial) {
          await this.flow.toMember(existing.id, transaction);
          await existing.update({ joined_date: joinDate }, { transaction });
          results.push(await existing.reload({ transaction }));
        }
      }
      return results;
    });
    await this.flow.moved(group.center_id, added.map((r) => r.student_id), true);
    return added;
  }

  async bulkRemoveStudentsFromGroup(groupId: number, studentIds: number[]): Promise<void> {
    if (!studentIds || studentIds.length === 0) return;
    const group = await this.requireGroup(groupId);
    const uniqueIds = await this.requireStudents(studentIds);

    await this.sequelize.transaction(async (transaction) => {
      await this.groupStudentModel.update(
        { left_date: new Date() },
        {
          where: {
            group_id: groupId,
            student_id: { [Op.in]: uniqueIds },
            left_date: null,
          },
          transaction,
        },
      );

      await StudentModel.update(
        { group_id: null },
        { where: { id: { [Op.in]: uniqueIds }, group_id: groupId }, transaction },
      );
    });
    await this.flow.moved(group.center_id, uniqueIds);
  }

  async findAllTrial() {
    const rows = await this.groupStudentModel.findAll({
      where: { is_trial: true, left_date: null },
      include: [
        {
          model: GroupModel,
          as: 'group',
          required: true,
          where: this.groupScope(),
          include: [{ model: LevelModel, as: 'level' }],
        },
        {
          model: StudentModel,
          as: 'student',
          required: true,
          where: this.studentScope(),
        },
      ],
      order: [['joined_date', 'DESC']],
    });
    const by = await this.referrals.referrers(scopedCenterId() || 0, 'student_id', rows.map((r) => Number(r.student_id)));
    return rows.map((r) => ({ ...(r.toJSON() as any), referrer: by.get(Number(r.student_id)) || null }));
  }

  async confirmTrial(id: number) {
    const relation = await this.findOne(id);
    if (relation.is_trial) {
      await this.sequelize.transaction(async (transaction) => {
        await this.flow.toMember(id, transaction);
        await StudentModel.update({ group_id: relation.group_id, isActive: true } as any, { where: { id: relation.student_id }, transaction });
      });
      await this.flow.moved(relation.group.center_id, [relation.student_id], true);
    }
    return { message: 'Student to\'liq a\'zoga aylandi', data: await this.findOne(id) };
  }

  async getGroupStats(groupId: number) {
    await this.requireGroup(groupId);
    const totalStudents = await this.groupStudentModel.count({
      where: { group_id: groupId, left_date: null },
    });

    const recentJoins = await this.groupStudentModel.count({
      where: {
        group_id: groupId,
        left_date: null,
        joined_date: {
          [Op.gte]: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
        },
      },
    });

    return {
      totalStudents,
      recentJoins,
    };
  }

  async bulkUpdateJoinDate(groupId: number, joined_date: string): Promise<{ updated: number }> {
    await this.requireGroup(groupId);
    const [updated] = await this.groupStudentModel.update(
      { joined_date },
      { where: { group_id: groupId, left_date: null } },
    );
    return { updated };
  }

  /**
   * Guruhdagi barcha faol studentlarni boshqa guruhga ko'chirish.
   * - Eski guruhdan chiqariladi (left_date = qo'shilish sanasi)
   * - Yangi guruhga kiritilgan sana bilan qo'shiladi
   * - Ko'chirilgan oydan boshlab to'lovlar ham yangi guruhga ko'chiriladi
   *   (shuning uchun iyulda to'lagan student iyulda ko'chirilsa ham to'langan bo'lib qoladi)
   */
  async transferGroupStudents(
    fromGroupId: number,
    toGroupId: number,
    joinedDate: string,
    user?: any,
  ) {
    if (!joinedDate) {
      throw new BadRequestException("Qo'shilish sanasi kiritilishi shart");
    }
    const joinDate = new Date(joinedDate);
    if (isNaN(joinDate.getTime())) {
      throw new BadRequestException("Qo'shilish sanasi noto'g'ri");
    }
    if (joinDate.getTime() > Date.now()) {
      throw new BadRequestException("Qo'shilish sanasi kelajak bo'lishi mumkin emas");
    }
    if (fromGroupId === toGroupId) {
      throw new BadRequestException('Studentlar allaqachon shu guruhda');
    }

    const StudentModelCtor = this.sequelize.model('StudentModel') as any;
    const PaymentModelCtor = this.sequelize.model('PaymentModel') as any;
    const TransferHistoryModelCtor = this.sequelize.model('TransferHistoryModel') as any;

    const fromGroup = await this.requireGroup(fromGroupId);
    const toGroup = await this.requireGroup(toGroupId);

    const activeRelations = await this.groupStudentModel.findAll({
      where: { group_id: fromGroupId, left_date: null },
    });
    if (activeRelations.length === 0) {
      return {
        message: "Ko'chiriladigan faol studentlar topilmadi",
        transferred: 0,
        skipped: 0,
        conflicts: [],
        from_group: fromGroup.name,
        to_group: toGroup.name,
      };
    }

    const transferMonth = joinDate.getMonth() + 1;
    const transferYear = joinDate.getFullYear();
    const conflicts: { student_id: number; student_name: string; reason: string }[] = [];
    let transferred = 0;

    await this.sequelize.transaction(async (transaction) => {
      for (const relation of activeRelations) {
        const studentId = Number(relation.student_id);
        const student = await StudentModelCtor.findByPk(studentId, {
          attributes: ['id', 'first_name', 'last_name'],
          transaction,
        });
        const studentName = student
          ? `${student.first_name} ${student.last_name}`.trim()
          : `ID:${studentId}`;

        const targetRelation = await this.groupStudentModel.findOne({
          where: { group_id: toGroupId, student_id: studentId },
          order: OPEN_FIRST,
          transaction,
        });
        if (targetRelation && !targetRelation.left_date) {
          conflicts.push({
            student_id: studentId,
            student_name: studentName,
            reason: 'Student allaqachon bu guruhda',
          });
          continue;
        }

        // 1. Eski guruhdan chiqarish.
        // left_date ko'chirish oyidan oldingi oyning oxirgi kuniga qo'yiladi:
        // shunda eski guruhning ko'chirilgan oy ko'rinishida student umuman ko'rinmaydi
        // (left_date >= oy boshi sharti bajarilmaydi) va soxta qarzdorlik paydo bo'lmaydi.
        // To'lovlar esa transfer oyidan boshlab yangi guruhga ko'chiriladi.
        const exitDate = new Date(joinDate.getFullYear(), joinDate.getMonth(), 0);
        await relation.update({ left_date: exitDate }, { transaction });

        // 2. Yangi guruhga qo'shilgan sana bilan qo'shish
        if (targetRelation) {
          if (relation.is_trial) await this.flow.toTrial(targetRelation.id, transaction);
          else await this.flow.toMember(targetRelation.id, transaction);
          await targetRelation.update({ joined_date: joinDate }, { transaction });
        } else {
          await this.groupStudentModel.create({
            group_id: toGroupId,
            student_id: studentId,
            joined_date: joinDate,
            is_trial: relation.is_trial || false,
          }, { transaction });
        }

        // 3. Studentning asosiy guruhini yangilash
        await StudentModelCtor.update(
          { group_id: toGroupId },
          { where: { id: studentId }, transaction },
        );

        // 4. To'lovlarni yangi guruhga ko'chirish (ko'chirilgan oydan boshlab).
        // To'lagan student yangi guruhda ham to'langan, to'lamagan esa to'lanmagan bo'lib qoladi.
        const paymentsToMove = await PaymentModelCtor.findAll({
          where: {
            student_id: studentId,
            group_id: fromGroupId,
            cancelled_at: null,
            [Op.or]: [
              { year: { [Op.gt]: transferYear } },
              { year: transferYear, month: { [Op.gte]: transferMonth } },
            ],
          },
          transaction,
        });
        for (const payment of paymentsToMove) {
          const existing = await PaymentModelCtor.findOne({
            where: {
              student_id: studentId,
              group_id: toGroupId,
              month: payment.month,
              year: payment.year,
              cancelled_at: null,
            },
            transaction,
          });
          if (!existing) {
            // To'lov boshqa guruhda yo'q — shunchaki ko'chiramiz (bitta yozuv saqlanadi, ikki marta hisoblanmaydi)
            await payment.update({ group_id: toGroupId }, { transaction });
          } else if (existing.status === 'unpaid') {
            // Yangi guruhda avtomatik yaratilgan UNPAID yozuv bor (cron yoki boshqa yo'l bilan).
            // To'lagan student qarzdor bo'lib qolmasligi uchun UNPAID yozuv o'chirilib,
            // haqiqiy to'lov yangi guruhga ko'chiriladi.
            await existing.destroy({ transaction });
            await payment.update({ group_id: toGroupId }, { transaction });
          }
          // Agar yangi guruhda allaqachon to'langan yozuv bo'lsa — ikkala yozuv ham qoldiriladi (data saqlanadi)
        }

        // 5. Ko'chirish tarixiga yozish
        await TransferHistoryModelCtor.create({
          student_id: studentId,
          from_group_id: fromGroupId,
          to_group_id: toGroupId,
          from_group_name: fromGroup.name,
          to_group_name: toGroup.name,
          transferred_by: user?.id || user?.sub || null,
          transferred_by_name: user?.full_name || user?.name || null,
          center_id: fromGroup.center_id || null,
          transferred_at: new Date(),
        }, { transaction });

        transferred++;
      }
    });
    await this.flow.moved(fromGroup.center_id, activeRelations.map((r) => r.student_id));

    return {
      message: `${transferred} ta student "${fromGroup.name}" guruhidan "${toGroup.name}" guruhiga muvaffaqiyatli ko'chirildi`,
      transferred,
      skipped: conflicts.length,
      conflicts,
      from_group: fromGroup.name,
      to_group: toGroup.name,
    };
  }
}
