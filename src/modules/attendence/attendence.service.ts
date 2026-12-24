import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { FamilyService } from '../telegram-bot/family.service';
import { BotRuntimeService } from '../telegram-bot/bot-runtime.service';
import { AttendanceNoticeService, MarkChange } from './attendance-notice.service';
import { InjectModel } from '@nestjs/sequelize';
import { AttendanceModel } from './model/attendence.entity';
import { GroupLessonModel } from '../group-lesson/entities/group-lesson.entity';
import { StudentModel } from '../students/model/student.entity';
import { GroupModel } from '../groups/model/group.entity';
import { GroupStudentModel } from '../group_student_model';
import { Op, QueryTypes } from 'sequelize';
import { MarkLessonAttendanceDto } from './dto/mark-attendance.dto';
import { scopedBranchId } from '../../common/tenant-context';
import { localDateStr } from '../../common/time';

@Injectable()
export class AttendanceService {
  constructor(
    @InjectModel(AttendanceModel)
    private attendanceRepo: typeof AttendanceModel,

    @InjectModel(GroupLessonModel)
    private lessonRepo: typeof GroupLessonModel,

    @InjectModel(StudentModel)
    private studentRepo: typeof StudentModel,

    @InjectModel(GroupModel)
    private groupRepo: typeof GroupModel,

    @InjectModel(GroupStudentModel)
    private groupStudentRepo: typeof GroupStudentModel,
  
    @Optional() private readonly family?: FamilyService,
    @Optional() private readonly tgBot?: BotRuntimeService,
    @Optional() private readonly notice?: AttendanceNoticeService,
  ) {}

  private normalizeDate(date: string) {
    const d = new Date(date);
    d.setUTCHours(0, 0, 0, 0);
    return d;
  }

  /*
  BUGUNGI HOLAT: markazdagi barcha guruhlar uchun bitta so'rov.
  Faqat shu kuni darsi bor guruhlar qaytadi; qolganlari "no_lessons".
  Mantiq eski frontend hisobi bilan bir xil: shu kungi darslar bo'yicha davomat
  yozuvlari soni guruhning (probniy bo'lmagan) studentlari soni bilan solishtiriladi.
  */
  async todayStatus(date: string, center_id?: number) {
    const start = this.normalizeDate(date || localDateStr());
    if (isNaN(start.getTime())) throw new BadRequestException("Sana noto'g'ri");
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    const branch = scopedBranchId() ?? null;

    const rows: Array<{ group_id: string; students: string; marked: string }> =
      await this.groupRepo.sequelize!.query(
        `
        SELECT g.id AS group_id,
               (SELECT COUNT(*) FROM group_students gs
                 WHERE gs.group_id = g.id AND gs.is_trial = false AND gs.left_date IS NULL) AS students,
               (SELECT COUNT(*) FROM attendances a
                 WHERE a.lesson_id IN (
                   SELECT l.id FROM group_lessons l
                    WHERE l.group_id = g.id AND l.date >= :start AND l.date < :end
                 )) AS marked
          FROM groups g
         WHERE (CAST(:center AS BIGINT) IS NULL OR g.center_id = CAST(:center AS BIGINT))
           AND (CAST(:branch AS BIGINT) IS NULL OR g.branch_id = CAST(:branch AS BIGINT))
           AND EXISTS (
             SELECT 1 FROM group_lessons l
              WHERE l.group_id = g.id AND l.date >= :start AND l.date < :end AND l.day_type <> 'holiday'
           )
        `,
        {
          replacements: { start, end, center: center_id || null, branch },
          type: QueryTypes.SELECT,
        },
      );

    const status: Record<string, 'marked' | 'partial' | 'unmarked'> = {};
    for (const r of rows) {
      const students = Number(r.students) || 0;
      const marked = Number(r.marked) || 0;
      status[String(r.group_id)] =
        marked === 0 ? 'unmarked' : students > 0 && marked < students ? 'partial' : 'marked';
    }
    return status;
  }

  /*
  LESSON ATTENDANCE YOZISHdsdsdsdsds
  */
  async markLessonAttendance(dto: MarkLessonAttendanceDto) {
    const lesson = await this.lessonRepo.findByPk(dto.lesson_id);

    if (!lesson) {
      throw new NotFoundException('Lesson topilmadi');
    }

    const group = await this.groupRepo.findByPk(lesson.group_id);
    if (!group) {
      throw new NotFoundException('Group topilmadi');
    }

    const result = [];
    const changes: MarkChange[] = [];

    for (const item of dto.attendance) {
      const student = await this.studentRepo.findByPk(item.student_id);

      if (!student) {
        throw new NotFoundException(`Student topilmadi ${item.student_id}`);
      }

      const existing = await this.attendanceRepo.findOne({
        where: {
          lesson_id: dto.lesson_id,
          student_id: item.student_id,
        },
      });

      const mark = { student_id: Number(item.student_id), is_present: !!item.is_present, reason: item.reason };
      if (existing) {
        if (existing.is_present !== mark.is_present) changes.push({ ...mark, corrected: true });
        await existing.update({
          is_present: item.is_present,
          reason: item.reason,
        });
        result.push(existing);
        continue;
      }

      const attendance = await this.attendanceRepo.create({
        group_id: lesson.group_id,
        lesson_id: dto.lesson_id,
        student_id: item.student_id,
        date: lesson.date,
        is_present: item.is_present,
        reason: item.reason,
      });

      result.push(attendance);
      changes.push({ ...mark, corrected: false });
    }

    // Families in the parents' Telegram group hear about their children (never blocks the save).
    void this.family?.attendanceSaved(Number(dto.lesson_id));
    void this.tgBot?.classAttendance(Number(dto.lesson_id));
    void this.notice?.marked(Number(dto.lesson_id), changes);
    return result;
  }

