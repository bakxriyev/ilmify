import { Injectable, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/sequelize';
import { Sequelize } from 'sequelize-typescript';
import { SqlService } from '../../common/sql-service';
import { ReferralService } from '../referrals/referral.service';

/** The last nine digits: phones are stored in several shapes. */
export const DIGITS9 = (col: string) => `RIGHT(regexp_replace(COALESCE(${col}, ''), '\\D', '', 'g'), 9)`;
export const SAME_NAME = (a: string, b: string) => `LOWER(TRIM(${a}.first_name)) = LOWER(TRIM(${b}.first_name))`;

/**
 * One road from a lead to a student. A lead's stage is never a word somebody typed: a trial lesson
 * makes it "trial_registered", a place in a group makes it "enrolled", a refused trial sends it back
 * to "interested". Whoever books, accepts, refuses or adds (leads, intake, groups, the teacher's
 * journal) calls `moved`, and the leads and the inviter's reward follow from the same rows.
 */
@Injectable()
export class LeadFlowService extends SqlService {
  private readonly log = new Logger('LeadFlow');

  constructor(@InjectConnection() db: Sequelize, private readonly referrals: ReferralService) {
    super(db);
  }

  /**
   * The leads a student came from: tied to them already, or the same phone and name, or the same
   * phone alone when nobody else has it and the student was in no group before the lead came.
   */
  private static readonly LEADS_OF = `
    l.center_id = :c AND s.center_id = :c AND s.id IN (:ids) AND l.status <> 'archived' AND (
      l.student_id = s.id
      OR (l.student_id IS NULL AND LENGTH(${DIGITS9('l.phone_number')}) = 9 AND ${DIGITS9('l.phone_number')} = ${DIGITS9('s.phone_number')} AND (
        ${SAME_NAME('l', 's')}
        OR (NOT EXISTS (SELECT 1 FROM students o WHERE o.center_id = :c AND o.id <> s.id AND ${DIGITS9('o.phone_number')} = ${DIGITS9('s.phone_number')})
            AND NOT EXISTS (SELECT 1 FROM group_students b WHERE b.student_id = s.id AND b.joined_date < l.created_at - INTERVAL '1 day')))))`;

  /**
   * After a trial or a membership of these students changed. `joined`: they were just put into a
   * group. Never throws: the change itself must not fail with it.
   */
  async moved(center: unknown, students: (number | string)[], joined = false) {
    const c = Number(center) || 0;
    const ids = [...new Set(students.map(Number).filter(Boolean))];
    if (!c || !ids.length) return;
    try {
      await this.db.transaction(async (t) => {
        // A trial closed by a removal from the group counts as refused; one that became a membership, as accepted.
        await this.exec(
          `UPDATE group_students gs SET trial_decided_at = NOW(),
                  trial_status = CASE WHEN NOT COALESCE(gs.is_trial, FALSE) THEN 'accepted'
                                      WHEN EXISTS (SELECT 1 FROM group_students n WHERE n.student_id = gs.student_id AND n.id <> gs.id AND n.is_trial AND n.left_date IS NULL) THEN 'cancelled'
                                      ELSE 'rejected' END,
                  trial_note = CASE WHEN gs.is_trial THEN COALESCE(gs.trial_note, 'Guruhdan olib tashlandi') END
             FROM groups g
            WHERE g.id = gs.group_id AND g.center_id = :c AND gs.student_id IN (:ids)
              AND ((gs.is_trial AND gs.left_date IS NOT NULL AND COALESCE(gs.trial_status, 'pending') = 'pending')
                OR (NOT COALESCE(gs.is_trial, FALSE) AND gs.trial_status = 'pending'))`,
          { c, ids },
          t,
        );
        if (joined) {
          await this.exec(`UPDATE leads l SET status = 'enrolled', student_id = s.id, "updatedAt" = NOW() FROM students s WHERE ${LeadFlowService.LEADS_OF} AND (l.status <> 'enrolled' OR l.student_id IS NULL)`, { c, ids }, t);
        }
        // Waiting for the trial lesson: the lead stands there too, with its group.
        await this.exec(
          `UPDATE leads l SET status = 'trial_registered', trial_group_id = p.group_id, student_id = s.id, "updatedAt" = NOW()
             FROM students s JOIN LATERAL (
               SELECT gs.group_id FROM group_students gs JOIN groups g ON g.id = gs.group_id AND g.center_id = :c
                WHERE gs.student_id = s.id AND gs.is_trial AND gs.left_date IS NULL ORDER BY gs.id DESC LIMIT 1) p ON TRUE
            WHERE ${LeadFlowService.LEADS_OF}
              AND NOT (l.status = 'enrolled' AND EXISTS (SELECT 1 FROM group_students m WHERE m.student_id = s.id AND NOT COALESCE(m.is_trial, FALSE) AND m.left_date IS NULL))
              AND (l.status <> 'trial_registered' OR l.trial_group_id IS DISTINCT FROM p.group_id OR l.student_id IS NULL)`,
          { c, ids },
          t,
        );
        // The trial is over: a member of that group is a student; otherwise the lead is open again, with the teacher's words.
        await this.exec(
          `UPDATE leads l SET "updatedAt" = NOW(), student_id = s.id,
                  status = CASE WHEN member.ok THEN 'enrolled'::enum_leads_status ELSE 'interested'::enum_leads_status END,
                  notes = CASE WHEN NOT member.ok AND last.trial_status = 'rejected' AND COALESCE(last.trial_note, '') <> ''
                                AND POSITION(last.trial_note IN COALESCE(l.notes, '')) = 0
                               THEN CONCAT_WS(E'\\n', NULLIF(l.notes, ''), 'Sinov darsi (' || last.name || '): ' || last.trial_note) ELSE l.notes END
             FROM students s
             JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM group_students m JOIN groups g ON g.id = m.group_id AND g.center_id = :c
                            WHERE m.student_id = s.id AND NOT COALESCE(m.is_trial, FALSE) AND m.left_date IS NULL AND m.trial_status = 'accepted') AS ok) member ON TRUE
             LEFT JOIN LATERAL (SELECT x.trial_status, x.trial_note, g.name FROM group_students x JOIN groups g ON g.id = x.group_id
                            WHERE x.student_id = s.id AND x.trial_status IS NOT NULL ORDER BY x.trial_decided_at DESC NULLS LAST, x.id DESC LIMIT 1) last ON TRUE
            WHERE ${LeadFlowService.LEADS_OF} AND l.status = 'trial_registered' AND l.student_id = s.id
              AND NOT EXISTS (SELECT 1 FROM group_students p WHERE p.student_id = s.id AND p.is_trial AND p.left_date IS NULL)`,
          { c, ids },
          t,
        );
      });
    } catch (e: any) {
      this.log.error(`moved ${c} ${ids.join(',')}: ${e?.message || e}`);
    }
    this.referrals.touch(c);
  }

  /** A row that was a trial (open or refused) becomes an ordinary place in the group. */
  async toMember(relationId: number | string, transaction?: any) {
    await this.exec(
      `UPDATE group_students SET is_trial = FALSE, left_date = NULL,
              trial_status = CASE WHEN is_trial OR trial_status IS NOT NULL THEN 'accepted' END,
              trial_decided_at = CASE WHEN is_trial THEN NOW() ELSE trial_decided_at END,
              trial_note = NULL
        WHERE id = :id`,
      { id: relationId },
      transaction,
    );
  }

  /** An old row of the group becomes a waiting trial again. */
  async toTrial(relationId: number | string, transaction?: any) {
    await this.exec(
      `UPDATE group_students SET is_trial = TRUE, left_date = NULL, trial_status = 'pending', trial_note = NULL, trial_decided_at = NULL, trial_decided_by = NULL WHERE id = :id`,
      { id: relationId },
      transaction,
    );
  }

  /** What a lead's person has now: the open or last trial, and the group they study in. */
  async standing(center: number, students: (number | string)[]) {
    const ids = [...new Set(students.map(Number).filter(Boolean))];
    const out = new Map<number, { trial: any; group: { id: number; name: string } | null }>();
    if (!center || !ids.length) return out;
    const rows = await this.q(
      `SELECT gs.id::int AS id, gs.student_id::int AS student_id, g.id::int AS group_id, g.name, COALESCE(gs.is_trial, FALSE) AS is_trial, gs.left_date IS NULL AS open,
              COALESCE(gs.trial_status, CASE WHEN gs.is_trial AND gs.left_date IS NULL THEN 'pending' END) AS status, gs.trial_note AS note,
              to_char(gs.joined_date AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS date
         FROM group_students gs JOIN groups g ON g.id = gs.group_id AND g.center_id = :c
        WHERE gs.student_id IN (:ids) ORDER BY gs.id`,
      { c: center, ids },
    );
    for (const id of ids) {
      const mine = rows.filter((r) => r.student_id === id);
      const trials = mine.filter((r) => r.status);
      const t = trials.filter((r) => r.is_trial && r.open).pop() || trials.pop();
      const m = mine.filter((r) => r.open && !r.is_trial).pop();
      out.set(id, {
        trial: t ? { id: t.id, status: t.status, group_id: t.group_id, group: t.name, date: t.date, note: t.note || '' } : null,
        group: m ? { id: m.group_id, name: m.name } : null,
      });
    }
    return out;
  }
}
