import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectModel, InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { Op } from 'sequelize';
import { StudentModel } from './model/student.entity';
import { GroupModel } from '../groups/model/group.entity';
import { TeacherModel } from '../teachers/model/teacher.model';
import { LevelModel } from '../level/model/level.entity';
import { GroupStudentModel } from '../group_student_model';
import { LeadFlowService } from '../leads/lead-flow.service';
import { TransferHistoryModel } from './model/transfer-history.entity';
import { AttendanceModel } from '../attendence/model/attendence.entity';
import { StudentAnswerModel } from '../student-answer/model/student-answer.entity';
import { ExerciseResultModel } from '../exercises_result/model/exercises_result.entity';
import { VocabResultModel } from '../vocab_result';
import { UnitResultModel } from '../unit_result/model/unit_result.entity';
import { GroupLessonModel } from '../group-lesson/entities/group-lesson.entity';
import { RoomModel } from '../rooms/entities/room.entity';
import { StudentCoinsModel } from '../student-coins/entities/student-coin.entity';
import { normalizePhone } from '../../common/parent-phone';
import { ParentModel } from '../parents/entities/parent.entity';
import { ParentStudentModel } from '../parents/entities/parent-student.entity';
import { EducationCenterModel } from '../education-centers/entities/education-center.entity';
import { TariffModel } from '../tariffs/entities/tariff.entity';
import { PaymentModel } from '../payments/entities/payment.entity';
import { ReceiptModel } from '../receipt/entities/receipt.entity';
import { UserDeviceModel } from '../user_device/entities/user_device.entity';
import {
  CreateStudentDto,
  UpdateStudentDto,
  UpdateStudentPasswordDto,
  StudentQueryDto,
  BulkCreateStudentDto,
  AssignToGroupDto,
  MergeStudentsDto,
  TransferStudentDto,
} from './dto/student.dto';

@Injectable()
export class StudentService {
  constructor(
    @InjectModel(StudentModel)
    private studentModel: typeof StudentModel,

    @InjectModel(ParentModel)
    private parentModel: typeof ParentModel,

    @InjectModel(ParentStudentModel)
    private parentStudentModel: typeof ParentStudentModel,

    @InjectModel(EducationCenterModel)
    private educationCenterModel: typeof EducationCenterModel,

    @InjectModel(TariffModel)
    private tariffModel: typeof TariffModel,

    @InjectModel(PaymentModel)
    private paymentModel: typeof PaymentModel,

    @InjectModel(UserDeviceModel)
    private userDeviceModel: typeof UserDeviceModel,

    @InjectConnection() private sequelize: Sequelize,
    private readonly flow: LeadFlowService,
  ) {}

  private async checkStudentLimit(center_id: number) {
    if (!center_id) return;
    const center = await this.educationCenterModel.findByPk(center_id, {
      include: [{ model: this.tariffModel }],
    });
    if (!center) return;
    const limit = center.tariff ? center.tariff.student_max : 999999;
    const count = await this.studentModel.count({ where: { center_id } });
    if (count >= limit) {
      const msg = center.tariff
        ? `Talabalar soni chegarasiga yetdingiz (maksimal: ${limit}). Tarifni yangilang.`
        : 'Talabalar soni chegarasiga yetdingiz.';
      throw new ForbiddenException(msg);
    }
  }

  // ================= CREATE =================
  async create(createDto: CreateStudentDto, center_id?: number) {
    const createData = { ...createDto };
    if (!createData.email) createData.email = undefined;
    if (!createData.phone_number) createData.phone_number = undefined;

    const orConditions: any[] = [];
    const centerFilter: any = {};
    if (center_id) {
      centerFilter.center_id = center_id;
    }
    if (createData.phone_number) {
      orConditions.push({ phone_number: createData.phone_number, ...centerFilter });
    }
    if (createData.email) {
      orConditions.push({ email: createData.email, ...centerFilter });
    }
    if (orConditions.length > 0) {
      const existingStudent = await this.studentModel.findOne({
        where: { [Op.or]: orConditions },
      });

      if (existingStudent) {
        if (createData.phone_number && existingStudent.phone_number === createData.phone_number)
          throw new ConflictException('Bu telefon nomer bilan student allaqachon mavjud');
        if (createData.email && existingStudent.email === createData.email)
          throw new ConflictException('Bu email bilan student allaqachon mavjud');
      }
    }

    if (center_id) {
      await this.checkStudentLimit(center_id);
    }

    const { parent_first_name, parent_last_name, parent_phone_number, parent_phone_number2, parent_password, ...studentData } = createDto;

    const student = await this.studentModel.create({
      ...studentData,
      email: createData.email,
      phone_number: createData.phone_number,
      password: createDto.password,
      center_id: center_id || null,
    });

    if (parent_first_name && parent_last_name && parent_phone_number) {
      const phone = normalizePhone(parent_phone_number);
      const second = normalizePhone(parent_phone_number2);
      const phone2 = second && second !== phone ? second : null;
      let parent = await this.parentModel.findOne({
        where: { [Op.or]: [{ phone_number: [parent_phone_number, phone] }, { phone_number2: phone }] },
      });

      if (!parent) {
        const generatedPassword = parent_password
          || `${createDto.first_name.toLowerCase()}${createDto.last_name.toLowerCase()}`;

        parent = await this.parentModel.create({
          first_name: parent_first_name,
          last_name: parent_last_name,
          phone_number: phone,
          phone_number2: phone2,
          password: generatedPassword,
          center_id: center_id || null,
        });
      } else if (phone2 && !parent.phone_number2 && phone2 !== parent.phone_number) {
        await parent.update({ phone_number2: phone2 });
      }

      await this.parentStudentModel.findOrCreate({
        where: { parent_id: parent.id, student_id: student.id },
        defaults: { parent_id: parent.id, student_id: student.id },
      });
    }

    return this.findOne(student.id);
  }

