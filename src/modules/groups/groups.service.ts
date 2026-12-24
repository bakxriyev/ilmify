import { Injectable, NotFoundException, ConflictException, BadRequestException, OnModuleInit, Logger } from '@nestjs/common';
import { InjectModel, InjectConnection } from '@nestjs/sequelize';
import { GroupModel } from './model/group.entity';
import { TeacherModel } from '../teachers/model/teacher.model';
import { LevelModel } from '../level/model/level.entity';
import { GroupStudentModel } from 'src/modules/group_student_model';
import { LeadFlowService } from '../leads/lead-flow.service';
import { StudentModel } from '../students/model/student.entity';
import { CreateGroupDto, UpdateGroupDto } from './dto';
import { QueryGroupDto } from './dto/query-group.dto';
import { Op } from 'sequelize';
import dayjs from 'dayjs';
import { Sequelize } from 'sequelize-typescript';
import { GroupLessonModel } from '../group-lesson/entities/group-lesson.entity'
import { ChatRoomModel, ChatRoomType } from '../chat/entities/chat-room.entity';
import { RoomModel } from '../rooms/entities/room.entity';
import { AttendanceModel } from '../attendence/model/attendence.entity';

/** Seats of each small-group type; an ordinary 'group' has no limit. */
export const GROUP_SEATS: Record<string, number> = { single: 1, double: 2, triple: 3 };

/**
 * The seat limit lives in the database, so every way of enrolling (panel, bulk add, transfer,
 * trial lesson, lead, intake) obeys it, including two admins adding at the same moment.
 */
const SEAT_LIMIT_SQL = [
  `ALTER TABLE groups ADD COLUMN IF NOT EXISTS group_type VARCHAR(10) NOT NULL DEFAULT 'group'`,
  `CREATE OR REPLACE FUNCTION ilmify_check_seats() RETURNS trigger AS $fn$
   DECLARE kind VARCHAR(10); seats INT; taken INT;
   BEGIN
     IF NEW.left_date IS NOT NULL OR current_setting('ilmify.skip_seats', true) = 'on' THEN RETURN NEW; END IF;
     IF TG_OP = 'UPDATE' AND OLD.left_date IS NULL AND OLD.group_id = NEW.group_id THEN RETURN NEW; END IF;
     SELECT group_type INTO kind FROM groups WHERE id = NEW.group_id FOR NO KEY UPDATE;
     seats := CASE kind WHEN 'single' THEN 1 WHEN 'double' THEN 2 WHEN 'triple' THEN 3 END;
     IF seats IS NULL THEN RETURN NEW; END IF;
     SELECT COUNT(*) INTO taken FROM group_students
      WHERE group_id = NEW.group_id AND left_date IS NULL AND student_id <> NEW.student_id;
     IF taken >= seats THEN
       RAISE EXCEPTION 'Bu % guruhda % ta oʻrin bor, hammasi band', initcap(kind), seats USING ERRCODE = 'P0001';
     END IF;
     RETURN NEW;
   END $fn$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS ilmify_seats ON group_students`,
  `CREATE TRIGGER ilmify_seats BEFORE INSERT OR UPDATE ON group_students FOR EACH ROW EXECUTE FUNCTION ilmify_check_seats()`,
];

/** CEFR levels an English group can have; seeded once into the shared levels table. */
export const ENGLISH_LEVELS: { name: string; title: string; description: string }[] = [
  { name: 'Beginner', title: 'A0', description: 'Noldan boshlovchilar' },
  { name: 'Elementary', title: 'A1', description: 'Boshlang‘ich' },
  { name: 'Pre-Intermediate', title: 'A2', description: 'O‘rta darajadan past' },
  { name: 'Intermediate', title: 'B1', description: 'O‘rta' },
  { name: 'Upper-Intermediate', title: 'B2', description: 'O‘rtadan yuqori' },
  { name: 'Advanced', title: 'C1', description: 'Yuqori' },
  { name: 'IELTS', title: 'IELTS', description: 'IELTS tayyorlov' },
  { name: 'Kids', title: 'Kids', description: 'Bolalar uchun' },
];

@Injectable()
export class GroupService implements OnModuleInit {
  private readonly log = new Logger('Groups');

