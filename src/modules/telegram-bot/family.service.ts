import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectConnection } from '@nestjs/sequelize';
import { randomInt } from 'crypto';
import { Sequelize } from 'sequelize-typescript';
import { discounted, referralDiscounts } from '../../common/referral-discount';
import { SqlService } from '../../common/sql-service';
import { BotManagerService } from './bot-manager.service';
import { parentPhoneSql } from '../../common/parent-phone';

const MONTHS = ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'];
const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const money = (n: number) => `${Math.round(n).toLocaleString('ru-RU').replace(/ /g, ' ')} so‘m`;
const name = (r: any) => [r.first_name, r.last_name].filter(Boolean).join(' ');
/** Nine digits of an Uzbek number, or '' when it is not one. */
export function phoneKey(raw: any): string {
  const d = String(raw ?? '').replace(/\D/g, '');
  const k = d.length === 12 && d.startsWith('998') ? d.slice(3) : d.length === 9 ? d : '';
  return k;
}
/**
 * Every chat that hears about a student: the family groups, and the private chats of the student
 * and of their parents who signed in to the bot.
 */
const LINKED = `(SELECT center_id, chat_id, student_id FROM telegram_family_links
  UNION SELECT c.center_id, c.chat_id, c.student_id FROM telegram_chats c
   WHERE c.is_active = true AND COALESCE(c.chat_type, 'private') = 'private' AND c.student_id IS NOT NULL
  UNION SELECT c.center_id, c.chat_id, ps.student_id FROM telegram_chats c JOIN parent_students ps ON ps.parent_id = c.parent_id
   WHERE c.is_active = true AND COALESCE(c.chat_type, 'private') = 'private' AND c.parent_id IS NOT NULL)`;

const dayLabel = (iso: string) => {
  const [, m, d] = iso.split('-').map(Number);
  return `${d}-${MONTHS[m - 1].toLowerCase()}`;
};

/**
 * The parents' Telegram group: the center's bot sits in a family chat, knows which children belong
 * to it, and tells the family about each child's attendance (with homework), payments received,
 * and the monthly fee at the start of every month.
 *
 * telegram_family_links: one row per (chat, child). telegram_family_sent remembers what was sent
 * about a lesson so a re-saved attendance only sends a correction when the mark changed.
 */
@Injectable()
export class FamilyService extends SqlService implements OnModuleInit {
  private readonly log = new Logger('TelegramFamily');

  constructor(
    @InjectConnection() db: Sequelize,
    private readonly bots: BotManagerService,
  ) {
    super(db);
  }

  async onModuleInit() {
    for (const sql of [
      `CREATE TABLE IF NOT EXISTS telegram_family_links (
        id SERIAL PRIMARY KEY, center_id INTEGER NOT NULL, chat_id BIGINT NOT NULL, chat_title VARCHAR(200),
        student_id BIGINT NOT NULL, parent_id BIGINT, via VARCHAR(12) NOT NULL DEFAULT 'student',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (center_id, chat_id, student_id))`,
      `CREATE INDEX IF NOT EXISTS telegram_family_links_student ON telegram_family_links (student_id)`,
      `CREATE TABLE IF NOT EXISTS telegram_family_sent (
        chat_id BIGINT NOT NULL, student_id BIGINT NOT NULL, kind VARCHAR(16) NOT NULL, ref VARCHAR(40) NOT NULL,
        state VARCHAR(40), sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (chat_id, student_id, kind, ref))`,
    ]) {
      try {
        await this.exec(sql);
      } catch (e: any) {
        this.log.error(`schema: ${e?.message || e}`);
      }
    }
  }

  /* --------------------------------------------------------- linking (bot) */