  // ================= BULK CREATE =================
  async bulkCreate(bulkCreateDto: BulkCreateStudentDto, center_id?: number) {
    const createdStudents = [];
    const errors = [];

    for (let i = 0; i < bulkCreateDto.students.length; i++) {
      try {
        const student = await this.create(bulkCreateDto.students[i], center_id);
        createdStudents.push(student);
      } catch (error) {
        errors.push({
          index: i,
          student: bulkCreateDto.students[i],
          error: error.message,
        });
      }
    }

    return {
      success_count: createdStudents.length,
      error_count: errors.length,
      created_students: createdStudents,
      errors,
    };
  }

  // ================= GET STATS =================
  async getStats(center_id?: number) {
    const whereClause: any = {};
    if (center_id) whereClause.center_id = center_id;

    const gsStudents = await GroupStudentModel.findAll({
      where: { left_date: null },
      attributes: ['student_id'],
    });
    const gsIds = [...new Set(gsStudents.map(gs => gs.student_id))];

    const [total, active, withGroup] = await Promise.all([
      this.studentModel.count({ where: whereClause }),
      this.studentModel.count({ where: { ...whereClause, isActive: true } }),
      gsIds.length > 0
        ? this.studentModel.count({
            where: { ...whereClause, id: { [Op.in]: gsIds } },
          })
        : Promise.resolve(0),
    ]);

    return {
      total,
      active,
      inactive: total - active,
      withGroup,
      withoutGroup: total - withGroup,
    };
  }