  async onModuleInit() {
    const db = this.groupModel.sequelize!;
    try {
      await db.query(`ALTER TABLE groups ADD COLUMN IF NOT EXISTS subject VARCHAR(20)`);
      await db.query(`UPDATE groups SET subject = 'english' WHERE subject IS NULL AND level_id IS NOT NULL`);
      for (const [i, l] of ENGLISH_LEVELS.entries()) {
        await db.query(
          `INSERT INTO levels (name, title, description) SELECT :name, :title, :description WHERE NOT EXISTS (SELECT 1 FROM levels WHERE name = :name)`,
          { replacements: { ...l, i } },
        );
      }
    } catch (e: any) {
      this.log.error(`schema: ${e?.message || e}`);
    }
    try {
      // Sent as-is (no replacements), so the $fn$ quoting of the function body survives.
      for (const sql of SEAT_LIMIT_SQL) await db.query(sql);
    } catch (e: any) {
      this.log.error(`schema (seats): ${e?.message || e}`);
    }
  }

  constructor(
    @InjectModel(GroupModel)
    private readonly groupModel: typeof GroupModel,

    @InjectModel(GroupStudentModel)
    private readonly groupStudentModel: typeof GroupStudentModel,

    @InjectModel(TeacherModel)
    private readonly teacherModel: typeof TeacherModel,

    @InjectModel(LevelModel)
    private readonly levelModel: typeof LevelModel,
    
    @InjectModel(GroupLessonModel)
    private readonly groupLessonModel: typeof GroupLessonModel,
    
    @InjectModel(ChatRoomModel)
    private readonly chatRoomModel: typeof ChatRoomModel,

    @InjectModel(AttendanceModel)
    private readonly attendanceModel: typeof AttendanceModel,

    @InjectModel(RoomModel)
    private readonly roomModel: typeof RoomModel,

    @InjectConnection()
    private readonly sequelize: Sequelize,

    private readonly flow: LeadFlowService,
  ) {}

async create(createGroupDto: CreateGroupDto, center_id?: number): Promise<GroupModel> {
  // Group names may repeat (another teacher, another branch, a new term): groups are told apart by id.
  // Teacher tekshirish
  if (createGroupDto.teacher_id) {
    const teacher = await this.teacherModel.findByPk(createGroupDto.teacher_id);
    if (!teacher) throw new NotFoundException('Teacher topilmadi');
  }

  // Support teacher tekshirish
  if (createGroupDto.support_teacher_id) {
    const supportTeacher = await this.teacherModel.findByPk(createGroupDto.support_teacher_id);
    if (!supportTeacher) throw new NotFoundException('Support teacher topilmadi');
  }

  // Single/double/triple are sold by price, so a level is optional for them.
  const smallGroup = !!GROUP_SEATS[createGroupDto.group_type || ''];
  if (createGroupDto.subject === 'english' && !createGroupDto.level_id && !smallGroup) {
    throw new BadRequestException('Ingliz tili guruhi uchun levelni tanlang');
  }
  if (createGroupDto.subject === 'other') createGroupDto.level_id = undefined;

  // Level tekshirish
  if (createGroupDto.level_id) {
    const level = await this.levelModel.findByPk(createGroupDto.level_id);
    if (!level) throw new NotFoundException('Level topilmadi');
  }

  // Guruhni yaratish (room_id bilan birga)
  const group = await this.groupModel.create({
    ...createGroupDto,
    center_id: center_id || null,
  } as any);

  // Chat xonalarini avtomatik yaratish (student va parent)
  for (const type of [ChatRoomType.STUDENT, ChatRoomType.PARENT]) {
    await this.chatRoomModel.findOrCreate({
      where: { group_id: group.id, type },
      defaults: { group_id: group.id, type },
    });
  }

  // Agar darslar uchun ma'lumotlar berilgan bo'lsa, darslarni yaratish
  if (createGroupDto.start_date && createGroupDto.duration_months && createGroupDto.time && createGroupDto.parity) {
    await this.createLessons(
      group.id,
      createGroupDto.start_date,
      createGroupDto.duration_months,
      createGroupDto.time,
      createGroupDto.parity,
      createGroupDto.room_id,
      createGroupDto.start_time,
      createGroupDto.end_time,
      createGroupDto.weekdays,
    );

    // Guruhga parity va weekdays ni saqlaymiz
    await group.update({
      parity: createGroupDto.parity,
      weekdays: createGroupDto.weekdays || null,
    } as any);
  }

  // Yaratilgan guruhni to'liq ma'lumotlar bilan qaytarish (lessons bilan)
  return this.findOne(group.id);
}