  private async childrenOf(centerId: number, chatId: number) {
    return this.q(
      `SELECT s.id, s.first_name, s.last_name, s.phone_number, l.via,
              (SELECT string_agg(g.name, ', ' ORDER BY g.name) FROM group_students gs JOIN groups g ON g.id = gs.group_id
                WHERE gs.student_id = s.id AND gs.left_date IS NULL AND gs.is_trial = false) AS groups,
              (SELECT string_agg(p.first_name || ' ' || COALESCE(p.phone_number, ''), ', ') FROM parent_students ps JOIN parents p ON p.id = ps.parent_id
                WHERE ps.student_id = s.id) AS parents
         FROM telegram_family_links l JOIN students s ON s.id = l.student_id
        WHERE l.center_id = :c AND l.chat_id = :chat ORDER BY l.created_at, s.first_name`,
      { c: centerId, chat: chatId },
    );
  }

  async children(centerId: number, chatId: number) {
    const rows = await this.childrenOf(centerId, chatId);
    return rows.map((r) => ({ id: Number(r.id), name: name(r), phone: r.phone_number, groups: r.groups || '', parents: r.parents || '' }));
  }

  private async link(centerId: number, chatId: number, title: string, studentId: number, parentId: number | null, via: string) {
    await this.exec(
      `INSERT INTO telegram_family_links (center_id, chat_id, chat_title, student_id, parent_id, via)
       VALUES (:c, :chat, :title, :s, :p, :via)
       ON CONFLICT (center_id, chat_id, student_id) DO UPDATE SET chat_title = EXCLUDED.chat_title, parent_id = COALESCE(EXCLUDED.parent_id, telegram_family_links.parent_id)`,
      { c: centerId, chat: chatId, title: String(title || '').slice(0, 200) || null, s: studentId, p: parentId, via },
    );
  }

  /**
   * A phone number typed in the chat. A parent's number links all their children at once; a child's
   * number needs the child's password next (the bot asks for it).
   */
  async lookup(centerId: number, body: any) {
    const chatId = Number(body?.chat_id);
    const key = phoneKey(body?.phone);
    if (!chatId) throw new BadRequestException('chat_id kerak');
    if (!key) return { found: false, reason: 'format' };
    const parent = await this.one(
      `SELECT id, first_name, last_name FROM parents WHERE center_id = :c AND ${parentPhoneSql()} ORDER BY id LIMIT 1`,
      { c: centerId, k: key },
    );
    if (parent) {
      const kids = await this.q(
        `SELECT s.id FROM parent_students ps JOIN students s ON s.id = ps.student_id WHERE ps.parent_id = :p AND s.center_id = :c`,
        { p: parent.id, c: centerId },
      );
      if (kids.length) {
        for (const k of kids) await this.link(centerId, chatId, body?.chat_title, Number(k.id), Number(parent.id), 'parent');
        return { found: true, kind: 'parent', parent: name(parent), children: await this.children(centerId, chatId) };
      }
    }
    const student = await this.one(
      `SELECT id, first_name FROM students WHERE center_id = :c AND RIGHT(regexp_replace(phone_number, '\\D', '', 'g'), 9) = :k ORDER BY "isActive" DESC, id LIMIT 1`,
      { c: centerId, k: key },
    );
    if (student) return { found: true, kind: 'student', need_password: true, first_name: student.first_name };
    return { found: false, reason: parent ? 'parent_without_children' : 'none' };
  }

  /** A child's number and password: the child joins the chat's list. */
  async linkChild(centerId: number, body: any) {
    const chatId = Number(body?.chat_id);
    const key = phoneKey(body?.phone);
    const password = String(body?.password ?? '').trim();
    if (!chatId || !key || !password) throw new BadRequestException('Raqam va parol kerak');
    const s = await this.one(
      `SELECT id, first_name, last_name, password FROM students WHERE center_id = :c AND RIGHT(regexp_replace(phone_number, '\\D', '', 'g'), 9) = :k ORDER BY "isActive" DESC, id LIMIT 1`,
      { c: centerId, k: key },
    );
    if (!s) return { success: false, reason: 'not_found' };
    const ok = await this.passwordMatches(password, String(s.password || ''));
    if (!ok) return { success: false, reason: 'wrong_password' };
    await this.link(centerId, chatId, body?.chat_title, Number(s.id), null, 'student');
    return { success: true, child: { id: Number(s.id), name: name(s) }, children: await this.children(centerId, chatId) };
  }