  /*
  GURUH + SANA ATTENDANCE (FIX)
  */
  async getGroupAttendance(group_id: number, date: string) {
    const group = await this.groupRepo.findByPk(group_id);

    if (!group) {
      throw new NotFoundException('Group topilmadi');
    }

    const normalizedDate = this.normalizeDate(date);

    const lessons = await this.lessonRepo.findAll({
      where: {
        group_id,
        date: {
          [Op.gte]: normalizedDate,
          [Op.lt]: new Date(
            normalizedDate.getTime() + 24 * 60 * 60 * 1000,
          ),
        },
      },
    });

    if (!lessons.length) {
      return [];
    }

    const lessonIds = lessons.map((l) => l.id);

    return this.attendanceRepo.findAll({
      where: {
        lesson_id: lessonIds,
      },
      include: [StudentModel],
      order: [['student_id', 'ASC']],
    });
  }

  /*
  OYLIK DAVOMAT GRID (barcha studentlar + barcha darslar)
  */
  async monthlyGrid(group_id: number, year: number, month: number) {
    const group = await this.groupRepo.findByPk(group_id);
    if (!group) {
      throw new NotFoundException('Group topilmadi');
    }

    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 1));

    const lessons = await this.lessonRepo.findAll({
      where: {
        group_id,
        date: { [Op.gte]: start, [Op.lt]: end },
      },
      order: [['date', 'ASC']],
      attributes: ['id', 'date', 'start_time', 'end_time'],
    });

    if (!lessons.length) {
      return { lessons: [], attendance: [], student_join_dates: {} };
    }

    const lessonIds = lessons.map((l) => l.id);

    // Faqat guruhdagi aktiv studentlarni olish (left_date = null)
    let activeStudentIds: number[] = [];
    try {
      const activeGroupStudents = await this.groupStudentRepo.findAll({
        where: { group_id, left_date: null },
        attributes: ['student_id', 'joined_date'],
      });
      activeStudentIds = activeGroupStudents.map(gs => Number(gs.student_id));
    } catch {}

    const attendance = await this.attendanceRepo.findAll({
      where: { lesson_id: lessonIds },
      attributes: ['id', 'lesson_id', 'student_id', 'is_present', 'reason'],
    });

    // Get student join dates for the group (faqat aktiv studentlar)
    let studentJoinDates: Record<number, string> = {};
    try {
      const groupStudents = await this.groupStudentRepo.findAll({
        where: { group_id, left_date: null },
        attributes: ['student_id', 'joined_date'],
      });
      for (const gs of groupStudents) {
        studentJoinDates[Number(gs.student_id)] = gs.joined_date ? localDateStr(new Date(gs.joined_date)) : '';
      }
    } catch {}

    const map: Record<number, Record<number, { is_present: boolean; reason?: string }>> = {};
    for (const a of attendance) {
      // Faqat aktiv studentlarning attendance'larini qo'shish
      if (activeStudentIds.length > 0 && !activeStudentIds.includes(Number(a.student_id))) continue;
      if (!map[a.lesson_id]) map[a.lesson_id] = {};
      map[a.lesson_id][a.student_id] = { is_present: a.is_present, reason: a.reason || undefined };
    }

    return {
      lessons: lessons.map(l => ({
        id: l.id,
        date: l.date,
        start_time: l.start_time,
        end_time: l.end_time,
      })),
      attendance: map,
      student_join_dates: studentJoinDates,
    };
  }

  /*
  ATTENDANCELARNI TOZALASH
  center_id bo'yicha (barcha guruhlar) yoki center_id + group_id bo'yicha
  */
  async clearAttendances(centerId: number, groupId?: number) {
    const whereGroup: any = { center_id: centerId };
    if (groupId) {
      whereGroup.id = groupId;
    }
    const groups = await this.groupRepo.findAll({ where: whereGroup });
    if (!groups.length) {
      return { deleted: 0 };
    }
    const groupIds = groups.map(g => g.id);
    const deleted = await this.attendanceRepo.destroy({
      where: { group_id: groupIds },
    });
    return { deleted };
  }

  /*
  OYLIK STATISTIKA
  */
  async monthlyStats(group_id: number, year: number, month: number) {
    const group = await this.groupRepo.findByPk(group_id);

    if (!group) {
      throw new NotFoundException('Group topilmadi');
    }

    const start = new Date(Date.UTC(year, month - 1, 1));
    const end = new Date(Date.UTC(year, month, 1));

    const lessons = await this.lessonRepo.findAll({
      where: {
        group_id,
        date: {
          [Op.gte]: start,
          [Op.lt]: end,
        },
      },
    });

    const lessonIds = lessons.map((l) => l.id);

    const attendances = await this.attendanceRepo.findAll({
      where: {
        lesson_id: lessonIds,
      },
    });

    const total = attendances.length;
    const present = attendances.filter((a) => a.is_present).length;
    const absent = attendances.filter((a) => !a.is_present).length;

    return {
      lessons: lessons.length,
      totalAttendance: total,
      present,
      absent,
      presentPercent: total ? ((present / total) * 100).toFixed(2) : 0,
      absentPercent: total ? ((absent / total) * 100).toFixed(2) : 0,
    };
  }
}