  async findAll(queryDto: QueryGroupDto, center_id?: number) {
    const { page = 1, limit = 10, teacher_id, support_teacher_id, name, day, parity, start_time_from, start_time_to, include } = queryDto;
    const offset = (page - 1) * limit;

    const whereClause: any = {};
    if (center_id) whereClause.center_id = center_id;
    if (teacher_id) whereClause.teacher_id = teacher_id;
    if (support_teacher_id) whereClause.support_teacher_id = support_teacher_id;
    if (name) whereClause.name = { [Op.iLike]: `%${name}%` };

    const includeArray = this.buildInclude(include);

    // Agar day, parity yoki time bo'yicha filter kelsa, lessons LEFT JOIN orqali filter qilamiz
    const lessonWhere: any = {};
    let hasLessonFilter = false;

    if (day !== undefined && day !== null && day !== '') {
      const dayNum = parseInt(day, 10);
      if (!isNaN(dayNum) && dayNum >= 0 && dayNum <= 6) {
        lessonWhere[Op.and as any] = lessonWhere[Op.and as any] || [];
        lessonWhere[Op.and as any].push(
          Sequelize.where(
            Sequelize.fn('EXTRACT', Sequelize.literal('DOW FROM "lessons"."date"')),
            Op.eq,
            dayNum
          )
        );
        hasLessonFilter = true;
      }
    }

    if (parity) {
      lessonWhere.parity = parity;
      hasLessonFilter = true;
    }

    if (start_time_from || start_time_to) {
      const timeWhere: any = {};
      if (start_time_from) timeWhere[Op.gte] = start_time_from;
      if (start_time_to) timeWhere[Op.lte] = start_time_to;
      lessonWhere.start_time = timeWhere;
      hasLessonFilter = true;
    }

    if (hasLessonFilter) {
      const lessonInclude = includeArray.find((i: any) => i.as === 'lessons');
      if (lessonInclude) {
        lessonInclude.where = lessonWhere;
        lessonInclude.required = true;
      } else {
        includeArray.push({
          model: GroupLessonModel,
          as: 'lessons',
          where: lessonWhere,
          attributes: ['id', 'date', 'time', 'parity', 'start_time', 'end_time'],
          required: true,
        });
      }
    }

    const { count, rows } = await this.groupModel.findAndCountAll({
  where: whereClause,
  include: includeArray,
  limit,
  offset,
  order: [
    ['name', 'ASC'],
  ],
  distinct: true,
});

    // One grouped count for the whole page instead of two COUNT queries per group.
    const groupIds = rows.map((r) => r.id);
    const countRows: Array<{ group_id: number; is_trial: boolean; n: string }> = groupIds.length
      ? ((await this.groupStudentModel.findAll({
          attributes: ['group_id', 'is_trial', [Sequelize.fn('COUNT', Sequelize.literal('*')), 'n']],
          where: { group_id: groupIds },
          group: ['group_id', 'is_trial'],
          raw: true,
        })) as any)
      : [];
    const countMap = new Map<string, number>();
    for (const c of countRows) {
      if (c.is_trial == null) continue; // the per-group counts never matched NULL either
      countMap.set(`${c.group_id}:${c.is_trial ? 1 : 0}`, Number(c.n) || 0);
    }

    const dataWithCounts = rows.map((group) => {
      const studentCount = countMap.get(`${group.id}:0`) ?? 0;
      const trialCount = countMap.get(`${group.id}:1`) ?? 0;
      const g = group.toJSON() as any;
      g.student_count = studentCount;
      g.trial_count = trialCount;
      // Xonani guruhning o'zidan olamiz (room = BelongsTo relation)
      if (g.room) {
        g.room = {
          id: g.room.id,
          name: g.room.name,
          capacity: g.room.capacity,
          occupied_seats: studentCount,
          available_seats: g.room.capacity - studentCount,
        };
      }
      return g;
    });

    return {
      data: dataWithCounts,
      pagination: {
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit),
      },
    };
  }


 async findOne(id: number, include?: string): Promise<any> {
    const includeArray = this.buildInclude(include);

    const group = await this.groupModel.findByPk(id, {
      include: includeArray});

    if (!group) {
      throw new NotFoundException(`ID=${id} bo'lgan guruh topilmadi`);
    }

    const studentCount = await this.groupStudentModel.count({ where: { group_id: group.id, is_trial: false } });
    const trialCount = await this.groupStudentModel.count({ where: { group_id: group.id, is_trial: true } });
    const g = group.toJSON() as any;
    g.student_count = studentCount;
    g.trial_count = trialCount;

    // Xonani guruhning o'zidan olamiz (room = BelongsTo relation)
    if (g.room) {
      g.room = {
        id: g.room.id,
        name: g.room.name,
        capacity: g.room.capacity,
        occupied_seats: studentCount,
        available_seats: g.room.capacity - studentCount,
      };
      g.room_id = String(g.room.id);
    }

    return g;
}


  async update(id: number, updateGroupDto: UpdateGroupDto): Promise<GroupModel> {
    const group = await this.groupModel.findByPk(id);
    if (!group) {
      throw new NotFoundException(`ID=${id} bo'lgan guruh topilmadi`);
    }

    // Teacher tekshirish
    if (updateGroupDto.teacher_id) {
      const teacher = await this.teacherModel.findByPk(updateGroupDto.teacher_id);
      if (!teacher) {
        throw new NotFoundException('Teacher topilmadi');
      }
    }

    // Support teacher tekshirish
    if (updateGroupDto.support_teacher_id) {
      const supportTeacher = await this.teacherModel.findByPk(updateGroupDto.support_teacher_id);
      if (!supportTeacher) {
        throw new NotFoundException('Support teacher topilmadi');
      }
    }

    // Level tekshirish
    if (updateGroupDto.level_id) {
      const level = await this.levelModel.findByPk(updateGroupDto.level_id);
      if (!level) {
        throw new NotFoundException('Level topilmadi');
      }
    }

    const seats = GROUP_SEATS[(updateGroupDto as any).group_type];
    if (seats) {
      const taken = await this.groupStudentModel.count({ where: { group_id: id, left_date: null } });
      if (taken > seats) {
        throw new BadRequestException(`Guruhda ${taken} ta oʻquvchi bor, bu turda esa ${seats} ta oʻrin. Avval ortiqchalarini boshqa guruhga oʻtkazing`);
      }
    }

    // Moving a group to another branch: its current students follow unless told otherwise.
    const prevBranch = Number((group as any).branch_id) || null;
    const moveStudents = (updateGroupDto as any).move_students !== false;
    delete (updateGroupDto as any).move_students;
    await group.update(updateGroupDto);
    const nextBranch = Number((group as any).branch_id) || null;
    if (moveStudents && nextBranch && nextBranch !== prevBranch) {
      await this.sequelize.query(
        `UPDATE students SET branch_id = :b
          WHERE center_id = :c AND id IN (SELECT student_id FROM group_students WHERE group_id = :g AND left_date IS NULL)`,
        { replacements: { b: nextBranch, c: (group as any).center_id, g: id } },
      );
    }
    return this.findOne(id);
  }

  /** A student's own monthly price in this group; null/empty goes back to the group's price. */
  async setStudentPrice(groupId: number, studentId: number, raw: number | string | null) {
    const group = await this.groupModel.findByPk(groupId);
    if (!group) throw new NotFoundException('Guruh topilmadi');
    const rel = await this.groupStudentModel.findOne({ where: { group_id: groupId, student_id: studentId, left_date: null } });
    if (!rel) throw new NotFoundException('Oʻquvchi bu guruhda emas');
    let price: number | null = null;
    if (raw !== null && raw !== undefined && String(raw).trim() !== '') {
      price = Math.round(Number(String(raw).replace(/\s/g, '')));
      if (!Number.isFinite(price) || price < 0 || price > 100_000_000) throw new BadRequestException('Narx notoʻgʻri');
    }
    await rel.update({ custom_price: price } as any);
    return { group_id: groupId, student_id: studentId, custom_price: price, group_price: Number(group.monthly_price) || 0 };
  }

  async remove(groupId: number): Promise<void> {
    const group = await this.groupModel.findByPk(groupId);
    if (!group) throw new NotFoundException('Group not found');

    // Studentlarni guruhdan chiqazish (group_id = null)
    await this.sequelize.query(
      'UPDATE students SET group_id = NULL WHERE group_id = :groupId',
      { replacements: { groupId } },
    );

    // Paymentlarni guruhdan chiqazish (group_id = null) — to'lovlar saqlanib qoladi
    await this.sequelize.query(
      'ALTER TABLE payments ALTER COLUMN group_id DROP NOT NULL',
    );
    await this.sequelize.query(
      'UPDATE payments SET group_id = NULL WHERE group_id = :groupId',
      { replacements: { groupId } },
    );

    // Attendance yozuvlarini o'chirish
    await this.attendanceModel.destroy({ where: { group_id: groupId } });

    // Chat xonalarini o'chirish
    await this.chatRoomModel.destroy({ where: { group_id: groupId } });

    // Group studentlari (pivot) CASCADE bo'yicha o'chadi
    // Group darslari CASCADE bo'yicha o'chadi
    // Groupning o'zini o'chirish
    await group.destroy();
  }

  async getGroupStudents(groupId: number): Promise<StudentModel[]> {
    await this.findOne(groupId); // Guruh borligini tekshirish

    const relations = await this.groupStudentModel.findAll({
      where: { group_id: groupId, left_date: null },
      include: [{ model: StudentModel, as: 'student' }],
    });

    return relations.map(r => r.student).filter(Boolean) as StudentModel[];
  }

  async addStudentToGroup(groupId: number, studentId: number, joined_date?: string): Promise<GroupStudentModel> {
    const group = await this.findOne(groupId); // Guruh borligini tekshirish

    const joinDate = joined_date ? new Date(joined_date) : new Date();
    // The open row first: a student may have a refused trial here and a newer one.
    let row = await this.groupStudentModel.findOne({
      where: { group_id: groupId, student_id: studentId },
      order: [['left_date', 'DESC NULLS FIRST'], ['id', 'DESC']] as any,
    });
    if (row && !row.left_date && !row.is_trial) throw new ConflictException('Student allaqachon guruhda');

    if (row) {
      // Oldin chiqib ketgan yoki sinov darsida bo'lsa, shu yozuv to'liq a'zolikka aylanadi
      await this.sequelize.transaction(async (transaction) => {
        await this.flow.toMember(row!.id, transaction);
        await row!.update({ joined_date: joinDate }, { transaction });
      });
      await row.reload();
    } else {
      row = await this.groupStudentModel.create({ group_id: groupId, student_id: studentId, joined_date: joinDate });
    }
    await StudentModel.update({ group_id: groupId }, { where: { id: studentId } });
    await this.flow.moved((group as any).center_id, [studentId], true);
    return row;
  }

  async removeStudentFromGroup(groupId: number, studentId: number): Promise<void> {
    const relation = await this.groupStudentModel.findOne({
      where: { group_id: groupId, student_id: studentId },
      order: [['left_date', 'DESC NULLS FIRST'], ['id', 'DESC']] as any,
    });

    if (!relation) {
      throw new NotFoundException('Student guruhda topilmadi');
    }

    await relation.destroy();
    await StudentModel.update({ group_id: null }, { where: { id: studentId } });
    const group = await this.groupModel.findByPk(groupId, { attributes: ['id', 'center_id'] });
    await this.flow.moved(group?.center_id, [studentId]);
  }

  async closeGroup(id: number, closedDate: string): Promise<any> {
    const group = await this.groupModel.findByPk(id);
    if (!group) throw new NotFoundException('Guruh topilmadi');

    const existingGroup = group.toJSON() as any;
    if (existingGroup.closed_at) {
      throw new ConflictException('Guruh allaqachon yopilgan');
    }

    await group.update({ closed_at: closedDate } as any);

    const activeStudents = await this.groupStudentModel.findAll({
      where: { group_id: id, left_date: null },
    });

    for (const gs of activeStudents) {
      await gs.update({ left_date: new Date(closedDate) });
      await StudentModel.update({ group_id: null }, { where: { id: gs.student_id } });
    }
    // Trials waiting in it go back to the admin's list, to be sent to another group.
    await this.sequelize.query(`UPDATE group_students SET trial_note = 'Guruh yopildi' WHERE group_id = :id AND is_trial AND trial_status = 'pending'`, { replacements: { id } });
    await this.flow.moved(existingGroup.center_id, activeStudents.map((x) => x.student_id));

    return this.findOne(id);
  }

  private buildInclude(include?: string) {
    const defaultIncludes = [
      { model: TeacherModel, as: 'mainTeacher' },
      { model: TeacherModel, as: 'supportTeacher' },
      { 
        model: LevelModel, 
        as: 'level',
        attributes: ['id', 'name', 'title', 'description']
      },
      { model: RoomModel, as: 'room', attributes: ['id', 'name', 'capacity'] },
      {model: GroupLessonModel, as: 'lessons'},
    ];

    if (!include) {
      return defaultIncludes;
    }

    const items = include.split(',').map(i => i.trim());
    const arr: any[] = [];

    if (items.some(item => ['teacher', 'mainTeacher', 'teachers'].includes(item))) {
      arr.push({ model: TeacherModel, as: 'mainTeacher' });
    }

    if (items.some(item => ['supportTeacher', 'support'].includes(item))) {
      arr.push({ model: TeacherModel, as: 'supportTeacher' });
    }

    if (items.some(item => ['level', 'levels'].includes(item))) {
      arr.push({ 
        model: LevelModel, 
        as: 'level',
        attributes: ['id', 'name', 'title', 'description']
      });
    }

    if (items.some(item => ['students', 'groupStudents'].includes(item))) {
      arr.push({
        model: GroupStudentModel,
        as: 'groupStudents',
        include: [{ model: StudentModel, as: 'student' }],
      });
    }
    if (items.some(item => ['lessons', 'groupLessons'].includes(item))) {
      arr.push({
        model: GroupLessonModel,
        as: 'lessons',
        attributes: ['id', 'date', 'time', 'parity', 'start_time', 'end_time', 'room_id'],
        include: [{ model: RoomModel, as: 'room', attributes: ['id', 'name', 'capacity'] }],
        order: [['date', 'ASC']],
      });
    }

    if (items.some(item => ['room', 'rooms'].includes(item))) {
      arr.push({ model: RoomModel, as: 'room', attributes: ['id', 'name', 'capacity'] });
    }

    return arr.length > 0 ? arr : defaultIncludes;
  }


  