  async passwordMatches(given: string, stored: string) {
    if (!stored) return false;
    if (/^\$2[aby]\$/.test(stored)) {
      try {
        const bcrypt = await import('bcrypt');
        return bcrypt.compare(given, stored);
      } catch {
        return false;
      }
    }
    return given === stored;
  }

  private async assertLinked(centerId: number, chatId: number, studentId: number) {
    const ok = await this.one(`SELECT 1 AS ok FROM telegram_family_links WHERE center_id = :c AND chat_id = :chat AND student_id = :s`, { c: centerId, chat: chatId, s: studentId });
    if (!ok) throw new ForbiddenException('Bu farzand shu guruhga ulanmagan');
  }

  /**
   * A parent writes their own number onto a child's account (from the chat, for a child already
   * linked there). A new parent account gets a password the bot shows once, for the parents' app.
   */
  async attachParent(centerId: number, body: any) {
    const chatId = Number(body?.chat_id);
    const studentId = Number(body?.student_id);
    const key = phoneKey(body?.phone);
    if (!chatId || !studentId) throw new BadRequestException('Farzandni tanlang');
    if (!key) throw new BadRequestException('Telefon raqam noto‘g‘ri: 90 123 45 67');
    await this.assertLinked(centerId, chatId, studentId);
    const child = await this.one(`SELECT id, first_name, last_name FROM students WHERE id = :s AND center_id = :c`, { s: studentId, c: centerId });
    if (!child) throw new NotFoundException('O‘quvchi topilmadi');
    let parent = await this.one(
      `SELECT id, first_name FROM parents WHERE center_id = :c AND ${parentPhoneSql()} ORDER BY id LIMIT 1`,
      { c: centerId, k: key },
    );
    let password: string | null = null;
    if (!parent) {
      password = String(randomInt(100000, 1000000));
      const first = String(body?.first_name ?? '').trim().slice(0, 60) || 'Ota-ona';
      parent = await this.one(
        `INSERT INTO parents (first_name, last_name, phone_number, password, center_id, created_at, updated_at)
         VALUES (:first, :last, :tel, :pw, :c, NOW(), NOW()) RETURNING id, first_name`,
        { first, last: String(child.last_name || ''), tel: `+998${key}`, pw: password, c: centerId },
      );
    }
    const linked = await this.one(`SELECT 1 AS ok FROM parent_students WHERE parent_id = :p AND student_id = :s`, { p: parent!.id, s: studentId });
    if (!linked) {
      await this.exec(`INSERT INTO parent_students (parent_id, student_id, created_at) VALUES (:p, :s, NOW())`, { p: parent!.id, s: studentId });
    }
    await this.exec(`UPDATE telegram_family_links SET parent_id = :p WHERE center_id = :c AND chat_id = :chat AND student_id = :s`, { p: parent!.id, c: centerId, chat: chatId, s: studentId });
    return { success: true, already: !!linked, child: name(child), phone: `+998${key}`, password, children: await this.children(centerId, chatId) };
  }

  async unlink(centerId: number, body: any) {
    const chatId = Number(body?.chat_id);
    const studentId = Number(body?.student_id);
    await this.exec(`DELETE FROM telegram_family_links WHERE center_id = :c AND chat_id = :chat AND student_id = :s`, { c: centerId, chat: chatId, s: studentId });
    return { success: true, children: await this.children(centerId, chatId) };
  }

  /** The bot left or was removed from a chat. */
  async forgetChat(centerId: number, chatId: number) {
    await this.exec(`DELETE FROM telegram_family_links WHERE center_id = :c AND chat_id = :chat`, { c: centerId, chat: chatId });
    return { success: true };
  }

