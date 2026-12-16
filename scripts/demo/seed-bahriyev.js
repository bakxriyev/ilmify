#!/usr/bin/env node
/*
 * Demo center "Bahriyev Learning Center": admins, 10 teachers (5 main + 5 support), 5 rooms,
 * 5 groups of different levels (odd / even / every-day schedules), 14-20 students each with a parent,
 * lesson days linked to LMS units 1A, 1B, ..., past attendance, monthly payments of 600 000,
 * homework answers and coins, a coin shop, and a CD mock test with bookings on coming dates.
 *
 * Run from the backend folder (reads DB_* from .env):
 *   node scripts/demo/seed-bahriyev.js            create (or re-create) the demo center
 *   node scripts/demo/seed-bahriyev.js --remove   delete the demo center and everything in it
 *
 * Re-running deletes the previous demo center first, so it is safe to run again.
 * Phone numbers are fake (+998 00 9...): no real person gets an SMS or a Telegram message.
 * Logins are written to scripts/demo/bahriyev-logins.csv (git-ignored).
 */
require('dotenv/config');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const bcrypt = require('bcrypt');
const { questionKeys } = require('../../dist/src/modules/lms/grader');
const { UNITS, OUTLINE } = require('./bahriyev-content');

const CENTER_NAME = 'Bahriyev Learning Center';
const START = '2026-11-16'; // a Monday: week 1 = unit 1A, week 2 = 1B, ...
const COURSE_WEEKS = 13; // about three months of lessons
const PRICE = 600000;
const TZ = 'Asia/Tashkent';

/* ---------------------------------------------------------------- helpers */

let seed = 20261212;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = (a) => a[Math.floor(rnd() * a.length)];
const chance = (p) => rnd() < p;
const between = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const pin = () => String(between(100000, 999999));

/** Today's date in Tashkent as YYYY-MM-DD. */
const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 = Sunday
/** A moment on a Tashkent calendar day (UTC+5, no DST). */
const at = (iso, hh, mm = 0) => new Date(Date.UTC(...iso.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))), hh - 5, mm));

const MAIN = [
  ['Dilshod', 'Nazarov'], ['Madina', 'Yusupova'], ['Jasur', 'Aliyev'], ['Nodira', 'Rahimova'], ['Sherzod', 'Karimov'],
];
const SUPPORT = [
  ['Zarina', 'Toshpulatova'], ['Bobur', 'Ismoilov'], ['Kamola', 'Ergasheva'], ['Otabek', 'Saidov'], ['Sevara', 'Abdullayeva'],
];
const BOYS = ['Aziz', 'Bekzod', 'Javohir', 'Sardor', 'Jamshid', 'Shohruh', 'Doniyor', 'Asadbek', 'Ulug‘bek', 'Islom', 'Muhammadali', 'Abdulloh', 'Firdavs', 'Temur', 'Behruz', 'Ozodbek', 'Diyorbek', 'Sanjar', 'Nurbek', 'Komil'];
const GIRLS = ['Malika', 'Madina', 'Sevinch', 'Shahzoda', 'Mohinur', 'Dilnoza', 'Gulnoza', 'Zilola', 'Nilufar', 'Rayhona', 'Mubina', 'Sabina', 'Laylo', 'Munisa', 'Charos', 'Ruxshona', 'Asal', 'Durdona', 'Feruza', 'Kamila'];
const SURNAMES = ['Abdullayev', 'Karimov', 'Rahimov', 'Tursunov', 'Yusupov', 'Ismoilov', 'Ergashev', 'Qodirov', 'Saidov', 'Nazarov', 'Mirzayev', 'Hasanov', 'Xolmatov', 'Sobirov', 'Umarov', 'Normatov', 'Jo‘rayev', 'Aliyev', 'Bakirov', 'Sultonov'];
const fem = (s) => (s.endsWith('ov') || s.endsWith('ev') ? `${s}a` : s);

const ROOMS = [['101-xona', 16], ['102-xona', 20], ['103-xona', 20], ['201-xona', 18], ['IELTS zali', 24]];
const GROUPS = [
  { name: 'Beginner 1', level: 1, parity: 'odd', weekdays: null, start: '09:00', end: '10:30', size: 16, ageFrom: 10, ageTo: 14 },
  { name: 'Elementary 1', level: 2, parity: 'even', weekdays: null, start: '11:00', end: '12:30', size: 18, ageFrom: 12, ageTo: 16 },
  { name: 'Pre-Intermediate 1', level: 3, parity: 'odd', weekdays: null, start: '14:00', end: '15:30', size: 20, ageFrom: 14, ageTo: 18 },
  { name: 'Intermediate 1', level: 4, parity: 'even', weekdays: null, start: '16:00', end: '17:30', size: 15, ageFrom: 15, ageTo: 20 },
  { name: 'IELTS 1', level: 7, parity: 'everyday', weekdays: 'mon-fri', start: '18:00', end: '19:30', size: 14, ageFrom: 17, ageTo: 25 },
];
const DAYS = { odd: [1, 3, 5], even: [2, 4, 6], 'mon-fri': [1, 2, 3, 4, 5], 'mon-sat': [1, 2, 3, 4, 5, 6] };