async generateLessons(
  groupId: number,
  startDate: string,
  durationMonths: number,
  time: string,
  parity: 'odd' | 'even' | 'everyday',
  room_id?: number,
  start_time?: string,
  end_time?: string,
  weekdays?: 'mon-fri' | 'mon-sat',
) {
  const group = await this.groupModel.findByPk(groupId);
  if (!group) throw new NotFoundException('Guruh topilmadi');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !dayjs(startDate).isValid()) {
    throw new BadRequestException('Boshlanish sanasi noto‘g‘ri');
  }
  if (!Number.isInteger(durationMonths) || durationMonths < 1 || durationMonths > 36) {
    throw new BadRequestException('Davomiylik 1 dan 36 oygacha bo‘lishi kerak');
  }
  const start = start_time || time;
  if (end_time && end_time.slice(0, 5) <= start.slice(0, 5)) {
    throw new BadRequestException('Tugash vaqti boshlanishidan keyin bo‘lishi kerak');
  }
  const { created, skipped } = await this.createLessons(groupId, startDate, durationMonths, time, parity, room_id || group.room_id, start_time, end_time, weekdays, true);
  // Guruhga parity va weekdays ni saqlaymiz
  await group.update({ parity, weekdays: (parity === 'everyday' ? weekdays : null) || null } as any);
  return { created, skipped };
}