  /** Families linked in this center, for the admin's Telegram page. */
  async adminList(req: any) {
    const c = this.assertAdmin(req);
    const rows = await this.q(
      `SELECT l.chat_id, MAX(l.chat_title) AS title, MIN(l.created_at) AS since,
              json_agg(json_build_object('id', s.id, 'name', s.first_name || ' ' || COALESCE(s.last_name, '')) ORDER BY s.first_name) AS children
         FROM telegram_family_links l JOIN students s ON s.id = l.student_id
        WHERE l.center_id = :c GROUP BY l.chat_id ORDER BY MIN(l.created_at) DESC LIMIT 500`,
      { c },
    );
    return rows.map((r) => ({ chat_id: String(r.chat_id), title: r.title || '', since: r.since, children: r.children }));
  }

  /* ---------------------------------------------------------- notifications */

  private async chatsOf(studentIds: number[]) {
    if (!studentIds.length) return [] as { center_id: number; chat_id: string; student_id: number }[];
    return this.q<{ center_id: number; chat_id: string; student_id: number }>(
      `SELECT DISTINCT center_id, chat_id::text AS chat_id, student_id::int AS student_id FROM ${LINKED} l WHERE student_id IN (:ids)`,
      { ids: studentIds },
    );
  }

  private async send(centerId: number, chatId: string | number, text: string) {
    const ok = await this.bots.sendToChat(centerId, Number(chatId), text);
    return ok;
  }

  /** Same text to every family chat of a student (payments use this). */
  async toFamilies(centerId: number, studentId: number, text: string, skipChatId?: number | string | null) {
    try {
      const chats = (await this.chatsOf([studentId])).filter(
        (c) => Number(c.center_id) === Number(centerId) && !(skipChatId && String(skipChatId) === c.chat_id),
      );
      for (const c of chats) await this.send(centerId, c.chat_id, text);
      return chats.length;
    } catch (e: any) {
      this.log.warn(`toFamilies ${studentId}: ${e?.message || e}`);
      return 0;
    }
  }

  /** What homework a lesson carries, and how the child did on the group's previous one. */
  private async homeworkLines(lesson: any, studentId: number) {
    const out: string[] = [];
    const hw = await this.one(
      `SELECT title, to_char(due_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS due FROM hw_assignments WHERE lesson_id = :l ORDER BY id DESC LIMIT 1`,
      { l: lesson.id },
    ).catch(() => undefined);
    if (hw) out.push(`📝 Uy vazifasi: <b>${esc(hw.title)}</b>${hw.due ? ` (muddat: ${dayLabel(hw.due)})` : ''}`);
    else if (lesson.lms_unit_id) {
      const u = await this.one(`SELECT code, title FROM lms_units WHERE id = :u`, { u: lesson.lms_unit_id }).catch(() => undefined);
      if (u) out.push(`📝 Uy vazifasi: <b>${esc([u.code, u.title].filter(Boolean).join(' — '))}</b> (ilovada bajariladi)`);
    }
    // The group's previous homework and this child's result on it.
    const prev = await this.one(
      `SELECT a.id, a.title, sub.status, sub.grade FROM hw_assignments a
         LEFT JOIN hw_submissions sub ON sub.assignment_id = a.id AND sub.student_id = :s
        WHERE a.group_id = :g AND a.lesson_id <> :l AND a.created_at < (SELECT COALESCE(MAX(created_at), NOW()) FROM hw_assignments WHERE lesson_id = :l)
          AND COALESCE(a.due_at, a.created_at) <= NOW()
        ORDER BY a.created_at DESC LIMIT 1`,
      { s: studentId, g: lesson.group_id, l: lesson.id },
    ).catch(() => undefined);
    if (prev) {
      const st = !prev.status ? '❗ topshirilmagan' : prev.grade != null ? `✅ bajarilgan, baho: ${prev.grade}` : prev.status === 'reviewed' ? '✅ tekshirilgan' : '🕓 topshirilgan, tekshirilmoqda';
      out.push(`📒 Oldingi vazifa (${esc(prev.title)}): ${st}`);
    } else {
      const unit = await this.one(
        `SELECT l.lms_unit_id AS u, un.code, un.title FROM group_lessons l JOIN lms_units un ON un.id = l.lms_unit_id
          WHERE l.group_id = :g AND l.date < :d AND l.lms_unit_id IS NOT NULL ORDER BY l.date DESC LIMIT 1`,
        { g: lesson.group_id, d: lesson.date },
      ).catch(() => undefined);
      if (unit) {
        const r = await this.one(
          `SELECT COALESCE((SELECT SUM(t.q_count) FROM lms_tasks t JOIN lms_exercises e ON e.id = t.exercise_id WHERE e.unit_id = :u), 0)::int AS total,
                  (SELECT COUNT(*) FROM lms_answers a JOIN lms_tasks t ON t.id = a.task_id JOIN lms_exercises e ON e.id = t.exercise_id
                    WHERE e.unit_id = :u AND a.student_id = :s AND a.correct)::int AS ok`,
          { u: unit.u, s: studentId },
        ).catch(() => undefined);
        if (r && r.total > 0) {
          const pct = Math.min(100, Math.round((r.ok / r.total) * 100));
          out.push(`📒 Oldingi vazifa (${esc(unit.code || unit.title)}): ${pct > 0 ? `${pct}% bajarilgan` : '❗ bajarilmagan'}`);
        }
      }
    }
    return out;
  }

