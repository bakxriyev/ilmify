import { jwtSecret } from '../../config/secrets';
import { Injectable, NotFoundException, ConflictException, UnauthorizedException, BadRequestException, OnModuleInit, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/sequelize';
import { Op, literal } from 'sequelize';
import { normalizePhone, parentPhoneSql } from '../../common/parent-phone';
import { ParentModel } from './entities/parent.entity';
import { ParentStudentModel } from './entities/parent-student.entity';
import { StudentModel } from '../students/model/student.entity';
import { GroupModel } from '../groups/model/group.entity';
import { TeacherModel } from '../teachers/model/teacher.model';
import { LevelModel } from '../level/model/level.entity';
import { GroupStudentModel } from '../group_student_model';
import { ChatRoomModel, ChatRoomType } from '../chat/entities/chat-room.entity';
import * as jwt from 'jsonwebtoken';
import { ParentLoginDto, CreateParentDto, UpdateParentDto, UpdateParentPasswordDto, LinkStudentDto } from './dto/parent.dto';

@Injectable()
export class ParentService implements OnModuleInit {
  async onModuleInit() {
    try {
      await this.parentModel.sequelize!.query(`ALTER TABLE parents ADD COLUMN IF NOT EXISTS phone_number2 VARCHAR(32)`);
    } catch (e: any) {
      new Logger('Parents').error(`schema: ${e?.message || e}`);
    }
  }

  /** Either number, however it was typed (with or without +998, spaces). */
  private byPhone(phone: string, exceptId?: number) {
    const key = String(phone || '').replace(/\D/g, '').slice(-9);
    if (key.length !== 9) return Promise.resolve(null);
    return this.parentModel.findOne({
      where: {
        [Op.and]: [
          literal(parentPhoneSql('"ParentModel"').replace(':k', `'${key}'`)),
          ...(exceptId ? [{ id: { [Op.ne]: exceptId } }] : []),
        ],
      },
      order: [['id', 'ASC']],
    });
  }

  /** The two numbers, normalised, different from each other and not used by another parent. */
  private async checkPhones(first: string, second: string | null, exceptId?: number) {
    for (const [value, label] of [[first, 'Telefon raqam'], [second, 'Ikkinchi raqam']] as const) {
      if (!value) continue;
      if (value.replace(/\D/g, '').length < 9) throw new BadRequestException(`${label}ni toʻliq yozing: +998 90 123 45 67`);
      if (await this.byPhone(value, exceptId)) throw new ConflictException(`${value} raqami boshqa ota-onada bor`);
    }
    if (second && second.replace(/\D/g, '').slice(-9) === first.replace(/\D/g, '').slice(-9)) {
      throw new BadRequestException('Ikkala raqam bir xil. Ikkinchisiga boshqa raqam yozing');
    }
  }

  private publicView(p: ParentModel) {
    return { id: p.id, first_name: p.first_name, last_name: p.last_name, phone_number: p.phone_number, phone_number2: p.phone_number2, photo: p.photo };
  }

  constructor(
    @InjectModel(ParentModel)
    private parentModel: typeof ParentModel,

    @InjectModel(ParentStudentModel)
    private parentStudentModel: typeof ParentStudentModel,

    @InjectModel(StudentModel)
    private studentModel: typeof StudentModel,

    @InjectModel(ChatRoomModel)
    private chatRoomModel: typeof ChatRoomModel,

    @InjectModel(GroupStudentModel)
    private groupStudentModel: typeof GroupStudentModel,
  ) {}

  async login(dto: ParentLoginDto) {
    const parent = await this.byPhone(dto.phone_number);

    if (!parent) {
      throw new UnauthorizedException('Telefon raqam yoki parol notogri');
    }

    if (parent.password !== dto.password) {
      throw new UnauthorizedException('Telefon raqam yoki parol notogri');
    }

    const access_token = jwt.sign(
      { sub: parent.id, id: parent.id, type: 'parent', phone_number: parent.phone_number },
      jwtSecret(),
      { expiresIn: '7d' },
    );

    return { access_token, parent: this.publicView(parent) };
  }

  async findAll(search?: string, center_id?: number, page: number = 1, limit: number = 20) {
    const where: any = {};
    if (center_id) where.center_id = center_id;
    if (search) {
      where[Op.or] = [
        { first_name: { [Op.iLike]: `%${search}%` } },
        { last_name: { [Op.iLike]: `%${search}%` } },
        { phone_number: { [Op.iLike]: `%${search}%` } },
        { phone_number2: { [Op.iLike]: `%${search}%` } },
      ];
    }
    const offset = (page - 1) * limit;
    const { count, rows } = await this.parentModel.findAndCountAll({
      where,
      order: [['created_at', 'DESC']],
      limit,
      offset,
    });

    const parentIds = rows.map(p => p.id);
    const childrenCounts = await this.parentStudentModel.findAll({
      where: { parent_id: parentIds },
      attributes: ['parent_id'],
      group: ['parent_id'],
      raw: true,
    }) as any[];

    const countMap: Record<number, number> = {};
    for (const row of childrenCounts) {
      countMap[row.parent_id] = (countMap[row.parent_id] || 0) + 1;
    }

    const data = rows.map(p => ({
      ...p.toJSON(),
      children_count: countMap[p.id] || 0,
    }));

    return { data, total: count, page, limit, total_pages: Math.ceil(count / limit) };
  }

  async findOne(id: number) {
    const parent = await this.parentModel.findByPk(id);
    if (!parent) throw new NotFoundException('Ota-ona topilmadi');
    const childrenCount = await this.parentStudentModel.count({ where: { parent_id: id } });
    return { ...parent.toJSON(), children_count: childrenCount };
  }

  async create(dto: CreateParentDto) {
    const phone_number = normalizePhone(dto.phone_number);
    const phone_number2 = normalizePhone(dto.phone_number2) || null;
    await this.checkPhones(phone_number, phone_number2);

    return this.parentModel.create({ ...dto, phone_number, phone_number2 });
  }

  async getChildren(parentId: number) {
    const parent = await this.parentModel.findByPk(parentId);
    if (!parent) throw new NotFoundException('Ota-ona topilmadi');

    const relations = await this.parentStudentModel.findAll({
      where: { parent_id: parentId },
      include: [
        {
          model: StudentModel,
          as: 'student',
          include: [
            {
              model: GroupModel,
              include: [
                { model: TeacherModel, as: 'mainTeacher' },
                { model: TeacherModel, as: 'supportTeacher' },
                { model: LevelModel, as: 'level' },
              ],
            },
            {
              model: GroupStudentModel,
              as: 'group_students',
              include: [{
                model: GroupModel,
                include: [
                  { model: TeacherModel, as: 'mainTeacher' },
                  { model: TeacherModel, as: 'supportTeacher' },
                  { model: LevelModel, as: 'level' },
                ],
              }],
            },
          ],
        },
      ],
    });

    return relations.map((r) => r.student).filter(Boolean);
  }

  async update(id: number, dto: UpdateParentDto) {
    const parent = await this.parentModel.findByPk(id);
    if (!parent) throw new NotFoundException('Ota-ona topilmadi');
    const changes: Record<string, any> = {};
    for (const key of ['first_name', 'last_name'] as const) {
      if (dto[key] === undefined) continue;
      const value = String(dto[key]).trim();
      if (!value && key === 'first_name') throw new BadRequestException('Ismni yozing');
      changes[key] = value;
    }
    if (dto.photo) changes.photo = dto.photo;
    if (dto.phone_number !== undefined || dto.phone_number2 !== undefined) {
      const first = dto.phone_number !== undefined ? normalizePhone(dto.phone_number) : parent.phone_number;
      const second = dto.phone_number2 !== undefined ? normalizePhone(dto.phone_number2) || null : parent.phone_number2;
      if (!first) throw new BadRequestException('Telefon raqamni yozing');
      await this.checkPhones(first, second, id);
      changes.phone_number = first;
      changes.phone_number2 = second;
    }
    await parent.update(changes);
    return this.publicView(parent);
  }

  async updatePassword(id: number, dto: UpdateParentPasswordDto) {
    const parent = await this.parentModel.findByPk(id);
    if (!parent) throw new NotFoundException('Ota-ona topilmadi');
    parent.password = dto.password;
    await parent.save();
    return { message: 'Parol muvaffaqiyatli yangilandi' };
  }

  async linkStudent(parentId: number, dto: LinkStudentDto) {
    const student = await this.studentModel.findByPk(dto.student_id);
    if (!student) throw new NotFoundException('Student topilmadi');

    const existing = await this.parentStudentModel.findOne({
      where: { parent_id: parentId, student_id: dto.student_id },
    });
    if (existing) throw new ConflictException('Bu student allaqachon biriktirilgan');

    const result = await this.parentStudentModel.create({ parent_id: parentId, student_id: dto.student_id });

    // Parent chat xonalarini yaratish
    const groupStudents = await this.groupStudentModel.findAll({
      where: { student_id: dto.student_id },
    });
    for (const gs of groupStudents) {
      await this.chatRoomModel.findOrCreate({
        where: { group_id: gs.group_id, type: ChatRoomType.PARENT },
        defaults: { group_id: gs.group_id, type: ChatRoomType.PARENT },
      });
    }

    return result;
  }

  async unlinkStudent(parentId: number, studentId: number) {
    const rel = await this.parentStudentModel.findOne({
      where: { parent_id: parentId, student_id: studentId },
    });
    if (!rel) throw new NotFoundException('Bog\'lanish topilmadi');
    await rel.destroy();
    return { message: 'Student bilan bog\'lanish olib tashlandi' };
  }
}