async createLessons(
  groupId: number,
  startDate: string,
  durationMonths: number,
  time: string,
  parity: 'odd' | 'even' | 'everyday',
  room_id?: number,
  start_time?: string,
  end_time?: string,
  weekdays?: 'mon-fri' | 'mon-sat',
  skipTaken = false,
) {
  let lessons: any[] = [];
  const start = dayjs(startDate);
  const endDate = start.add(durationMonths, 'month');

  // Kalendarda hafta Yakshanba bilan boshlanadi (1-kun)
  // dayjs().day() : 0=Yak, 1=Dush, 2=Sesh, 3=Chor, 4=Pay, 5=Juma, 6=Shanba
  //
  // Toq kunlar -> Dushanba(1), Chorshanba(3), Juma(5)
  // Juft kunlar -> Seshanba(2), Payshanba(4), Shanba(6)
  // Har kunlik (mon-fri) -> Dushanba(1) dan Juma(5) gacha
  // Har kunlik (mon-sat) -> Dushanba(1) dan Shanba(6) gacha
  let selectedDays: number[];
  if (parity === 'odd') {
    selectedDays = [1, 3, 5];
  } else if (parity === 'even') {
    selectedDays = [2, 4, 6];
  } else {
    // everyday / har kunlik
    if (weekdays === 'mon-fri') {
      selectedDays = [1, 2, 3, 4, 5];
    } else {
      // default: mon-sat (Dushanbadan Shanbagacha)
      selectedDays = [1, 2, 3, 4, 5, 6];
    }
  }

  let current = start;

  while (current.isBefore(endDate)) {
    const jsDay = current.day();
    
    // Yakshanba skip
    if (jsDay === 0) {
      current = current.add(1, 'day');
      continue;
    }

    // Agar kun tanlangan kunlardan biri bo'lsa - dars yaratamiz
    if (selectedDays.includes(jsDay)) {
      lessons.push({
        group_id: groupId,
        // The calendar day at 00:00 UTC, whatever the server's zone: attendance dates,
        // the month grid and the UI all read lesson days as UTC dates.
        date: new Date(Date.UTC(current.year(), current.month(), current.date())),
        time,
        start_time: start_time || time,
        end_time: end_time || null,
        parity: parity,
        weekdays: (parity === 'everyday' ? weekdays : null) || null,
        room_id: room_id || null,
      });
    }

    current = current.add(1, 'day');
  }

  // A day that already has a lesson is left as it is, so running it twice adds nothing.
  let skipped = 0;
  if (skipTaken && lessons.length) {
    const existing = await this.groupLessonModel.findAll({ where: { group_id: groupId }, attributes: ['date'], raw: true });
    const taken = new Set(existing.map((l: any) => new Date(l.date).toISOString().slice(0, 10)));
    const total = lessons.length;
    lessons = lessons.filter((l) => !taken.has(l.date.toISOString().slice(0, 10)));
    skipped = total - lessons.length;
  }

  if (lessons.length) {
    await this.groupLessonModel.bulkCreate(lessons);
    // Agar groupda room_id yo'q bo'lsa, birinchi darsning xonasini groupga yozib qo'yamiz
    if (room_id) {
      const grp = await this.groupModel.findByPk(groupId);
      if (grp && !grp.room_id) {
        await grp.update({ room_id } as any);
      }
    }
  }

  return { created: lessons.length, skipped };
}


}

function getISOWeekNumber(date: Date): number {
  // Nusxa yaratamiz (original sanani o'zgartirmaslik uchun)
  const target = new Date(date.valueOf());
  
  // ISO haftasi Dushanba bilan boshlanadi
  const dayNr = (target.getDay() + 6) % 7;
  
  // Joriy haftaning Payshanbasiga o'rnatamiz
  target.setDate(target.getDate() - dayNr + 3);
  
  // Yilning birinchi kunini olamiz
  const jan4 = new Date(target.getFullYear(), 0, 4);
  
  // Yilning birinchi Payshanbasini topamiz
  const jan4DayNr = (jan4.getDay() + 6) % 7;
  const firstThursday = new Date(jan4.valueOf());
  firstThursday.setDate(jan4.getDate() - jan4DayNr);
  
  // Hafta raqamini hisoblaymiz
  const weekDiff = (target.getTime() - firstThursday.getTime()) / (7 * 24 * 60 * 60 * 1000);
  
  return 1 + Math.floor(weekDiff);
}