  /**
   * After a teacher saves a lesson's attendance: each linked family hears about its children in that
   * lesson. A second save sends nothing unless a mark changed (then a correction).
   */
  async attendanceSaved(lessonId: number) {
    try {
      const lesson = await this.one(
        `SELECT l.id, l.group_id, l.date, l.lms_unit_id, to_char(l.date AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS day,
                to_char(COALESCE(l.start_time, l.time), 'HH24:MI') AS time, l.day_type, g.name AS group_name, g.center_id
           FROM group_lessons l JOIN groups g ON g.id = l.group_id WHERE l.id = :id`,
        { id: lessonId },
      );
      if (!lesson || lesson.day_type === 'holiday') return;
      const marks = await this.q(
        `SELECT a.student_id::int AS student_id, a.is_present, a.reason, s.first_name, s.last_name
           FROM attendances a JOIN students s ON s.id = a.student_id WHERE a.lesson_id = :id`,
        { id: lessonId },
      );
      if (!marks.length) return;
      const chats = await this.chatsOf(marks.map((m) => Number(m.student_id)));
      if (!chats.length) return;
      const byChat = new Map<string, number[]>();
      for (const c of chats) {
        if (Number(c.center_id) !== Number(lesson.center_id)) continue;
        byChat.set(c.chat_id, [...(byChat.get(c.chat_id) || []), Number(c.student_id)]);
      }
      for (const [chatId, ids] of byChat) {
        const blocks: string[] = [];
        const sentStates: { sid: number; state: string }[] = [];
        let correction = false;
        for (const sid of ids) {
          const m = marks.find((x) => Number(x.student_id) === sid);
          if (!m) continue;
          const state = m.is_present ? 'present' : 'absent';
          const prev = await this.one(`SELECT state FROM telegram_family_sent WHERE chat_id = :chat AND student_id = :s AND kind = 'att' AND ref = :ref`, {
            chat: chatId,
            s: sid,
            ref: String(lessonId),
          });
          if (prev?.state === state) continue;
          if (prev) correction = true;
          const lines = [
            `👤 <b>${esc(name(m))}</b> — ${m.is_present ? '✅ darsda qatnashdi' : '❌ darsga kelmadi'}${!m.is_present && m.reason ? ` (${esc(m.reason)})` : ''}`,
            ...(await this.homeworkLines(lesson, sid)),
          ];
          blocks.push(lines.join('\n'));
          sentStates.push({ sid, state });
        }
        if (!blocks.length) continue;
        const head = `${correction ? '✏️ <b>Davomat tuzatildi</b>' : '📋 <b>Davomat</b>'} · ${dayLabel(lesson.day)}\n📚 ${esc(lesson.group_name)}${lesson.time ? ` · ${lesson.time}` : ''}`;
        // Remembered only once Telegram took it, so a failed send is retried on the next save.
        if (!(await this.send(Number(lesson.center_id), chatId, `${head}\n\n${blocks.join('\n\n')}`))) continue;
        for (const x of sentStates) {
          await this.exec(
            `INSERT INTO telegram_family_sent (chat_id, student_id, kind, ref, state) VALUES (:chat, :s, 'att', :ref, :st)
             ON CONFLICT (chat_id, student_id, kind, ref) DO UPDATE SET state = EXCLUDED.state, sent_at = NOW()`,
            { chat: chatId, s: x.sid, ref: String(lessonId), st: x.state },
          );
        }
      }
    } catch (e: any) {
      this.log.warn(`attendance ${lessonId}: ${e?.message || e}`);
    }
  }

