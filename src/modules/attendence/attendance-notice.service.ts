import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService } from '../../common/sql-service';
import { NoticeService } from '../push/notice.service';

const MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
const name = (r: any) => [r.first_name, r.last_name].filter((x) => x && x !== '-').join(' ');

export interface MarkChange { student_id: number; is_present: boolean; reason?: string | null; corrected: boolean }

/** Tells a student and their parents, in the app and on the phone, what was marked for a lesson. */
@Injectable()
export class AttendanceNoticeService extends SqlService {
  private readonly log = new Logger('AttendanceNotice');

  constructor(@InjectConnection() db: Sequelize, private readonly notices: NoticeService) {
    super(db);
  }

  async marked(lessonId: number, changes: MarkChange[]) {
    if (!changes.length) return;
    try {
      // Filling in an old journal is bookkeeping, not news.
      const l = await this.one(
        `SELECT to_char(l.date AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day, to_char(COALESCE(l.start_time, l.time), 'HH24:MI') AS time, g.name AS group_name, g.center_id::int AS c
           FROM group_lessons l JOIN groups g ON g.id = l.group_id WHERE l.id = :id AND COALESCE(l.day_type, '') <> 'holiday' AND l.date > NOW() - INTERVAL '8 days'`,
        { id: lessonId },
      );
      if (!l) return;
      const ids = changes.map((x) => x.student_id);
      const [students, parents] = await Promise.all([
        this.q(`SELECT id::int AS id, first_name, last_name FROM students WHERE id IN (:ids)`, { ids }),
        this.q(`SELECT DISTINCT parent_id::int AS p, student_id::int AS s FROM parent_students WHERE student_id IN (:ids)`, { ids }),
      ]);
      const who = new Map(students.map((s) => [s.id, name(s)]));
      const lesson = `${l.group_name}, ${Number(l.day.slice(8))}-${MONTHS[Number(l.day.slice(5, 7)) - 1]}${l.time ? `, ${l.time}` : ''}.`;
      const line = (x: MarkChange) => `${lesson}${!x.is_present && x.reason ? ` Sababi: ${x.reason}.` : ''}`;
      const head = (x: MarkChange, done: string) => (x.corrected ? `Davomat tuzatildi: ${done}` : done);
      await this.notices.send(
        'student',
        l.c,
        changes.filter((x) => who.has(x.student_id)).map((x) => ({ id: x.student_id, title: head(x, x.is_present ? 'siz darsda qatnashdingiz' : 'siz darsga kelmadingiz').replace(/^s/, 'S'), text: line(x) })),
        '/attendance',
      );
      await this.notices.send(
        'parent',
        l.c,
        parents.flatMap((r) => {
          const x = changes.find((y) => y.student_id === r.s);
          return x && who.has(r.s) ? [{ id: r.p, title: head(x, `${who.get(r.s)} ${x.is_present ? 'darsda qatnashdi' : 'darsga kelmadi'}`), text: line(x) }] : [];
        }),
        '/attendance',
      );
    } catch (e: any) {
      this.log.warn(`lesson ${lessonId}: ${e?.message || e}`);
    }
  }
}
