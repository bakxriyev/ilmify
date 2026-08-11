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

@Injectable()
export class GroupStudentService {
  private get studentModel(): typeof StudentModel {
    return this.sequelize.model('StudentModel') as typeof StudentModel;
  }

  constructor(
    @InjectModel(GroupStudentModel)
    private readonly groupStudentModel: typeof GroupStudentModel,

    @InjectModel(ChatRoomModel)
    private readonly chatRoomModel: typeof ChatRoomModel,

    @InjectConnection() private readonly sequelize: Sequelize,
  ) {}

  async create(createGroupStudentDto: CreateGroupStudentDto): Promise<GroupStudentModel> {
    const existingRelation = await this.groupStudentModel.findOne({
      where: {
        group_id: createGroupStudentDto.group_id,
        student_id: createGroupStudentDto.student_id,
      },
    });

    if (existingRelation) {
      if (!existingRelation.left_date) {
        throw new ConflictException('Student is already in this group');
      }
      const joinedDate = createGroupStudentDto.joined_date
        ? new Date(createGroupStudentDto.joined_date)
        : new Date();
      await existingRelation.update({ joined_date: joinedDate, left_date: null });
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

    return result;
  }

  async findAll(queryDto: QueryGroupStudentDto) {
    const { page, limit, group_id, student_id, student_name, group_name } = queryDto;
    const offset = (page - 1) * limit;

    const whereClause: any = {};
    const includeWhere: any = {};

    if (group_id) {
      whereClause.group_id = group_id;
    }

    if (student_id) {
      whereClause.student_id = student_id;
    }

    const include = [
      {
        model: GroupModel,
        as: 'group',
        where: group_name ? { name: { [Op.iLike]: `%${group_name}%` } } : undefined,
      },
      {
        model: StudentModel,
        as: 'student',
        where: student_name ? { 
          [Op.or]: [
            { first_name: { [Op.iLike]: `%${student_name}%` } },
            { last_name: { [Op.iLike]: `%${student_name}%` } },
          ]
        } : undefined,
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
        { model: GroupModel, as: 'group' },
        { model: StudentModel, as: 'student' },
      ],
    });

    if (!groupStudent) {
      throw new NotFoundException(`GroupStudent with ID ${id} not found`);
    }

    return groupStudent;
  }

  async findByGroupId(groupId: number): Promise<GroupStudentModel[]> {
    const rows = await this.groupStudentModel.findAll({
      where: { group_id: groupId },
      include: [
        {
          model: StudentModel,
          as: 'student',
          include: [{
            model: ParentStudentModel,
            as: 'parent_links',
            required: false,
            include: [{
              model: ParentModel,
              as: 'parent',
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
    return await this.groupStudentModel.findAll({
      where: { student_id: studentId },
      include: [
        { model: GroupModel, as: 'group' },
      ],
      order: [['joined_date', 'DESC']],
    });
  }

  async update(id: number, updateGroupStudentDto: UpdateGroupStudentDto): Promise<GroupStudentModel> {
    const groupStudent = await this.findOne(id);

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
  }

  async removeByGroupAndStudent(groupId: number, studentId: number): Promise<void> {
    const groupStudent = await this.groupStudentModel.findOne({
      where: {
        group_id: groupId,
        student_id: studentId,
      },
    });

    if (!groupStudent) {
      throw new NotFoundException('GroupStudent relation not found');
    }

    await groupStudent.update({ left_date: new Date() });
    await StudentModel.update({ group_id: null }, { where: { id: studentId } });
  }

  async bulkAddStudentsToGroup(
    groupId: number,
    studentIds: number[],
    joined_date?: string,
  ) {
    if (!studentIds || studentIds.length === 0) {
      throw new BadRequestException('studentIds array is required');
    }
    const joinDate = joined_date ? new Date(joined_date) : new Date();
    const results = [];

    for (const studentId of studentIds) {
      const existing = await this.groupStudentModel.findOne({
        where: {
          group_id: groupId,
          student_id: studentId,
        },
      });

      if (!existing) {
        const created = await this.groupStudentModel.create({
          group_id: groupId,
          student_id: studentId,
          joined_date: joinDate,
        });
        results.push(created);
      } else if (existing.left_date) {
        await existing.update({ joined_date: joinDate, left_date: null });
        results.push(existing);
      }

    }

    return results;
  }

  async bulkRemoveStudentsFromGroup(groupId: number, studentIds: number[]): Promise<void> {
    await this.groupStudentModel.update(
      { left_date: new Date() },
      {
        where: {
          group_id: groupId,
          student_id: { [Op.in]: studentIds },
          left_date: null,
        },
      },
    );

    await StudentModel.update(
      { group_id: null },
      { where: { id: { [Op.in]: studentIds }, group_id: groupId } },
    );
  }

  async findAllTrial() {
    return this.groupStudentModel.findAll({
      where: { is_trial: true, left_date: null },
      include: [
        { model: GroupModel, as: 'group', include: [{ model: LevelModel, as: 'level' }] },
        { model: StudentModel, as: 'student' },
      ],
      order: [['joined_date', 'DESC']],
    });
  }

  async confirmTrial(id: number) {
    const relation = await this.findOne(id);
    await relation.update({ is_trial: false, left_date: null });
    return { message: 'Student to\'liq a\'zoga aylandi', data: await this.findOne(id) };
  }

  async getGroupStats(groupId: number) {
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

    const GroupModelCtor = this.sequelize.model('GroupModel') as any;
    const StudentModelCtor = this.sequelize.model('StudentModel') as any;
    const PaymentModelCtor = this.sequelize.model('PaymentModel') as any;
    const TransferHistoryModelCtor = this.sequelize.model('TransferHistoryModel') as any;

    const fromGroup = await GroupModelCtor.findByPk(fromGroupId);
    if (!fromGroup) throw new NotFoundException('Hozirgi guruh topilmadi');
    const toGroup = await GroupModelCtor.findByPk(toGroupId);
    if (!toGroup) throw new NotFoundException('Yangi guruh topilmadi');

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
          await targetRelation.update({ joined_date: joinDate, left_date: null }, { transaction });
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