/* ---------------------------------------------------------------- db */

const db = new Client({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 5432,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
});
const q = (sql, params = []) => db.query(sql, params).then((r) => r.rows);
const one = (sql, params = []) => q(sql, params).then((r) => r[0]);
/** INSERT many rows with one statement per chunk; returns the RETURNING rows. */
async function insertMany(table, cols, rows, returning = 'id') {
  const out = [];
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    const params = [];
    const values = chunk.map((r) => `(${r.map((v) => { params.push(v); return `$${params.length}`; }).join(',')})`);
    const res = await db.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${values.join(',')}${returning ? ` RETURNING ${returning}` : ''}`, params);
    out.push(...res.rows);
  }
  return out;
}

/* ---------------------------------------------------------------- remove */

async function removeCenter(c) {
  const students = `(SELECT id FROM students WHERE center_id = ${c})`;
  const groups = `(SELECT id FROM groups WHERE center_id = ${c})`;
  const units = `(SELECT id FROM lms_units WHERE center_id = ${c})`;
  const exercises = `(SELECT id FROM lms_exercises WHERE unit_id IN ${units})`;
  const tests = `(SELECT id FROM mock_tests WHERE center_id = ${c})`;
  const sessions = `(SELECT id FROM mock_sessions WHERE center_id = ${c})`;
  const stmts = [
    `DELETE FROM mock_speaking WHERE slot_id IN (SELECT id FROM mock_speaking_slots WHERE center_id = ${c})`,
    `DELETE FROM mock_writing_scores WHERE booking_id IN (SELECT id FROM mock_bookings WHERE center_id = ${c})`,
    `DELETE FROM mock_bookings WHERE center_id = ${c}`,
    `DELETE FROM mock_speaking_slots WHERE center_id = ${c}`,
    `DELETE FROM mock_sessions WHERE center_id = ${c}`,
    `DELETE FROM mock_groups WHERE part_id IN (SELECT id FROM mock_parts WHERE test_id IN ${tests})`,
    `DELETE FROM mock_parts WHERE test_id IN ${tests}`,
    `DELETE FROM mock_tests WHERE center_id = ${c}`,
    `DELETE FROM lms_answers WHERE student_id IN ${students}`,
    `DELETE FROM lms_word_progress WHERE student_id IN ${students}`,
    `DELETE FROM lms_video_views WHERE student_id IN ${students}`,
    `DELETE FROM lms_tasks WHERE exercise_id IN ${exercises}`,
    `DELETE FROM lms_exercises WHERE unit_id IN ${units}`,
    `DELETE FROM lms_words WHERE unit_id IN ${units}`,
    `DELETE FROM lms_units WHERE center_id = ${c}`,
    `DELETE FROM lms_levels WHERE center_id = ${c}`,
    `DELETE FROM coin_orders WHERE center_id = ${c}`,
    `DELETE FROM coin_products WHERE center_id = ${c}`,
    `DELETE FROM coin_ledger WHERE center_id = ${c} OR student_id IN ${students}`,
    `DELETE FROM student_coins WHERE student_id IN ${students}`,
    `DELETE FROM attendances WHERE group_id IN ${groups}`,
    `DELETE FROM payments WHERE center_id = ${c} OR student_id IN ${students}`,
    `DELETE FROM notifications WHERE center_id = ${c}`,
    `DELETE FROM chat_messages WHERE room_id IN (SELECT id FROM chat_rooms WHERE group_id IN ${groups})`,
    `DELETE FROM chat_rooms WHERE group_id IN ${groups}`,
    `DELETE FROM group_lessons WHERE group_id IN ${groups}`,
    `DELETE FROM group_students WHERE group_id IN ${groups} OR student_id IN ${students}`,
    `DELETE FROM parent_students WHERE student_id IN ${students}`,
    `DELETE FROM parents WHERE center_id = ${c}`,
    `UPDATE students SET group_id = NULL WHERE center_id = ${c}`,
    `DELETE FROM groups WHERE center_id = ${c}`,
    `DELETE FROM students WHERE center_id = ${c}`,
    `DELETE FROM teachers WHERE center_id = ${c}`,
    `DELETE FROM rooms WHERE center_id = ${c}`,
    `DELETE FROM courses WHERE center_id = ${c}`,
    `DELETE FROM academy_settings WHERE center_id = ${c}`,
    `DELETE FROM admin WHERE center_id = ${c}`,
    `DELETE FROM education_centers WHERE id = ${c}`,
  ];
  for (const s of stmts) {
    await db.query('SAVEPOINT s');
    try {
      await db.query(s);
      await db.query('RELEASE SAVEPOINT s');
    } catch (e) {
      // A table this database does not have (older schema) or a column it lacks: skip it.
      if (!['42P01', '42703'].includes(e.code)) throw e;
      await db.query('ROLLBACK TO SAVEPOINT s');
    }
  }
}

/* ---------------------------------------------------------------- answers */

/** A plausible stored answer: the right one, or a wrong one. */
function answerFor(type, c, k, correct) {
  const i = Number(k);
  switch (type) {
    case 'mcq_single': {
      const qn = c.questions[i];
      if (correct) return qn.answer;
      return (qn.answer + 1) % qn.options.length;
    }
    case 'mcq_multi':
      return correct ? c.questions[i].answers : [c.questions[i].answers[0]];
    case 'tfng': {
      const a = c.questions[i].answer;
      return correct ? a : a === 'T' ? 'F' : 'T';
    }
    case 'short_answer':
      return correct ? c.questions[i].answers[0] : 'I don’t know';
    case 'matching': {
      const a = c.items[i].answer;
      return correct ? a : (a + 1) % c.options.length;
    }
    case 'ordering': {
      const p = c.questions[i].parts;
      return correct ? p : [...p].reverse();
    }
    case 'gap_fill':
    case 'drag_words': {
      const m = [...c.text.matchAll(/\{([^}]*)\}/g)][i];
      const first = m ? m[1].split('|')[0] : '';
      return correct ? first : 'x';
    }
    default:
      return null;
  }
}

const WRITING = [
  'My best friend is called Sardor. He lives in Chilonzor with his parents and works in a bank. These days he is learning to drive because he wants to buy a car. Last year he went to Turkey with his family and he loved it. Next summer he is going to start a master’s degree.',
  'I usually go to school by bus. It takes about thirty minutes and it costs two thousand sum. On the bus I listen to music or I read my notes. I don’t like it when the bus is very crowded in the morning, but I like the evening journey because it is quiet.',
  'In my free time I usually play football with my friends. I go to the gym three times a week. I hardly ever watch TV, but I sometimes watch films on my phone. Once a month I go to the cinema with my family. I never play video games on school days.',
];
const FEEDBACK = ['Yaxshi! Fe’llarni to‘g‘ri ishlatgansiz.', 'Juda yaxshi, faqat artikllarga e’tibor bering.', 'Yaxshi urinish. Past Simple shakllarini takrorlang.', 'Zo‘r ish! So‘z boyligingiz o‘syapti.'];

/* ---------------------------------------------------------------- main */

async function main() {
  const removeOnly = process.argv.includes('--remove');
  await db.connect();
  await db.query('BEGIN');
  await db.query(`SET LOCAL TIME ZONE '${TZ}'`);

  const old = await q(`SELECT id FROM education_centers WHERE name = $1`, [CENTER_NAME]);
  for (const r of old) await removeCenter(Number(r.id));
  if (removeOnly) {
    await db.query('COMMIT');
    console.log(old.length ? `Removed ${CENTER_NAME} (id ${old.map((r) => r.id).join(', ')}).` : 'Nothing to remove.');
    return;
  }

  const logins = [['role', 'name', 'group', 'phone', 'password']];

  /* center */
  const tariff = await one(`SELECT id FROM tariffs ORDER BY id DESC LIMIT 1`).catch(() => null);
  const features = { demo: true, coins: true, cd_mock: true, english_ui: false, homework_mode: 'units', unit_coins: 100, unlock_percent: 50, online_payments: false };
  const center = await one(
    `INSERT INTO education_centers (name, location, phone, is_active, features, tariff_id, tariff_started_at, tariff_ends_at, tariff_duration, created_at, updated_at)
     VALUES ($1, 'Toshkent sh., Chilonzor tumani', '+998009000000', true, $2, $3, NOW(), '2027-12-31 23:59:00+05', 12, NOW(), NOW()) RETURNING id`,
    [CENTER_NAME, JSON.stringify(features), tariff ? tariff.id : null],
  );
  const C = Number(center.id);
  await q(
    `INSERT INTO academy_settings (center_id, academy_name, address, phone1, email, working_hours, receipt_thank_you_text, created_at, updated_at)
     VALUES ($1, $2, 'Toshkent sh., Chilonzor tumani, 9-kvartal', '+998 00 900 00 00', 'info@bahriyev-demo.uz', 'Du–Sha 08:30–20:00', 'Rahmat! Bahriyev Learning Center', NOW(), NOW())
     ON CONFLICT (center_id) DO UPDATE SET academy_name = EXCLUDED.academy_name, address = EXCLUDED.address, phone1 = EXCLUDED.phone1, email = EXCLUDED.email,
       working_hours = EXCLUDED.working_hours, receipt_thank_you_text = EXCLUDED.receipt_thank_you_text, updated_at = NOW()`,
    [C, CENTER_NAME],
  );
  await insertMany('courses', ['center_id', 'name', 'created_at', 'updated_at'], [[C, 'General English', new Date(), new Date()], [C, 'IELTS', new Date(), new Date()]]);

  /* admins (bcrypt, like the admin service) */
  const directorPass = 'Bahriyev2026';
  const adminPass = 'Admin2026';
  const allPerms = JSON.stringify({ dashboard: true, students: true, teachers: true, parents: true, groups: true, attendance: true, rooms: true, payments: true, crm: true, notifications: true, telegram: true, reports: true, admins: false, monitoring: true });
  const [director] = await insertMany(
    'admin',
    ['full_name', 'email', 'password', 'phone_number', 'role', 'permissions', 'center_id'],
    [
      ['Kamron Bahriyev', 'director@bahriyev-demo.uz', await bcrypt.hash(directorPass, 10), '+998009000001', 'director', null, C],
      ['Shahnoza Qodirova', 'admin@bahriyev-demo.uz', await bcrypt.hash(adminPass, 10), '+998009000002', 'admin', allPerms, C],
    ],
  );
  const adminId = Number(director.id);
  logins.push(['director', 'Kamron Bahriyev', '', '+998009000001', directorPass]);
  logins.push(['admin', 'Shahnoza Qodirova', '', '+998009000002', adminPass]);

  /* rooms */
  const rooms = await insertMany('rooms', ['name', 'capacity', 'center_id', 'created_at', 'updated_at'], ROOMS.map(([n, cap]) => [n, cap, C, new Date(), new Date()]));

  /* teachers: 5 main + 5 support */
  const teacherRows = [];
  MAIN.forEach(([f, l], i) => teacherRows.push([f, l, `${f.toLowerCase()}.${l.toLowerCase()}@bahriyev-demo.uz`, `+9980091000${String(i + 1).padStart(2, '0')}`, pin(), String(between(26, 41)), 'MAIN_TEACHER', C]));
  SUPPORT.forEach(([f, l], i) => teacherRows.push([f, l, `${f.toLowerCase()}.${l.toLowerCase()}@bahriyev-demo.uz`, `+9980091000${String(i + 6).padStart(2, '0')}`, pin(), String(between(21, 30)), 'SUPPORT', C]));
  const teachers = await insertMany('teachers', ['first_name', 'last_name', 'gmail', 'phone_number', 'password', 'age', 'teacher_type', 'center_id'], teacherRows);
  teacherRows.forEach((t, i) => logins.push([t[6] === 'MAIN_TEACHER' ? 'teacher (main)' : 'teacher (support)', `${t[0]} ${t[1]}`, GROUPS[i % 5].name, t[3], t[4]]));

  /* LMS: level, the five full units and the rest of the course outline */
  const level = await one(`INSERT INTO lms_levels (center_id, name, sort) VALUES ($1, 'Pre-Intermediate (face2face)', 1) RETURNING id`, [C]);
  const unitIds = [];
  const unitInfo = new Map(); // unit id -> { code, exercises: [{ id, tasks: [{ id, type, content, keys }] }] }
  let sort = 1;
  for (const u of UNITS) {
    const row = await one(
      `INSERT INTO lms_units (center_id, level_id, code, title, subtitle, theme, sort) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [C, level.id, u.code, u.title, u.subtitle, u.theme, sort++],
    );
    const uid = Number(row.id);
    unitIds.push(uid);
    await insertMany('lms_words', ['unit_id', 'word', 'translation', 'definition', 'example', 'sort'], u.words.map((w, i) => [uid, w[0], w[1], w[2], w[3], i + 1]), null);
    const exs = [];
    let es = 1;
    for (const e of u.exercises) {
      const ex = await one(
        `INSERT INTO lms_exercises (unit_id, title, instructions, skill, passage, sort) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [uid, e.title, e.instructions || null, e.skill, e.passage || null, es++],
      );
      const tasks = [];
      let ts = 1;
      for (const t of e.tasks) {
        const keys = questionKeys(t.type, t.content);
        const tr = await one(
          `INSERT INTO lms_tasks (exercise_id, type, title, instructions, content, q_count, sort) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [ex.id, t.type, t.title, t.instructions || null, JSON.stringify(t.content), Math.max(1, keys.length), ts++],
        );
        tasks.push({ id: Number(tr.id), type: t.type, content: t.content, keys });
      }
      exs.push({ id: Number(ex.id), tasks });
    }
    unitInfo.set(uid, { code: u.code, exercises: exs });
  }
  for (const [code, title, subtitle] of OUTLINE) {
    const row = await one(
      `INSERT INTO lms_units (center_id, level_id, code, title, subtitle, theme, sort) VALUES ($1,$2,$3,$4,$5,'green',$6) RETURNING id`,
      [C, level.id, code, title, subtitle, sort++],
    );
    unitIds.push(Number(row.id));
  }

  /* groups, lessons (one unit per week), students, parents */
  const groupData = [];
  let studentNo = 0;
  for (const [gi, g] of GROUPS.entries()) {
    const main = teachers[gi];
    const support = teachers[gi + 5];
    const room = rooms[gi];
    const grp = await one(
      `INSERT INTO groups (name, teacher_id, support_teacher_id, level_id, room_id, monthly_price, center_id, parity, weekdays, subject, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'english',$10,$10) RETURNING id`,
      [g.name, main.id, support.id, g.level, room.id, PRICE, C, g.parity, g.weekdays, at(addDays(START, -7), 10)],
    );
    const G = Number(grp.id);
    await insertMany('chat_rooms', ['group_id', 'type', 'created_at', 'updated_at'], [[G, 'student', new Date(), new Date()], [G, 'parent', new Date(), new Date()]], null);

    const days = DAYS[g.parity === 'everyday' ? g.weekdays : g.parity];
    const lessonRows = [];
    for (let d = 0; d < COURSE_WEEKS * 7; d++) {
      const day = addDays(START, d);
      if (!days.includes(weekday(day))) continue;
      const unit = unitIds[Math.floor(d / 7)] || null;
      lessonRows.push([G, new Date(`${day}T00:00:00Z`), `${g.start}:00`, `${g.start}:00`, `${g.end}:00`, g.parity, g.parity === 'everyday' ? g.weekdays : null, room.id, 'lesson', unit]);
    }
    const lessons = await insertMany(
      'group_lessons',
      ['group_id', 'date', 'time', 'start_time', 'end_time', 'parity', 'weekdays', 'room_id', 'day_type', 'lms_unit_id'],
      lessonRows,
      'id, date, lms_unit_id',
    );

    const students = [];
    for (let s = 0; s < g.size; s++) {
      studentNo++;
      const girl = chance(0.5);
      const first = girl ? pick(GIRLS) : pick(BOYS);
      const sur = pick(SURNAMES);
      const last = girl ? fem(sur) : sur;
      const phone = `+998009200${String(studentNo).padStart(3, '0')}`;
      const password = pin();
      const st = await one(
        `INSERT INTO students (first_name, last_name, age, phone_number, password, "isActive", group_id, center_id) VALUES ($1,$2,$3,$4,$5,true,$6,$7) RETURNING id`,
        [first, last, between(g.ageFrom, g.ageTo), phone, password, G, C],
      );
      const sid = Number(st.id);
      await q(`INSERT INTO group_students (group_id, student_id, joined_date, is_trial) VALUES ($1,$2,$3,false)`, [G, sid, at(START, 9)]);
      const parentPhone = `+998009300${String(studentNo).padStart(3, '0')}`;
      const parentPass = pin();
      const parentFirst = pick(['Akmal', 'Rustam', 'Baxtiyor', 'Shuhrat', 'Ravshan', 'Dilshod', 'Gulnora', 'Muqaddas', 'Nargiza', 'Feruza']);
      const parent = await one(
        `INSERT INTO parents (first_name, last_name, phone_number, password, center_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,NOW(),NOW()) RETURNING id`,
        [parentFirst, ['Gulnora', 'Muqaddas', 'Nargiza', 'Feruza'].includes(parentFirst) ? fem(sur) : sur, parentPhone, parentPass, C],
      );
      await q(`INSERT INTO parent_students (parent_id, student_id, created_at) VALUES ($1,$2,NOW())`, [parent.id, sid]);
      logins.push(['student', `${first} ${last}`, g.name, phone, password]);
      logins.push(['parent', `${parentFirst} (${first}ning ota-onasi)`, g.name, parentPhone, parentPass]);
      // How well this student does: attendance, homework, payments.
      students.push({ id: sid, skill: 0.45 + rnd() * 0.53, attend: 0.8 + rnd() * 0.18, payer: rnd() });
    }
    groupData.push({ G, g, main, support, lessons, students });
  }

  /* attendance for every lesson before today (today stays for the teacher to mark) */
  const reasons = ['Kasal', 'Oilaviy sabab', 'Sababsiz', 'Musobaqada'];
  for (const gd of groupData) {
    const rows = [];
    for (const l of gd.lessons) {
      const day = l.date.toISOString().slice(0, 10);
      if (day >= today) continue;
      for (const s of gd.students) {
        const present = chance(s.attend);
        rows.push([gd.G, s.id, l.id, day, present, present ? null : pick(reasons), at(day, 20), at(day, 20)]);
      }
    }
    await insertMany('attendances', ['group_id', 'student_id', 'lesson_id', 'date', 'is_present', 'reason', '"createdAt"', '"updatedAt"'], rows, null);
  }

  /* payments: November paid by everyone, December by most, and unpaid rows for the rest */
  const types = ['naqt', 'naqt', 'naqt', 'karta', 'karta', 'click', 'payme'];
  const payRows = [];
  let paidTotal = 0;
  const [ty, tm] = today.split('-').map(Number);
  for (const gd of groupData) {
    for (const s of gd.students) {
      for (let m = 11, y = 2026; y < ty || (y === ty && m <= tm); m === 12 ? ((m = 1), y++) : m++) {
        const current = y === ty && m === tm;
        const paid = !current || s.payer < 0.7;
        const monthStart = `${y}-${String(m).padStart(2, '0')}-${m === 11 && y === 2026 ? '16' : '01'}`;
        const lastDay = current ? today : addDays(monthStart, 9);
        const span = Math.max(0, (new Date(lastDay) - new Date(monthStart)) / 86400000);
        const payDay = addDays(monthStart, Math.floor(rnd() * (span + 1)));
        const t = paid ? pick(types) : null;
        payRows.push([s.id, gd.G, PRICE, m, y, paid ? 'paid' : 'unpaid', paid ? at(payDay, between(9, 18), between(0, 59)) : null, paid ? adminId : null, C, at(monthStart, 9), at(paid ? payDay : monthStart, 9), t]);
        if (paid) paidTotal += PRICE;
      }
    }
  }
  await insertMany('payments', ['student_id', 'group_id', 'amount', 'month', 'year', 'status', 'paid_at', 'created_by', 'center_id', 'created_at', 'updated_at', 'payment_type'], payRows, null);
  await q(`UPDATE education_centers SET balance = $1 WHERE id = $2`, [paidTotal, C]);

  /* homework answers and coins: units 1A-1C done by most, the current week's unit by some */
  const ledger = [];
  const answers = [];
  const unitByIdx = unitIds.slice(0, UNITS.length);
  const currentWeek = Math.floor((new Date(`${today}T00:00:00Z`) - new Date(`${START}T00:00:00Z`)) / (7 * 86400000));
  for (const gd of groupData) {
    for (const s of gd.students) {
      for (let w = 0; w < UNITS.length && w <= currentWeek; w++) {
        const uid = unitByIdx[w];
        const info = unitInfo.get(uid);
        const isCurrent = w === currentWeek;
        if (isCurrent && !chance(0.5)) continue; // this week's homework: about half started it
        const weekStart = addDays(START, w * 7);
        const exs = info.exercises;
        for (const ex of exs) {
          for (const t of ex.tasks) {
            const when = at(addDays(weekStart, between(0, 5)), between(15, 22), between(0, 59));
            if (t.type === 'writing') {
              const submits = isCurrent ? chance(0.2) : chance(w < 2 ? 0.75 : 0.55);
              if (!submits) continue;
              const reviewed = !isCurrent && (w < 2 || chance(0.5));
              const score = reviewed ? between(55, 95) : null;
              answers.push([s.id, t.id, 'text', score !== null && score >= 50, JSON.stringify(pick(WRITING)), 1, score !== null ? when : null, score, reviewed ? pick(FEEDBACK) : null, reviewed ? Number(gd.main.id) : null, reviewed ? when : null, when]);
              if (reviewed && score > 0) {
                ledger.push([C, s.id, (100 / exs.length / ex.tasks.length) * (score / 100), 'Writing baholandi', 'lms_review', String(t.id), when]);
              }
              continue;
            }
            if (t.type === 'speaking') continue; // needs a real recording
            if (isCurrent && !chance(0.6)) continue;
            const p = Math.min(0.98, s.skill + (isCurrent ? 0 : 0.12));
            const per = 100 / exs.length / ex.tasks.length / Math.max(1, t.keys.length);
            for (const k of t.keys) {
              const ok = chance(p);
              answers.push([s.id, t.id, k, ok, JSON.stringify(answerFor(t.type, t.content, k, ok)), ok ? between(1, 2) : between(1, 3), ok ? when : null, null, null, null, null, when]);
              if (ok) ledger.push([C, s.id, per, `Unit ${info.code}`, 'lms_q', `${t.id}:${k}`, when]);
            }
          }
        }
      }
      // Teachers' bonus coins for activity in class.
      for (let b = 0; b < between(0, 3); b++) {
        const day = addDays(START, between(0, Math.max(0, currentWeek * 7 + 5)));
        if (day > today) continue;
        const amount = pick([5, 5, 10, 10, 15, 20]);
        const by = chance(0.7) ? gd.main.id : gd.support.id;
        ledger.push([C, s.id, amount, pick(['Darsdagi faollik', 'Uy ishini a’lo bajardi', 'Speaking’da faol', 'Eng yaxshi javob']), 'grant', `teacher:${by}:${s.id}${b}${Date.parse(day)}`, at(day, 19)]);
      }
    }
  }
  await insertMany(
    'lms_answers',
    ['student_id', 'task_id', 'q', 'correct', 'answer', 'attempts', 'first_correct_at', 'score', 'feedback', 'reviewed_by', 'reviewed_at', 'updated_at'],
    answers,
    null,
  );
  await insertMany('coin_ledger', ['center_id', 'student_id', 'delta', 'reason', 'ref_type', 'ref_id', 'created_at'], ledger.map((r) => [r[0], r[1], Math.round(r[2] * 100) / 100, r[3], r[4], r[5], r[6]]), null);
  await q(
    `INSERT INTO student_coins (student_id, coins, scores, "createdAt", "updatedAt")
     SELECT s.id, FLOOR(COALESCE((SELECT SUM(delta) FROM coin_ledger l WHERE l.student_id = s.id), 0)), 0, NOW(), NOW() FROM students s WHERE s.center_id = $1`,
    [C],
  );
  await insertMany(
    'coin_products',
    ['center_id', 'name', 'category', 'description', 'price', 'stock', 'active', 'sort'],
    [
      [C, 'Bahriyev LC daftar', 'Kanselyariya', 'A5, 96 varaq, markaz logotipi bilan', 30, 50, true, 1],
      [C, 'Ruchka to‘plami', 'Kanselyariya', '4 ta rangli ruchka', 20, 80, true, 2],
      [C, 'Graded reader kitobi', 'Kitob', 'Darajangizga mos ingliz tilidagi kitob', 80, 20, true, 3],
      [C, 'Bahriyev LC futbolka', 'Merch', 'Paxta futbolka, S–XL o‘lchamlar', 150, 15, true, 4],
      [C, 'Mock imtihon uchun chegirma', 'Xizmat', 'Keyingi CD mock uchun 50% chegirma', 200, 10, true, 5],
    ],
    null,
  );

  /* CD mock: a copy of the full practice test, three sessions on coming dates, bookings */
  const src = await one(`SELECT * FROM mock_tests WHERE title = 'Ilmify Practice Test 1 (Academic)' ORDER BY id LIMIT 1`);
  let mockInfo = 'no source test found, CD mock skipped';
  if (src) {
    const test = await one(
      `INSERT INTO mock_tests (center_id, title, description, listening_minutes, review_minutes, reading_minutes, writing_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [C, 'Bahriyev CD Mock · Academic 1', src.description, src.listening_minutes, src.review_minutes, src.reading_minutes, src.writing_minutes],
    );
    for (const p of await q(`SELECT * FROM mock_parts WHERE test_id = $1 ORDER BY id`, [src.id])) {
      const np = await one(
        `INSERT INTO mock_parts (test_id, skill, part, title, instructions, passage, audio, image, min_words) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [test.id, p.skill, p.part, p.title, p.instructions, p.passage, p.audio, p.image, p.min_words],
      );
      await q(`INSERT INTO mock_groups (part_id, type, instructions, content, q_count, sort) SELECT $1, type, instructions, content, q_count, sort FROM mock_groups WHERE part_id = $2 ORDER BY sort, id`, [np.id, p.id]);
    }
    // Saturdays after today at 10:00.
    let d = addDays(today, 1);
    while (weekday(d) !== 6) d = addDays(d, 1);
    const dates = [d, addDays(d, 7), addDays(d, 28)];
    const fmt = (iso) => `${Number(iso.slice(8))}-${['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'][Number(iso.slice(5, 7)) - 1]}`;
    const ielts = groupData[4].students;
    const inter = groupData[3].students;
    const plan = [
      { day: dates[0], price: 50000, who: [...ielts, ...inter.slice(0, 4)], guests: 2 },
      { day: dates[1], price: 50000, who: [...inter.slice(4, 10), ...ielts.slice(0, 2)], guests: 1 },
      { day: dates[2], price: 0, who: [...groupData[2].students.slice(0, 6)], guests: 0 },
    ];
    let guestNo = 0;
    const sessionIds = [];
    for (const p of plan) {
      const s = await one(
        `INSERT INTO mock_sessions (center_id, test_id, title, starts_at, seats, price, outsiders, is_active, status) VALUES ($1,$2,$3,$4,24,$5,true,true,'scheduled') RETURNING id`,
        [C, test.id, `CD Mock · ${fmt(p.day)}`, at(p.day, 10), p.price],
      );
      sessionIds.push(Number(s.id));
      const rows = [];
      for (const st of p.who) {
        const stu = await one(`SELECT phone_number FROM students WHERE id = $1`, [st.id]);
        const paid = p.price === 0 || chance(0.65);
        rows.push([s.id, C, st.id, null, null, stu.phone_number.replace(/\D/g, '').slice(3), 'booked', paid, paid ? at(addDays(today, -between(0, 4)), 12) : null, paid && p.price ? adminId : null, at(addDays(today, -between(0, 6)), 11)]);
      }
      for (let i = 0; i < p.guests; i++) {
        guestNo++;
        const phone = `+998009400${String(guestNo).padStart(3, '0')}`;
        rows.push([s.id, C, null, pick(['Asilbek Rahmonov', 'Sitora Qosimova', 'Nodir Hamidov']), phone, phone.replace(/\D/g, '').slice(3), 'booked', false, null, null, at(addDays(today, -1), 15)]);
      }
      await insertMany('mock_bookings', ['session_id', 'center_id', 'student_id', 'guest_name', 'guest_phone', 'phone_key', 'status', 'paid', 'paid_at', 'paid_by', 'created_at'], rows, null);
    }
    // Speaking slots on the first mock day, 15 minutes each, with the IELTS teacher.
    const examiner = groupData[4].main.id;
    const slots = await insertMany(
      'mock_speaking_slots',
      ['center_id', 'starts_at', 'minutes', 'examiner_id', 'room', 'is_active'],
      Array.from({ length: 10 }, (_, i) => [C, at(dates[0], 14, i * 15), 15, examiner, 'IELTS zali', true]),
    );
    const firstBookings = await q(`SELECT id FROM mock_bookings WHERE session_id = $1 AND student_id IS NOT NULL ORDER BY id LIMIT 8`, [sessionIds[0]]);
    await insertMany('mock_speaking', ['slot_id', 'booking_id'], firstBookings.map((b, i) => [slots[i].id, b.id]), null);
    mockInfo = `3 sessions (${dates.join(', ')}), ${plan.reduce((n, p) => n + p.who.length + p.guests, 0)} bookings, 10 speaking slots`;
  }

  await db.query('COMMIT');

  const file = path.join(__dirname, 'bahriyev-logins.csv');
  fs.writeFileSync(file, logins.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n') + '\n');

  const stats = await one(
    `SELECT (SELECT COUNT(*) FROM groups WHERE center_id = $1) AS groups,
            (SELECT COUNT(*) FROM teachers WHERE center_id = $1) AS teachers,
            (SELECT COUNT(*) FROM students WHERE center_id = $1) AS students,
            (SELECT COUNT(*) FROM group_lessons l JOIN groups g ON g.id = l.group_id WHERE g.center_id = $1) AS lessons,
            (SELECT COUNT(*) FROM attendances a JOIN groups g ON g.id = a.group_id WHERE g.center_id = $1) AS attendances,
            (SELECT COUNT(*) FROM payments WHERE center_id = $1 AND status = 'paid') AS paid,
            (SELECT COUNT(*) FROM payments WHERE center_id = $1 AND status = 'unpaid') AS unpaid,
            (SELECT ROUND(SUM(delta)) FROM coin_ledger WHERE center_id = $1) AS coins`,
    [C],
  );
  console.log(`${CENTER_NAME}: center id ${C}`);
  console.log(stats);
  console.log(`LMS: ${UNITS.length} full units + ${OUTLINE.length} outline units; CD mock: ${mockInfo}`);
  console.log(`Logins: ${file}`);
}

main()
  .catch(async (e) => {
    console.error(e);
    await db.query('ROLLBACK').catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => db.end());