  // ================= FIND ALL =================
  async findAll(queryDto: StudentQueryDto, center_id?: number) {
    const page = queryDto.page ? parseInt(queryDto.page) : 1;
    const limit = queryDto.limit ? parseInt(queryDto.limit) : 10;
    const offset = (page - 1) * limit;

    const sort_by = queryDto.sort_by || 'id';
    const sort_order = queryDto.sort_order || 'ASC';

    const whereClause: any = {};

    if (center_id) whereClause.center_id = center_id;

    if (queryDto.search) {
      let search = queryDto.search.trim().replace(/\s+/g, ' ');
      search = search.replace(/[''`´]/g, '');

      const conditions: any[] = [];

      if (search.includes(' ')) {
        const words = search.split(/\s+/).filter(Boolean);
        if (words.length >= 2) {
          conditions.push({
            [Op.and]: words.map(word => ({
              [Op.or]: [
                { first_name: { [Op.iLike]: `%${word}%` } },
                { last_name: { [Op.iLike]: `%${word}%` } },
              ]
            }))
          });
          conditions.push({
            [Op.and]: [
              { first_name: { [Op.iLike]: `%${words[0]}%` } },
              { last_name: { [Op.iLike]: `%${words.slice(1).join(' ')}%` } },
            ]
          });
          conditions.push({
            [Op.and]: [
              { last_name: { [Op.iLike]: `%${words[0]}%` } },
              { first_name: { [Op.iLike]: `%${words.slice(1).join(' ')}%` } },
            ]
          });
        }
      }

      conditions.push(
        { first_name: { [Op.iLike]: `%${search}%` } },
        { last_name: { [Op.iLike]: `%${search}%` } },
        { email: { [Op.iLike]: `%${search}%` } },
        { phone_number: { [Op.iLike]: `%${search}%` } },
      );

      whereClause[Op.or] = conditions;
    } else {
      if (queryDto.first_name)
        whereClause.first_name = { [Op.iLike]: `%${queryDto.first_name}%` };
      if (queryDto.last_name)
        whereClause.last_name = { [Op.iLike]: `%${queryDto.last_name}%` };
      if (queryDto.email)
        whereClause.email = { [Op.iLike]: `%${queryDto.email}%` };
      if (queryDto.phone_number)
        whereClause.phone_number = { [Op.iLike]: `%${queryDto.phone_number}%` };
    }

    if (queryDto.group_id === 'notnull') {
      const gsStudents = await GroupStudentModel.findAll({
        where: { left_date: null },
        attributes: ['student_id'],
      });
      const ids = [...new Set(gsStudents.map(gs => gs.student_id))];
      if (ids.length > 0) {
        whereClause.id = { [Op.in]: ids };
      } else {
        whereClause.id = { [Op.eq]: -1 };
      }
    } else if (queryDto.group_id === '0') {
      const allGsStudents = await GroupStudentModel.findAll({
        attributes: ['student_id'],
      });
      const ids = [...new Set(allGsStudents.map(gs => gs.student_id))];
      if (ids.length > 0) {
        whereClause.id = { [Op.notIn]: ids };
      }
    } else if (queryDto.group_id) {
      whereClause.group_id = parseInt(queryDto.group_id as string);
    }
    if (queryDto.phone_number_empty === 'true') {
      whereClause.phone_number = { [Op.or]: [null, ''] };
    }
    if (queryDto.min_age || queryDto.max_age) {
      whereClause.age = {};
      if (queryDto.min_age) whereClause.age[Op.gte] = parseInt(queryDto.min_age);
      if (queryDto.max_age) whereClause.age[Op.lte] = parseInt(queryDto.max_age);
    }

    const { count, rows } = await this.studentModel.findAndCountAll({
      where: whereClause,
      include: [
        {
    model: StudentCoinsModel,
    attributes: ['coins', 'scores'],
    required: false,
  },
        {
          model: GroupModel,
          attributes: ['id', 'name'],
          required: false,
          include: [
            
            {
              model: TeacherModel,
              as: 'mainTeacher',
              attributes: { exclude: ['password'] },
              required: false,
            },
            {
              model: TeacherModel,
              as: 'supportTeacher',
              attributes: { exclude: ['password'] },
              required: false,
            },
            { model: LevelModel, as: 'level', required: false },
          ],
        },
        {
          model: GroupStudentModel,
          as: 'group_students',
          required: false,
          include: [
            {
              model: GroupModel,
              attributes: ['id', 'name'],
              required: false,
            },
          ],
        },
      ],
      limit,
      offset,
      order: [[sort_by, sort_order]],
      subQuery: false,
    });

    return {
      data: rows,
      pagination: {
        total: count,
        page,
        limit,
        total_pages: Math.ceil(count / limit),
      },
    };
  }

  // ================= FIND ONE =================
  async findOne(id: number, includeRelations = true) {
    const includeOptions = includeRelations
      ? [
        {
  model: StudentCoinsModel,
  as: 'coins',
  attributes: ['coins', 'scores'],
  required: false,
},
          {
            model: GroupModel,
            include: [
              { model: TeacherModel, as: 'mainTeacher', attributes: { exclude: ['password'] } },
              { model: TeacherModel, as: 'supportTeacher', attributes: { exclude: ['password'] } },
              { model: LevelModel, as: 'level' },
              { model: GroupLessonModel, as: 'lessons', include: [{ model: RoomModel, as: 'room' }] },
            ],
          },
          {
            model: ParentStudentModel,
            as: 'parent_links',
            required: false,
            include: [{
              model: ParentModel,
              as: 'parent',
              attributes: ['id', 'first_name', 'last_name', 'phone_number', 'phone_number2', 'photo'],
            }],
          },
          {
            model: GroupStudentModel,
            separate: true,
            include: [
              {
                model: GroupModel,
                include: [
                  { model: TeacherModel, as: 'mainTeacher', attributes: { exclude: ['password'] } },
                  { model: TeacherModel, as: 'supportTeacher', attributes: { exclude: ['password'] } },
                  { model: LevelModel, as: 'level' },
                  { model: RoomModel, as: 'room' },
                  { model: GroupLessonModel, as: 'lessons', include: [{ model: RoomModel, as: 'room' }] },
                ],
              },
            ],
          },
          { model: AttendanceModel, required: false, separate: true, limit: 10, order: [['date', 'DESC']] as any },
          { model: StudentAnswerModel, required: false, separate: true, limit: 10, order: [['answered_at', 'DESC']] as any },
          { model: ExerciseResultModel, required: false, separate: true, limit: 10, order: [['completed_at', 'DESC']] as any },
          { model: VocabResultModel, required: false, separate: true, limit: 10, order: [['completed_at', 'DESC']] as any },
          { model: UnitResultModel, required: false, separate: true, limit: 10, order: [['completed_at', 'DESC']] as any },
        ]
      : [
          {
            model: GroupModel,
            include: [
              { model: TeacherModel, as: 'mainTeacher', attributes: { exclude: ['password'] } },
              { model: TeacherModel, as: 'supportTeacher', attributes: { exclude: ['password'] } },
              { model: LevelModel, as: 'level' },
              { model: RoomModel, as: 'room' },
            ],
          },
        ];

    const student = await this.studentModel.findByPk(id, {
      include: includeOptions,
    });

    if (!student) throw new NotFoundException('Student topilmadi');
    return student;
  }

  // ================= UPDATE =================
  async update(id: number, updateDto: UpdateStudentDto) {
    const student = await this.studentModel.findByPk(id, {
    });
    if (!student) throw new NotFoundException('Student topilmadi');

    if (updateDto.email || updateDto.phone_number) {
      const whereCondition: any = { id: { [Op.ne]: id } };
      const orConditions = [];
      if (updateDto.email) orConditions.push({ email: updateDto.email });
      if (updateDto.phone_number) orConditions.push({ phone_number: updateDto.phone_number });
      if (orConditions.length) whereCondition[Op.or] = orConditions;

      const existingStudent = await this.studentModel.findOne({ where: whereCondition });
      if (existingStudent) {
        if (updateDto.email && existingStudent.email === updateDto.email)
          throw new ConflictException('Bu email bilan boshqa student mavjud');
        if (updateDto.phone_number && existingStudent.phone_number === updateDto.phone_number)
          throw new ConflictException('Bu telefon nomer bilan boshqa student mavjud');
      }
    }

    await student.update(updateDto);
    return this.findOne(id, false);
  }

  // ================= UPDATE PASSWORD =================
  async updatePassword(id: number, updatePasswordDto: UpdateStudentPasswordDto) {
    const student = await this.studentModel.findByPk(id);
    if (!student) throw new NotFoundException('Student topilmadi');

    if (updatePasswordDto.old_password !== student.password)
      throw new BadRequestException('Eski parol noto\'g\'ri');

    await student.update({ password: updatePasswordDto.new_password });
    return { message: 'Parol muvaffaqiyatli yangilandi' };
  }

  // ================= BULK UPDATE PASSWORD =================
  async bulkUpdatePassword(password: string, center_id?: number) {
    const where: any = {};
    if (center_id) where.center_id = center_id;
    await this.studentModel.update({ password }, { where });
    return { message: "Barcha studentlar paroli o'zgartirildi" };
  }

  // ================= DELETE (hard delete) =================
  async remove(id: number) {
    const student = await this.studentModel.findByPk(id);
    if (!student) throw new NotFoundException('Student topilmadi');

    const studentId = student.id;

    await GroupStudentModel.destroy({ where: { student_id: studentId } });
    await AttendanceModel.destroy({ where: { student_id: studentId } });
    await StudentAnswerModel.destroy({ where: { student_id: studentId } });
    await ExerciseResultModel.destroy({ where: { student_id: studentId } });
    await VocabResultModel.destroy({ where: { student_id: studentId } });
    await UnitResultModel.destroy({ where: { student_id: studentId } });
    const studentPayments = await PaymentModel.findAll({
      where: { student_id: studentId },
      attributes: ['id'],
    });
    const paymentIds = studentPayments.map(p => p.id);
    if (paymentIds.length > 0) {
      await ReceiptModel.destroy({ where: { payment_id: paymentIds } });
    }
    await PaymentModel.destroy({ where: { student_id: studentId } });
    await ParentStudentModel.destroy({ where: { student_id: studentId } });
    await UserDeviceModel.destroy({
      where: { student_id: studentId, user_type: 'student' },
    });
    await StudentCoinsModel.destroy({ where: { student_id: studentId } });

    await student.destroy();

    return { message: 'Student va unga tegishli barcha ma\'lumotlar o\'chirildi', id };
  }

  // ================= ASSIGN TO GROUP =================
  async assignToGroup(assignDto: AssignToGroupDto) {
    const { group_id, student_ids } = assignDto;
    const students = await this.studentModel.findAll({ where: { id: { [Op.in]: student_ids } } });
    if (students.length !== student_ids.length) throw new NotFoundException('Ba\'zi studentlar topilmadi');

    await this.studentModel.update({ group_id }, { where: { id: { [Op.in]: student_ids } } });

    return { message: `${student_ids.length} ta student guruhga tayinlandi`, group_id, student_ids };
  }

  // ================= BULK TOGGLE ACTIVE =================
  async bulkToggleActive(isActive: boolean, center_id?: number) {
    const where: any = {};
    if (center_id) where.center_id = center_id;
    where.isActive = !isActive;

    const students = await this.studentModel.findAll({ where, attributes: ['id'] });
    if (students.length === 0) {
      return { updated: 0, message: 'Barcha studentlar allaqachon kerakli holatda' };
    }

    await this.studentModel.update(
      { isActive },
      { where: { id: { [Op.in]: students.map(s => s.id) } } },
    );

    return {
      updated: students.length,
      message: `${students.length} ta student ${isActive ? 'faollashtirildi' : 'nofaollashtirildi'}`,
    };
  }

  // ================= REMOVE FROM GROUP =================
  async removeFromGroup(studentIds: number[]) {
    await this.studentModel.update({ group_id: null }, { where: { id: { [Op.in]: studentIds } } });
    return { message: `${studentIds.length} ta student guruhdan chiqarildi`, student_ids: studentIds };
  }

  // ================= STUDENT STATISTICS =================
  async getStudentStatistics(id: number) {
    const student = await this.findOne(id, false);

    const [
      totalAnswers,
      correctAnswers,
      completedExercises,
      completedVocabs,
      completedUnits,
      attendanceCount,
    ] = await Promise.all([
      StudentAnswerModel.count({ where: { student_id: id } }),
      StudentAnswerModel.count({ where: { student_id: id, is_correct: true } }),
      ExerciseResultModel.count({ where: { student_id: id, is_completed: true } }),
      VocabResultModel.count({ where: { student_id: id, is_completed: true } }),
      UnitResultModel.count({ where: { student_id: id, is_completed: true } }),
      AttendanceModel.count({ where: { student_id: id, is_present: true } }),
    ]);

    return {
      student_info: {
        id: student.id,
        full_name: `${student.first_name} ${student.last_name}`,
        email: student.email,
        group: student.group?.name || 'Guruhga tayinlanmagan',
      },
      academic_stats: {
        total_answers: totalAnswers,
        correct_answers: correctAnswers,
        incorrect_answers: totalAnswers - correctAnswers,
        accuracy_rate: totalAnswers > 0 ? ((correctAnswers / totalAnswers) * 100).toFixed(2) : '0.00',
        completed_exercises: completedExercises,
        completed_vocabs: completedVocabs,
        completed_units: completedUnits,
      },
      attendance_stats: { present_days: attendanceCount },
    };
  }

  // ================= GET STUDENTS BY GROUP =================
  async getStudentsByGroup(groupId: number, queryDto: StudentQueryDto, center_id?: number) {
    return this.findAll({ ...queryDto, group_id: groupId.toString() }, center_id);
  }

  // ================= GET PROFILE =================
  async getProfile(studentId: string) {
    const student = await this.studentModel.findByPk(parseInt(studentId), {
      include: ['group'],
      attributes: { exclude: ['password'] },
    });
    if (!student) throw new NotFoundException('Student topilmadi');
    return student;
  }

  // ================= FIND STUDENTS WITHOUT GROUP =================
  async findWithoutGroup(center_id?: number) {
    const where: any = {};
    if (center_id) where.center_id = center_id;
    const students = await this.studentModel.findAll({
      where,
      include: [{
        model: GroupStudentModel,
        as: 'group_students',
        required: false,
        include: [{
          model: GroupModel,
          attributes: ['id', 'name'],
          required: false,
        }],
      }],
      attributes: { exclude: ['password'] },
    });

    const filteredStudents = students.filter(
      (student) => !student.group_students || student.group_students.length === 0 ||
        student.group_students.every((gs: any) => gs.left_date !== null),
    );

    return { data: filteredStudents, total: filteredStudents.length };
  }

  // ================= GET SUSPICIOUS STUDENTS =================
  async getSuspicious(center_id?: number) {
    const whereClause: any = {};
    if (center_id) whereClause.center_id = center_id;

    const students = await this.studentModel.findAll({
      where: whereClause,
      attributes: ['id', 'first_name', 'last_name', 'phone_number', 'email', 'age', 'isActive', 'center_id'],
      include: [
        {
          model: GroupStudentModel,
          as: 'group_students',
          required: false,
          include: [{
            model: GroupModel,
            attributes: ['id', 'name'],
            required: false,
          }],
        },
        {
          model: StudentCoinsModel,
          as: 'coins',
          attributes: ['coins', 'scores'],
          required: false,
        },
      ],
      order: [['first_name', 'ASC'], ['last_name', 'ASC']],
    });

    const groups: Array<{
      type: string;
      label: string;
      students: typeof students;
    }> = [];

    const processed = new Set<number>();

    const normalize = (str: string) => str?.trim().toLowerCase().replace(/[''`´]/g, '') || '';

    for (let i = 0; i < students.length; i++) {
      if (processed.has(students[i].id)) continue;

      const a = students[i];
      const aFirst = normalize(a.first_name);
      const aLast = normalize(a.last_name);
      const aPhone = a.phone_number?.replace(/\D/g, '') || '';

      const sameNameDifferentPhone: typeof students = [];
      const sameLastDifferentFirst: typeof students = [];
      const similarFirstSameLast: typeof students = [];
      const sameFullNameDifferentPhone: typeof students = [];

      for (let j = i + 1; j < students.length; j++) {
        if (processed.has(students[j].id)) continue;

        const b = students[j];
        const bFirst = normalize(b.first_name);
        const bLast = normalize(b.last_name);
        const bPhone = b.phone_number?.replace(/\D/g, '') || '';

        if (aFirst === bFirst && aLast === bLast && aPhone && bPhone && aPhone !== bPhone) {
          sameFullNameDifferentPhone.push(b);
        } else if (aFirst === bFirst && aLast === bLast) {
          if (!aPhone || !bPhone) {
            sameFullNameDifferentPhone.push(b);
          }
        } else if (aFirst === bFirst) {
          sameNameDifferentPhone.push(b);
        } else if (aLast === bLast) {
          sameLastDifferentFirst.push(b);
        } else if (aFirst.startsWith(bFirst) || bFirst.startsWith(aFirst) ||
                   aLast.startsWith(bLast) || bLast.startsWith(aLast)) {
          similarFirstSameLast.push(b);
        }
      }

      let groupStudents: typeof students;

      if (sameFullNameDifferentPhone.length > 0) {
        groupStudents = [a, ...sameFullNameDifferentPhone];
        groupStudents.forEach(s => processed.add(s.id));
        groups.push({
          type: 'same_full_name',
          label: `Bir xil ism va familiya (${a.first_name} ${a.last_name})`,
          students: groupStudents,
        });
      } else if (sameNameDifferentPhone.length > 0) {
        groupStudents = [a, ...sameNameDifferentPhone];
        groupStudents.forEach(s => processed.add(s.id));
        groups.push({
          type: 'same_first_name',
          label: `Bir xil ism (${a.first_name})`,
          students: groupStudents,
        });
      } else if (sameLastDifferentFirst.length > 0) {
        groupStudents = [a, ...sameLastDifferentFirst];
        groupStudents.forEach(s => processed.add(s.id));
        groups.push({
          type: 'same_last_name',
          label: `Bir xil familiya (${a.last_name})`,
          students: groupStudents,
        });
      } else if (similarFirstSameLast.length > 0) {
        const allWithSimilar = [a, ...similarFirstSameLast.filter(s => !processed.has(s.id))];
        allWithSimilar.forEach(s => processed.add(s.id));
        groups.push({
          type: 'similar_name',
          label: `O'xshash ism yoki familiya (${a.first_name} ${a.last_name})`,
          students: allWithSimilar,
        });
      }
    }

    return {
      total_suspicious: groups.reduce((sum, g) => sum + g.students.length, 0),
      total_groups: groups.length,
      groups,
    };
  }

  // ================= TRANSFER STUDENT =================
  async transferStudent(dto: TransferStudentDto, context: { transferred_by?: number; transferred_by_name?: string; center_id?: number }) {
    const { student_id, from_group_id, to_group_id } = dto;

    const student = await this.studentModel.findByPk(student_id);
    if (!student) throw new NotFoundException('Student topilmadi');

    const fromGroup = await this.sequelize.model('GroupModel').findByPk(from_group_id) as any;
    if (!fromGroup) throw new NotFoundException('Hozirgi guruh topilmadi');

    const toGroup = await this.sequelize.model('GroupModel').findByPk(to_group_id) as any;
    if (!toGroup) throw new NotFoundException('Yangi guruh topilmadi');

    if (from_group_id === to_group_id) {
      throw new BadRequestException('Student allaqachon shu guruhda');
    }

    await this.sequelize.transaction(async (transaction) => {
      const existingRelation = await GroupStudentModel.findOne({
        where: { group_id: from_group_id, student_id, left_date: null },
        transaction,
      });
      if (!existingRelation) {
        throw new BadRequestException('Student bu guruhda emas');
      }

      const joinDate = new Date();
      // Eski guruhdan chiqarish. left_date ko'chirish oyidan oldingi oyning oxirgi kuniga qo'yiladi:
      // eski guruhning ko'chirilgan oy ko'rinishida student umuman ko'rinmaydi (soxta qarzdorlik yo'q).
      // To'lovlar esa shu oydan boshlab yangi guruhga ko'chiriladi, shuning uchun
      // to'lagan student yangi guruhda ham to'langan bo'lib qoladi.
      const exitDate = new Date(joinDate.getFullYear(), joinDate.getMonth(), 0);
      await existingRelation.update({ left_date: exitDate }, { transaction });

      const targetRelation = await GroupStudentModel.findOne({
        where: { group_id: to_group_id, student_id },
        order: [['left_date', 'DESC NULLS FIRST'], ['id', 'DESC']] as any,
        transaction,
      });
      if (targetRelation) {
        if (!targetRelation.left_date) {
          throw new BadRequestException('Student allaqachon bu guruhda');
        }
        if (existingRelation.is_trial) await this.flow.toTrial(targetRelation.id, transaction);
        else await this.flow.toMember(targetRelation.id, transaction);
        await targetRelation.update({ joined_date: joinDate }, { transaction });
      } else {
        await GroupStudentModel.create({
          group_id: to_group_id,
          student_id,
          joined_date: joinDate,
          // A trial moved to another group is still a trial there: nobody has accepted it yet.
          is_trial: existingRelation.is_trial || false,
        }, { transaction });
      }

      await StudentModel.update(
        { group_id: to_group_id },
        { where: { id: student_id }, transaction },
      );

      // To'lovlarni yangi guruhga ko'chirish (ko'chirilgan oydan boshlab).
      // To'lagan student yangi guruhda ham to'langan, to'lamagan esa to'lanmagan bo'lib qoladi.
      const transferMonth = joinDate.getMonth() + 1;
      const transferYear = joinDate.getFullYear();
      const paymentsToMove = await PaymentModel.findAll({
        where: {
          student_id,
          group_id: from_group_id,
          cancelled_at: null,
          [Op.or]: [
            { year: { [Op.gt]: transferYear } },
            { year: transferYear, month: { [Op.gte]: transferMonth } },
          ],
        },
        transaction,
      });
      for (const payment of paymentsToMove) {
        const existing = await PaymentModel.findOne({
          where: {
            student_id,
            group_id: to_group_id,
            month: payment.month,
            year: payment.year,
            cancelled_at: null,
          },
          transaction,
        });
        if (!existing) {
          await payment.update({ group_id: to_group_id }, { transaction });
        } else if (existing.status === 'unpaid') {
          // Avtomatik UNPAID yozuv o'chirilib, haqiqiy to'lov ko'chiriladi
          await existing.destroy({ transaction });
          await payment.update({ group_id: to_group_id }, { transaction });
        }
      }

      await TransferHistoryModel.create({
        student_id,
        from_group_id,
        to_group_id,
        from_group_name: fromGroup.name,
        to_group_name: toGroup.name,
        transferred_by: context.transferred_by || null,
        transferred_by_name: context.transferred_by_name || null,
        center_id: context.center_id || student.center_id,
        transferred_at: new Date(),
      }, { transaction });
    });
    await this.flow.moved(student.center_id, [student_id]);

    return {
      message: 'Student muvaffaqiyatli ko\'chirildi',
      student_id,
      from_group: fromGroup.name,
      to_group: toGroup.name,
    };
  }

  // ================= MERGE STUDENTS =================
  async mergeStudents(dto: MergeStudentsDto) {
    const { main_student_id, secondary_student_id } = dto;

    const mainStudent = await this.studentModel.findByPk(main_student_id);
    if (!mainStudent) throw new NotFoundException('Asosiy student topilmadi');

    const secondaryStudent = await this.studentModel.findByPk(secondary_student_id);
    if (!secondaryStudent) throw new NotFoundException('Qo\'shiladigan student topilmadi');

    await this.sequelize.transaction(async (transaction) => {
      // The duplicate being merged away still holds its seat until the end of this transaction.
      await this.sequelize.query(`SET LOCAL ilmify.skip_seats = 'on'`, { transaction });

      // 1. Guruh munosabatlarini ko'chirish
      const secGroupStudents = await GroupStudentModel.findAll({
        where: { student_id: secondary_student_id },
        transaction,
      });

      for (const gs of secGroupStudents) {
        const existing = await GroupStudentModel.findOne({
          where: { group_id: gs.group_id, student_id: main_student_id },
          transaction,
        });
        if (!existing) {
          const copy = await GroupStudentModel.create({
            group_id: gs.group_id,
            student_id: main_student_id,
            joined_date: gs.joined_date,
            left_date: gs.left_date,
            is_trial: gs.is_trial,
          }, { transaction });
          await this.sequelize.query(
            `UPDATE group_students n SET trial_status = o.trial_status, trial_note = o.trial_note, trial_admin_note = o.trial_admin_note, trial_decided_at = o.trial_decided_at, trial_decided_by = o.trial_decided_by
               FROM group_students o WHERE o.id = :o AND n.id = :n`,
            { replacements: { o: gs.id, n: copy.id }, transaction },
          );
        } else if (!existing.left_date && gs.left_date) {
          await existing.update({ left_date: gs.left_date }, { transaction });
        }
      }

      // 2. Davomatlarni ko'chirish
      const attendances = await AttendanceModel.findAll({
        where: { student_id: secondary_student_id },
        transaction,
      });
      for (const att of attendances) {
        const existing = await AttendanceModel.findOne({
          where: { student_id: main_student_id, lesson_id: att.lesson_id, date: att.date },
          transaction,
        });
        if (!existing) {
          await att.update({ student_id: main_student_id }, { transaction });
        }
      }

      // 3. Student javoblarini ko'chirish
      await StudentAnswerModel.update(
        { student_id: main_student_id },
        { where: { student_id: secondary_student_id }, transaction },
      );

      // 4. Exercise natijalarini ko'chirish
      await ExerciseResultModel.update(
        { student_id: main_student_id },
        { where: { student_id: secondary_student_id }, transaction },
      );

      // 5. Vocabulary natijalarini ko'chirish
      await VocabResultModel.update(
        { student_id: main_student_id },
        { where: { student_id: secondary_student_id }, transaction },
      );

      // 6. Unit natijalarini ko'chirish
      await UnitResultModel.update(
        { student_id: main_student_id },
        { where: { student_id: secondary_student_id }, transaction },
      );

      // 7. To'lovlarni ko'chirish
      const payments = await PaymentModel.findAll({
        where: { student_id: secondary_student_id },
        transaction,
      });
      for (const pay of payments) {
        const existing = await PaymentModel.findOne({
          where: { student_id: main_student_id, month: pay.month, year: pay.year, group_id: pay.group_id },
          transaction,
        });
        if (!existing) {
          await pay.update({ student_id: main_student_id }, { transaction });
        }
      }

      // 8. Ota-ona munosabatlarini ko'chirish
      const parentLinks = await ParentStudentModel.findAll({
        where: { student_id: secondary_student_id },
        transaction,
      });
      for (const pl of parentLinks) {
        const existing = await ParentStudentModel.findOne({
          where: { parent_id: pl.parent_id, student_id: main_student_id },
          transaction,
        });
        if (!existing) {
          await pl.update({ student_id: main_student_id }, { transaction });
        }
      }

      // 9. Student coinlarini ko'chirish
      const secCoins = await StudentCoinsModel.findOne({
        where: { student_id: secondary_student_id },
        transaction,
      });
      if (secCoins) {
        const mainCoins = await StudentCoinsModel.findOne({
          where: { student_id: main_student_id },
          transaction,
        });
        if (mainCoins) {
          await mainCoins.update({
            coins: (mainCoins.coins || 0) + (secCoins.coins || 0),
            scores: (mainCoins.scores || 0) + (secCoins.scores || 0),
          }, { transaction });
        } else {
          await secCoins.update({ student_id: main_student_id }, { transaction });
        }
      }

      // 10. Device sessiyalarini ko'chirish
      await UserDeviceModel.update(
        { student_id: main_student_id },
        { where: { student_id: secondary_student_id, user_type: 'student' }, transaction },
      );

      // The lead they came from, and whoever invited them, now point at the account that stays.
      await this.sequelize.query(`UPDATE leads SET student_id = :m WHERE student_id = :s`, { replacements: { m: main_student_id, s: secondary_student_id }, transaction });
      await this.sequelize.query(`UPDATE referrals SET student_id = :m WHERE student_id = :s AND referrer_id <> :m`, { replacements: { m: main_student_id, s: secondary_student_id }, transaction });

      // 11. Qo'shiladigan studentni o'chirish
      await GroupStudentModel.destroy({ where: { student_id: secondary_student_id }, transaction });
      await AttendanceModel.destroy({ where: { student_id: secondary_student_id }, transaction });
      await StudentAnswerModel.destroy({ where: { student_id: secondary_student_id }, transaction });
      await ExerciseResultModel.destroy({ where: { student_id: secondary_student_id }, transaction });
      await VocabResultModel.destroy({ where: { student_id: secondary_student_id }, transaction });
      await UnitResultModel.destroy({ where: { student_id: secondary_student_id }, transaction });
      await PaymentModel.destroy({ where: { student_id: secondary_student_id }, transaction });
      await ParentStudentModel.destroy({ where: { student_id: secondary_student_id }, transaction });
      await StudentCoinsModel.destroy({ where: { student_id: secondary_student_id }, transaction });
      await UserDeviceModel.destroy({
        where: { student_id: secondary_student_id, user_type: 'student' },
        transaction,
      });

      await secondaryStudent.destroy({ transaction });
    });

    return {
      message: 'Studentlar muvaffaqiyatli birlashtirildi',
      main_student_id,
      secondary_student_id,
    };
  }
}