  /** New homework on a lesson: families of the group's children hear about it. */
  async homeworkAssigned(assignmentId: number) {
    try {
      const a = await this.one(
        `SELECT a.id, a.title, a.body, a.group_id, a.center_id, to_char(a.due_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD') AS due, g.name AS group_name
           FROM hw_assignments a JOIN groups g ON g.id = a.group_id WHERE a.id = :id`,
        { id: assignmentId },
      );
      if (!a) return;
      const kids = await this.q(
        `SELECT s.id::int AS id, s.first_name, s.last_name FROM group_students gs JOIN students s ON s.id = gs.student_id
          WHERE gs.group_id = :g AND gs.left_date IS NULL AND gs.is_trial = false`,
        { g: a.group_id },
      );
      const chats = (await this.chatsOf(kids.map((k) => k.id))).filter((c) => Number(c.center_id) === Number(a.center_id));
      const byChat = new Map<string, number[]>();
      for (const c of chats) byChat.set(c.chat_id, [...(byChat.get(c.chat_id) || []), Number(c.student_id)]);
      for (const [chatId, ids] of byChat) {
        const fresh: number[] = [];
        for (const sid of ids) {
          const seen = await this.one(`SELECT 1 AS ok FROM telegram_family_sent WHERE chat_id = :chat AND student_id = :s AND kind = 'hw' AND ref = :ref`, { chat: chatId, s: sid, ref: String(a.id) });
          if (seen) continue;
          fresh.push(sid);
        }
        if (!fresh.length) continue;
        const who = kids.filter((k) => fresh.includes(k.id)).map((k) => esc(name(k))).join(', ');
        const body = String(a.body || '').trim();
        const ok = await this.send(
          Number(a.center_id),
          chatId,
          `📝 <b>Yangi uy vazifasi</b>\n📚 ${esc(a.group_name)} · ${who}\n\n<b>${esc(a.title)}</b>${body ? `\n${esc(body.slice(0, 400))}${body.length > 400 ? '…' : ''}` : ''}${a.due ? `\n\n⏰ Muddat: ${dayLabel(a.due)}` : ''}`,
        );
        if (!ok) continue;
        for (const sid of fresh) {
          await this.exec(`INSERT INTO telegram_family_sent (chat_id, student_id, kind, ref) VALUES (:chat, :s, 'hw', :ref) ON CONFLICT DO NOTHING`, { chat: chatId, s: sid, ref: String(a.id) });
        }
      }
    } catch (e: any) {
      this.log.warn(`homework ${assignmentId}: ${e?.message || e}`);
    }
  }

  /** The month's fee for each linked child, on the 1st at 09:00 Tashkent. */
  @Cron('0 9 1 * *', { timeZone: 'Asia/Tashkent' })
  async monthlyReminders() {
    await this.sendMonthly();
  }

  /** Sends (or, with a center, re-sends for that center) the monthly fee reminder. Returns chats reached. */
  async sendMonthly(centerId?: number) {
    const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Tashkent' }));
    const month = now.getMonth() + 1;
    const year = now.getFullYear();
    const ref = `${year}-${String(month).padStart(2, '0')}`;
    let reached = 0;
    try {
      const rows = await this.q(
        `SELECT l.center_id, l.chat_id::text AS chat_id, s.id::int AS student_id, s.first_name, s.last_name,
                g.id AS group_id, g.name AS group_name, COALESCE(gs.custom_price, g.monthly_price, 0)::float AS price,
                COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.student_id = s.id AND p.group_id = g.id AND p.month = :m AND p.year = :y AND p.status IN ('paid', 'partial')), 0)::float AS paid
           FROM (SELECT DISTINCT center_id, chat_id, student_id FROM ${LINKED} x) l
           JOIN students s ON s.id = l.student_id
           JOIN group_students gs ON gs.student_id = s.id AND gs.left_date IS NULL AND gs.is_trial = false
           JOIN groups g ON g.id = gs.group_id AND g.closed_at IS NULL
          WHERE ${centerId ? 'l.center_id = :c' : 'TRUE'}
          ORDER BY l.chat_id, s.first_name, g.name`,
        { m: month, y: year, c: centerId || 0 },
      );
      const referral = await referralDiscounts(this.db, { month, year });
      const byChat = new Map<string, { center: number; rows: any[] }>();
      for (const r of rows) {
        r.pct = referral.get(`${r.student_id}-${month}-${year}`) || 0;
        r.price = discounted(r.price, r.pct);
        const e = byChat.get(r.chat_id) || { center: Number(r.center_id), rows: [] };
        e.rows.push(r);
        byChat.set(r.chat_id, e);
      }
      for (const [chatId, { center, rows: list }] of byChat) {
        const seen = await this.one(`SELECT 1 AS ok FROM telegram_family_sent WHERE chat_id = :chat AND student_id = 0 AND kind = 'month' AND ref = :ref`, { chat: chatId, ref });
        if (seen && !centerId) continue;
        let due = 0;
        const lines = list.map((r) => {
          const left = Math.max(0, r.price - r.paid);
          due += left;
          return `👤 <b>${esc(name(r))}</b> — ${esc(r.group_name)}\n   ${r.price || r.pct ? money(r.price) : 'narx belgilanmagan'}${r.pct ? ` (referal skidkasi −${r.pct}%)` : ''}${left === 0 && (r.price || r.pct) ? ' · ✅ to‘langan' : r.paid ? ` · to‘langan ${money(r.paid)}, qoldi ${money(left)}` : ''}`;
        });
        const text =
          `🗓 <b>${MONTHS[month - 1]} oyi to‘lovi</b>\n\n${lines.join('\n\n')}\n\n` +
          (due > 0 ? `💰 Jami to‘lanadigan: <b>${money(due)}</b>\nIltimos, to‘lovni oy boshida amalga oshiring. To‘lov qabul qilinganda shu yerga xabar keladi.` : '✅ Bu oy uchun hammasi to‘langan. Rahmat!');
        if (await this.send(center, chatId, text)) {
          reached++;
          await this.exec(
            `INSERT INTO telegram_family_sent (chat_id, student_id, kind, ref) VALUES (:chat, 0, 'month', :ref) ON CONFLICT (chat_id, student_id, kind, ref) DO UPDATE SET sent_at = NOW()`,
            { chat: chatId, ref },
          );
        }
      }
    } catch (e: any) {
      this.log.error(`monthly reminders: ${e?.message || e}`);
    }
    return { reached, month: ref };
  }
}
