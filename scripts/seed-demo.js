#!/usr/bin/env node
/**
 * Demo center for screen recordings and manual testing (LOCAL DATABASE ONLY).
 *
 *   node scripts/seed-demo.js            create the demo center (refuses if it exists)
 *   node scripts/seed-demo.js --reset    remove the demo center, then create it again
 *   node scripts/seed-demo.js --remove   remove the demo center and everything in it
 *
 * Everything lives in ONE new education center ("Kelajak Akademiyasi", marked
 * features.demo = true). No existing center is read or changed. All phone numbers
 * use the non-existent operator code +998 00, so nothing can reach a real person.
 * Data is deterministic (seeded random), dated relative to today, and priced with
 * the same proration rule the backend uses, so every page shows consistent numbers.
 * Logins are listed in scripts/DEMO.md.
 */
process.env.TZ = 'Asia/Tashkent';
const path = require('path');
const root = path.resolve(__dirname, '..');
require(path.join(root, 'node_modules/dotenv')).config({ path: path.join(root, '.env'), quiet: true });
const { Sequelize, QueryTypes } = require(path.join(root, 'node_modules/sequelize'));
const bcrypt = require(path.join(root, 'node_modules/bcrypt'));

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run: NODE_ENV=production. This script is for local databases only.');
  process.exit(1);
}

const db = new Sequelize(process.env.DB_NAME, process.env.DB_USER, process.env.DB_PASSWORD, {
  host: process.env.DB_HOST, port: Number(process.env.DB_PORT) || 5432, dialect: 'postgres', logging: false,
});

/* ------------------------------------------------------------------ config */
const CENTER_NAME = 'Kelajak Akademiyasi';
const STUDENTS = 2670;
const OPENED = '2026-06-01';
const DIRECTOR_PASSWORD = 'Demo2026';
const STAFF_PASSWORD = 'demo1234';

/* ------------------------------------------------------------- random utils */
let seed = 20261126;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const between = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const chance = (p) => rnd() < p;
const weighted = (pairs) => { const total = pairs.reduce((s, [, w]) => s + w, 0); let x = rnd() * total; for (const [v, w] of pairs) { if ((x -= w) < 0) return v; } return pairs[pairs.length - 1][0]; };
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

/* --------------------------------------------------------------- date utils */
const pad = (n) => String(n).padStart(2, '0');
const key = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; // local calendar day
const parseKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const utcMidnight = (k) => new Date(`${k}T00:00:00Z`); // how the app stores calendar days
const addDays = (k, n) => { const d = parseKey(k); d.setDate(d.getDate() + n); return key(d); };
const at = (k, h, m) => { const d = parseKey(k); d.setHours(h, m, between(0, 59)); return d; };
const TODAY = key(new Date());
const monthOf = (k) => k.slice(0, 7);
const monthKeys = (from, to) => { const out = []; let [y, m] = from.split('-').map(Number); const [ty, tm] = to.split('-').map(Number); while (y < ty || (y === ty && m <= tm)) { out.push(`${y}-${pad(m)}`); m++; if (m > 12) { m = 1; y++; } } return out; };
const CURRENT_MONTH = monthOf(TODAY);

/* -------------------------------------------------------------------- names */
const MALE = ['Abdulloh', 'Abbos', 'Akmal', 'Alisher', 'Anvar', 'Asadbek', 'Azizbek', 'Bekzod', 'Bobur', 'Diyorbek', 'Doston', 'Elyor', 'Farrux', 'Firdavs', 'Hasan', 'Husan', 'Ibrohim', 'Islom', 'Jahongir', 'Jamshid', 'Javohir', 'Jasur', 'Kamron', 'Komil', 'Lochinbek', 'Mirjalol', 'Muhammadali', 'Muhammadyusuf', 'Nodirbek', 'Nurbek', 'Odil', 'Otabek', 'Ozodbek', 'Qodir', 'Rustam', 'Sanjar', 'Sardor', 'Sherzod', 'Shohruh', 'Shoxjahon', 'Sukhrob', 'Temur', 'Tohir', 'Ulugbek', 'Umid', 'Xurshid', 'Yahyo', 'Yusuf', 'Zafar', 'Ziyodulla', 'Amir', 'Behruz', 'Davron', 'Eldor', 'Ismoil', 'Mansur', 'Rayimjon', 'Samandar', 'Shamsiddin', 'Xondamir'];
const FEMALE = ['Aziza', 'Barno', 'Charos', 'Dilnoza', 'Dilfuza', 'Durdona', 'Feruza', 'Gulnoza', 'Gulruh', 'Hilola', 'Iroda', 'Kamola', 'Laylo', 'Lobar', 'Madina', 'Malika', 'Marjona', 'Mohinur', 'Munisa', 'Mushtariy', 'Nafisa', 'Nigora', 'Nilufar', 'Nodira', 'Ozoda', 'Robiya', 'Rayhona', 'Sabina', 'Sevara', 'Shahzoda', 'Shahnoza', 'Shoira', 'Siyosat', 'Sitora', 'Soliha', 'Umida', 'Visola', 'Xadicha', 'Yulduz', 'Zarina', 'Zebo', 'Zilola', 'Zuhra', 'Asal', 'Bonu', 'Dildora', 'Fotima', 'Hulkar', 'Jasmina', 'Kumush', 'Mahliyo', 'Maftuna', 'Mohira', 'Nozima', 'Odina', 'Parizoda', 'Ruxshona', 'Saida', 'Samira', 'Zulayho'];
const FAMILY = ['Abdullayev', 'Ahmedov', 'Alimov', 'Aminov', 'Azimov', 'Bakirov', 'Botirov', 'Davletov', 'Ergashev', 'Fayzullayev', 'Gʻaniyev', 'Hasanov', 'Ibragimov', 'Ismoilov', 'Joʻrayev', 'Jumayev', 'Karimov', 'Kamolov', 'Latipov', 'Mahmudov', 'Mirzayev', 'Musayev', 'Nazarov', 'Normatov', 'Nurmatov', 'Olimov', 'Omonov', 'Pulatov', 'Qodirov', 'Qosimov', 'Rahimov', 'Rashidov', 'Rustamov', 'Saidov', 'Salimov', 'Sobirov', 'Sultonov', 'Tursunov', 'Toshmatov', 'Usmonov', 'Valiyev', 'Xolmatov', 'Xudoyberdiyev', 'Yoqubov', 'Yusupov', 'Zokirov', 'Zaripov', 'Shermatov', 'Raximov', 'Hamidov', 'Islomov', 'Murodov', 'Nematov', 'Sharipov', 'Tojiyev', 'Umarov', 'Xasanov', 'Yoʻldoshev', 'Ortiqov', 'Mamatov'];
const surname = (base, female) => (female ? `${base}a` : base);

let phoneSeq = 0;
const phone = (block) => { phoneSeq++; return `+99800${block}${String(phoneSeq).padStart(5, '0')}`.slice(0, 13); };

/* ------------------------------------------------------------- catalogue */
const ROOMS = [['101', 24], ['102', 20], ['103', 30], ['201', 36], ['202', 18], ['203', 40], ['301', 28], ['Konferens zal', 120]];
const TEACHERS = [
  ['Dilshod', 'Karimov', 'MAIN_TEACHER'], ['Nodira', 'Ismoilova', 'MAIN_TEACHER'], ['Bekzod', 'Tursunov', 'MAIN_TEACHER'],
  ['Malika', 'Sobirova', 'MAIN_TEACHER'], ['Javlon', 'Rahimov', 'MAIN_TEACHER'], ['Sevara', 'Alimova', 'MAIN_TEACHER'],
  ['Akmal', 'Qodirov', 'MAIN_TEACHER'], ['Gulnoza', 'Nazarova', 'MAIN_TEACHER'], ['Shoxrux', 'Yusupov', 'MAIN_TEACHER'],
  ['Kamola', 'Hamidova', 'MAIN_TEACHER'], ['Farrux', 'Saidov', 'MAIN_TEACHER'], ['Laylo', 'Usmonova', 'MAIN_TEACHER'],
  ['Sardor', 'Ergashev', 'SUPPORT'], ['Robiya', 'Mahmudova', 'SUPPORT'], ['Temur', 'Olimov', 'SUPPORT'],
];
// [name, teacher#, support#|null, room#, price, parity, start, end, start month, size weight]
const GROUPS = [
  ['IELTS Intensive 7.0', 0, 12, 3, 900000, 'odd', '09:00', '11:00', '2026-06-01', 1.3],
  ['IELTS Foundation 5.5', 0, null, 6, 750000, 'even', '14:00', '16:00', '2026-07-01', 1.2],
  ['General English · Beginner', 1, 13, 0, 450000, 'odd', '15:00', '16:30', '2026-06-01', 1.4],
  ['General English · Elementary', 1, null, 1, 480000, 'even', '15:00', '16:30', '2026-06-15', 1.2],
  ['General English · Pre-Intermediate', 2, null, 2, 520000, 'odd', '17:00', '18:30', '2026-07-01', 1.1],
  ['General English · Intermediate', 2, 12, 2, 560000, 'even', '17:00', '18:30', '2026-08-01', 0.9],
  ['CEFR B2 tayyorlov', 3, null, 4, 650000, 'odd', '11:00', '13:00', '2026-09-01', 0.8],
  ['Kids English · 7-10 yosh', 3, 13, 0, 400000, 'even', '09:00', '10:30', '2026-06-01', 1.0],
  ['Matematika (DTM)', 4, 14, 5, 600000, 'odd', '08:00', '10:00', '2026-06-01', 1.5],
  ['Matematika · Olimpiada', 4, null, 6, 700000, 'even', '11:00', '13:00', '2026-09-01', 0.6],
  ['Kimyo (DTM)', 5, null, 7, 600000, 'odd', '14:00', '16:00', '2026-06-01', 1.3],
  ['Biologiya (DTM)', 5, 14, 7, 600000, 'even', '08:00', '10:00', '2026-06-01', 1.4],
  ['Fizika (DTM)', 6, null, 3, 580000, 'even', '11:00', '13:00', '2026-07-01', 0.8],
  ['Ona tili va adabiyot', 7, null, 1, 450000, 'odd', '11:00', '12:30', '2026-06-15', 1.0],
  ['Tarix (majburiy fanlar)', 7, null, 5, 420000, 'even', '16:30', '18:00', '2026-07-01', 1.1],
  ['Rus tili · Boshlangʻich', 8, null, 1, 420000, 'odd', '18:30', '20:00', '2026-08-01', 0.7],
  ['Koreys tili · TOPIK I', 9, null, 4, 550000, 'even', '18:30', '20:00', '2026-09-01', 0.6],
  ['SAT Math', 10, null, 6, 850000, 'odd', '15:00', '17:00', '2026-08-01', 0.5],
  ['Python dasturlash', 10, null, 2, 800000, 'even', '19:00', '21:00', '2026-09-01', 0.6],
  ['Nemis tili · A1', 11, null, 4, 500000, 'odd', '19:00', '20:30', '2026-10-01', 0.5],
  ['Ozbek tili. A3', 12, null, 5, 600000, 'even', '14:00', '16:00', '2026-10-01', 0.6],
  ['Fransuz tili · A1', 13, null, 6, 550000, 'odd', '15:00', '16:30', '2026-10-01', 0.5],
  ['Ispan tili · A1', 14, null, 4, 500000, 'even', '16:30', '18:00', '2026-10-01', 0.6],
  ['Koreys tili · A1', 15, null, 5, 600000, 'odd', '18:00', '19:30', '2026-10-01', 0.7],
];
const LAST_LESSON = '2026-12-31';

/* ------------------------------------------------------------------ helpers */
async function insert(table, cols, rows, t) {
  if (!rows.length) return;
  const per = Math.max(1, Math.floor(30000 / cols.length));
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const bind = [];
    const values = chunk.map((r) => `(${cols.map((c) => { bind.push(r[c] === undefined ? null : r[c]); return `$${bind.length}`; }).join(',')})`).join(',');
    await db.query(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES ${values}`, { bind, transaction: t });
  }
}
const sel = (sql, replacements, t) => db.query(sql, { replacements, type: QueryTypes.SELECT, transaction: t });
const log = (...a) => console.log('  ·', ...a);

/* ------------------------------------------------------------------- remove */
async function remove() {
  const centers = await sel(`SELECT id FROM education_centers WHERE features->>'demo' = 'true'`);
  if (!centers.length) { console.log('No demo center found.'); return; }
  const ids = centers.map((c) => Number(c.id));
  await db.transaction(async (t) => {
    const q = (sql) => db.query(sql, { replacements: { ids }, transaction: t });
    const groupIds = `(SELECT id FROM groups WHERE center_id IN (:ids))`;
    const studentIds = `(SELECT id FROM students WHERE center_id IN (:ids))`;
    await q(`DELETE FROM attendances WHERE group_id IN ${groupIds}`);
    await q(`DELETE FROM group_lessons WHERE group_id IN ${groupIds}`);
    await q(`DELETE FROM group_students WHERE group_id IN ${groupIds} OR student_id IN ${studentIds}`);
    await q(`DELETE FROM receipts WHERE center_id IN (:ids)`);
    await q(`DELETE FROM payments WHERE center_id IN (:ids) OR student_id IN ${studentIds}`);
    await q(`DELETE FROM parent_students WHERE student_id IN ${studentIds}`);
    await q(`DELETE FROM leads WHERE center_id IN (:ids)`);
    await q(`DELETE FROM lead_sources WHERE center_id IN (:ids)`);
    for (const tbl of ['parents', 'courses', 'expenses', 'teacher_attendance_records', 'teacher_attendance_locations', 'teacher_commissions', 'notifications', 'academy_settings', 'audit_logs', 'activity_logs', 'sms_logs', 'notification_templates', 'auto_notification_configs', 'auto_notification_logs']) {
      const exists = await sel(`SELECT 1 FROM information_schema.columns WHERE table_name = :tbl AND column_name = 'center_id'`, { tbl }, t);
      if (exists.length) await q(`DELETE FROM "${tbl}" WHERE center_id IN (:ids)`);
    }
    await q(`DELETE FROM students WHERE center_id IN (:ids)`);
    await q(`DELETE FROM groups WHERE center_id IN (:ids)`);
    await q(`DELETE FROM teachers WHERE center_id IN (:ids)`);
    await q(`DELETE FROM rooms WHERE center_id IN (:ids)`);
    await q(`DELETE FROM admin WHERE center_id IN (:ids)`);
    await q(`DELETE FROM education_centers WHERE id IN (:ids)`);
  });
  console.log(`Removed demo center(s): ${ids.join(', ')}`);
}

/* --------------------------------------------------------------------- seed */
async function create() {
  const existing = await sel(`SELECT id FROM education_centers WHERE features->>'demo' = 'true'`);
  if (existing.length) { console.error(`Demo center already exists (id ${existing[0].id}). Use --reset to recreate it.`); process.exit(1); }
  const t0 = Date.now();
  const now = new Date();

  await db.transaction(async (t) => {
    /* center */
    const [tariff] = await sel(`SELECT id FROM tariffs ORDER BY price_1month DESC NULLS LAST, id DESC LIMIT 1`, {}, t);
    const [center] = await sel(
      `INSERT INTO education_centers (name, location, phone, balance, is_active, tariff_id, tariff_duration, tariff_started_at, tariff_ends_at, call_center_enabled, features, salary_visible, created_at, updated_at)
       VALUES (:name, 'Toshkent sh., Chilonzor tumani, 9-kvartal, 14-uy', '+998 00 100 00 00', 0, true, :tariff, 12, :started, :ends, true, '{"demo": true}', true, :created, NOW()) RETURNING id`,
      { name: CENTER_NAME, tariff: tariff ? tariff.id : null, started: new Date(OPENED), ends: new Date('2027-06-01'), created: new Date('2026-05-20') }, t,
    );
    const C = Number(center.id);
    log(`center #${C} ${CENTER_NAME}`);

    /* staff */
    const dirHash = await bcrypt.hash(DIRECTOR_PASSWORD, 10);
    const staffHash = await bcrypt.hash(STAFF_PASSWORD, 10);
    const allPerms = JSON.stringify({ dashboard: true, students: true, teachers: true, parents: true, groups: true, attendance: true, rooms: true, payments: true, crm: true, notifications: true, telegram: true, reports: true, admins: false, monitoring: false });
    const cashierPerms = JSON.stringify({ dashboard: true, students: true, teachers: false, parents: true, groups: true, attendance: true, rooms: false, payments: true, crm: false, notifications: false, telegram: false, reports: false, admins: false, monitoring: false });
    await insert('admin', ['full_name', 'email', 'password', 'phone_number', 'role', 'permissions', 'center_id'], [
      { full_name: 'Jasur Raximov', email: `demo.director.${C}@kelajak.uz`, password: dirHash, phone_number: '+998000000001', role: 'director', permissions: null, center_id: C },
      { full_name: 'Madina Yusupova', email: `demo.admin.${C}@kelajak.uz`, password: staffHash, phone_number: '+998000000002', role: 'admin', permissions: allPerms, center_id: C },
      { full_name: 'Sardor Aliyev', email: `demo.kassa.${C}@kelajak.uz`, password: staffHash, phone_number: '+998000000003', role: 'admin', permissions: cashierPerms, center_id: C },
    ], t);
    const admins = await sel(`SELECT id, phone_number FROM admin WHERE center_id = :C ORDER BY id`, { C }, t);
    const directorId = Number(admins[0].id);
    const staffIds = admins.map((a) => Number(a.id));

    await insert('rooms', ['name', 'capacity', 'center_id', 'created_at', 'updated_at'], ROOMS.map(([name, capacity]) => ({ name, capacity, center_id: C, created_at: now, updated_at: now })), t);
    const rooms = await sel(`SELECT id, name FROM rooms WHERE center_id = :C ORDER BY id`, { C }, t);

    await insert('teachers', ['first_name', 'last_name', 'gmail', 'phone_number', 'password', 'age', 'teacher_type', 'center_id'],
      TEACHERS.map(([f, l, type], i) => ({ first_name: f, last_name: l, gmail: `demo.t${i + 1}.${C}@kelajak.uz`, phone_number: `+9980001${String(i + 1).padStart(4, '0')}`, password: STAFF_PASSWORD, age: String(between(24, 46)), teacher_type: type, center_id: C })), t);
    const teachers = await sel(`SELECT id FROM teachers WHERE center_id = :C ORDER BY id`, { C }, t);
    await insert('teacher_commissions', ['teacher_id', 'percentage', 'center_id', 'created_at', 'updated_at'],
      teachers.slice(0, 12).map((tr) => ({ teacher_id: tr.id, percentage: pick([35, 40, 40, 45, 50]), center_id: C, created_at: now, updated_at: now })), t);
    log(`${admins.length} admins, ${teachers.length} teachers, ${rooms.length} rooms`);

    /* groups and lessons */
    await insert('groups', ['name', 'teacher_id', 'support_teacher_id', 'room_id', 'monthly_price', 'parity', 'center_id', 'created_at', 'updated_at'],
      GROUPS.map(([name, ti, si, ri, price, parity, , , start]) => ({ name, teacher_id: teachers[ti].id, support_teacher_id: si === null ? null : teachers[si].id, room_id: rooms[ri].id, monthly_price: price, parity, center_id: C, created_at: parseKey(start), updated_at: now })), t);
    const groupRows = await sel(`SELECT id, name FROM groups WHERE center_id = :C ORDER BY id`, { C }, t);
    const groups = GROUPS.map((g, i) => ({ id: Number(groupRows[i].id), name: g[0], price: g[4], parity: g[5], startTime: g[6], endTime: g[7], start: g[8], weight: g[9], roomId: rooms[g[3]].id, teacherIdx: g[1] }));

    const days = { odd: [1, 3, 5], even: [2, 4, 6] };
    const lessonRows = [];
    for (const g of groups) {
      for (let k = g.start; k <= LAST_LESSON; k = addDays(k, 1)) {
        if (days[g.parity].includes(parseKey(k).getDay())) {
          lessonRows.push({ group_id: g.id, room_id: g.roomId, date: utcMidnight(k), time: `${g.startTime}:00`, start_time: `${g.startTime}:00`, end_time: `${g.endTime}:00`, parity: g.parity });
        }
      }
    }
    await insert('group_lessons', ['group_id', 'room_id', 'date', 'time', 'start_time', 'end_time', 'parity'], lessonRows, t);
    const lessons = await sel(`SELECT id, group_id, to_char(date AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day FROM group_lessons WHERE group_id IN (:ids) ORDER BY date`, { ids: groups.map((g) => g.id) }, t);
    const lessonsByGroup = new Map(groups.map((g) => [g.id, []]));
    for (const l of lessons) lessonsByGroup.get(Number(l.group_id)).push({ id: Number(l.id), day: l.day });
    log(`${groups.length} groups, ${lessons.length} lessons`);

    /* students */
    const people = [];
    for (let i = 0; i < STUDENTS; i++) {
      const female = chance(0.52);
      const family = pick(FAMILY);
      people.push({
        first_name: female ? pick(FEMALE) : pick(MALE), last_name: surname(family, female), family, female,
        age: weighted([[between(9, 12), 1], [between(13, 17), 5], [between(18, 24), 3], [between(25, 34), 1]]),
        phone_number: `+99800${String(2000000 + i).padStart(7, '0')}`,
        password: String(between(100000, 999999)),
        reliability: weighted([[0.97, 4], [0.92, 4], [0.86, 2], [0.75, 1]]),
        payer: weighted([['good', 72], ['late', 16], ['debtor', 12]]),
        atRisk: chance(0.03),
      });
    }

    // Group membership: weighted by group popularity; 12% study in a second group.
    const weights = groups.map((g) => g.weight);
    const totalW = weights.reduce((a, b) => a + b, 0);
    const memberships = [];
    const order = shuffle([...people.keys()]);
    let cursor = 0;
    groups.forEach((g, gi) => {
      const n = gi === groups.length - 1 ? order.length - cursor : Math.round((STUDENTS * weights[gi]) / totalW);
      for (let j = 0; j < n && cursor < order.length; j++) memberships.push({ person: order[cursor++], group: g });
    });
    for (const p of people.keys()) {
      if (!chance(0.12)) continue;
      const g = pick(groups);
      if (memberships.some((m) => m.person === p && m.group === g)) continue;
      memberships.push({ person: p, group: g, second: true });
    }
    for (const m of memberships) {
      const g = m.group;
      const latest = addDays(TODAY, -7) < g.start ? g.start : addDays(TODAY, -7);
      const spanDays = Math.max(0, (parseKey(latest) - parseKey(g.start)) / 86400000);
      m.joined = chance(m.second ? 0.3 : 0.55) ? g.start : addDays(g.start, Math.floor(Math.pow(rnd(), 1.7) * spanDays));
      // ~6% left in a past month (never in the current month, so every page agrees).
      if (chance(0.06) && monthOf(m.joined) < CURRENT_MONTH) {
        const lastAllowed = addDays(`${CURRENT_MONTH}-01`, -1);
        const earliest = addDays(m.joined, 20);
        if (earliest < lastAllowed) {
          const span = (parseKey(lastAllowed) - parseKey(earliest)) / 86400000;
          m.left = addDays(earliest, Math.floor(rnd() * span));
        }
      }
    }
    for (const p of people) p.primary = null;
    for (const m of memberships) if (!m.second && people[m.person].primary === null) people[m.person].primary = m.group.id;

    await insert('students', ['first_name', 'last_name', 'age', 'phone_number', 'password', 'isActive', 'group_id', 'center_id'],
      people.map((p) => ({ first_name: p.first_name, last_name: p.last_name, age: p.age, phone_number: p.phone_number, password: p.password, isActive: true, group_id: p.primary, center_id: C })), t);
    const studentRows = await sel(`SELECT id, phone_number FROM students WHERE center_id = :C`, { C }, t);
    const idByPhone = new Map(studentRows.map((s) => [s.phone_number, Number(s.id)]));
    people.forEach((p) => { p.id = idByPhone.get(p.phone_number); });
    await insert('group_students', ['group_id', 'student_id', 'joined_date', 'left_date', 'is_trial'],
      memberships.map((m) => ({ group_id: m.group.id, student_id: people[m.person].id, joined_date: utcMidnight(m.joined), left_date: m.left ? utcMidnight(m.left) : null, is_trial: false })), t);
    log(`${people.length} students, ${memberships.length} group places (${memberships.filter((m) => m.left).length} left)`);

    /* attendance */
    const todayGroups = groups.filter((g) => lessonsByGroup.get(g.id).some((l) => l.day === TODAY));
    const todayMode = new Map(todayGroups.map((g, i) => [g.id, i % 5 === 4 ? 'none' : i % 5 === 3 ? 'partial' : 'full']));
    const attendance = [];
    for (const m of memberships) {
      const p = people[m.person];
      const ls = lessonsByGroup.get(m.group.id).filter((l) => l.day >= m.joined && (!m.left || l.day < m.left) && l.day <= TODAY);
      const riskFrom = p.atRisk ? ls.length - between(3, 6) : Infinity;
      ls.forEach((l, idx) => {
        if (l.day === TODAY) {
          const mode = todayMode.get(m.group.id);
          if (mode === 'none' || (mode === 'partial' && chance(0.35))) return;
        }
        const present = idx >= riskFrom ? false : chance(p.reliability);
        const stamp = at(l.day, 20, 30);
        attendance.push({ group_id: m.group.id, student_id: p.id, lesson_id: l.id, date: l.day, is_present: present, reason: !present && chance(0.3) ? pick(['Kasal', 'Oilaviy sabab', 'Safarda', 'Imtihonda', 'Ogohlantirgan']) : null, createdAt: stamp, updatedAt: stamp });
      });
    }
    await insert('attendances', ['group_id', 'student_id', 'lesson_id', 'date', 'is_present', 'reason', 'createdAt', 'updatedAt'], attendance, t);
    log(`${attendance.length} attendance marks (${todayGroups.length} groups have a lesson today)`);

    /* payments: same pricing rule as the backend (prorated by lessons on join/leave) */
    const payments = [];
    const method = () => weighted([['naqt', 45], ['karta', 25], ['click', 20], ['yarim_naqt_yarim_karta', 10]]);
    const roundUp = (n) => Math.ceil(n / 1000) * 1000;
    const priceFor = (g, m, mk) => {
      const inMonth = lessonsByGroup.get(g.id).filter((l) => monthOf(l.day) === mk);
      if (!inMonth.length) return 0;
      const per = g.price / inMonth.length;
      let price = g.price;
      if (m.joined > `${mk}-01` && monthOf(m.joined) === mk) price = Math.round(per * inMonth.filter((l) => l.day >= m.joined).length);
      if (m.left && monthOf(m.left) === mk) price = Math.min(price, Math.round(per * inMonth.filter((l) => l.day < m.left).length));
      return price;
    };
    const lastDayOf = (mk) => { const [y, mo] = mk.split('-').map(Number); return `${mk}-${pad(new Date(y, mo, 0).getDate())}`; };
    const pay = (p, m, mk, amount, status, day) => {
      const type = method();
      const cash = type === 'yarim_naqt_yarim_karta' ? Math.round(amount * pick([0.4, 0.5, 0.6]) / 1000) * 1000 : null;
      const paidAt = at(day, between(9, 19), between(0, 59));
      payments.push({
        student_id: p.id, group_id: m.group.id, amount, month: Number(mk.slice(5, 7)), year: Number(mk.slice(0, 4)), status,
        paid_at: paidAt, payment_type: type, cash_amount: cash, card_amount: cash === null ? null : amount - cash,
        note: status === 'partial' && chance(0.4) ? pick(['Qolganini oy oxirida', 'Keyingi hafta toʻlaydi', 'Ota-onasi bilan kelishildi']) : null,
        created_by: pick(staffIds), center_id: C, created_at: paidAt, updated_at: paidAt, cancelled_at: null,
      });
    };
    let todayCount = 0;
    for (const m of memberships) {
      const p = people[m.person];
      const lastMonth = m.left ? monthOf(m.left) : CURRENT_MONTH;
      for (const mk of monthKeys(monthOf(m.joined), lastMonth)) {
        const price = priceFor(m.group, m, mk);
        if (price <= 0) continue;
        const isCurrent = mk === CURRENT_MONTH;
        const first = monthOf(m.joined) === mk ? m.joined : `${mk}-01`;
        const lastDay = isCurrent ? TODAY : lastDayOf(mk);
        const dayIn = (from, to) => { const a = from > lastDay ? lastDay : from; const b = to > lastDay ? lastDay : to; const span = Math.max(0, (parseKey(b) - parseKey(a)) / 86400000); return addDays(a, Math.floor(rnd() * (span + 1))); };
        const full = roundUp(price);
        const part = Math.max(10000, Math.round((price * pick([0.4, 0.5, 0.6, 0.7])) / 10000) * 10000);
        const roll = rnd();
        if (p.payer === 'good') {
          if (isCurrent && roll > 0.86) continue; // not yet this month
          let day = dayIn(first, addDays(first, 11));
          if (isCurrent && todayCount < 40 && chance(0.03)) { day = TODAY; todayCount++; }
          pay(p, m, mk, full, 'paid', day);
        } else if (p.payer === 'late') {
          if (isCurrent && roll > 0.7) continue;
          if (roll < (isCurrent ? 0.25 : 0.6)) pay(p, m, mk, full, 'paid', dayIn(addDays(first, 9), addDays(first, 27)));
          else {
            pay(p, m, mk, part, 'partial', dayIn(addDays(first, 3), addDays(first, 15)));
            if (!isCurrent && chance(0.55)) pay(p, m, mk, Math.max(0, full - part), 'paid', dayIn(addDays(first, 16), addDays(first, 29)));
          }
        } else {
          if (roll < (isCurrent ? 0.8 : 0.5)) continue; // owes
          if (roll < (isCurrent ? 0.95 : 0.8)) pay(p, m, mk, part, 'partial', dayIn(addDays(first, 5), addDays(first, 25)));
          else pay(p, m, mk, full, 'paid', dayIn(addDays(first, 10), addDays(first, 28)));
        }
      }
    }
    // A few payments recorded by mistake and cancelled the same day.
    for (const src of shuffle(payments.filter((x) => x.status === 'paid')).slice(0, 7)) {
      const at2 = new Date(src.paid_at.getTime() + 25 * 60000);
      payments.push({ ...src, paid_at: src.paid_at, created_at: src.paid_at, updated_at: at2, cancelled_at: at2, note: 'Xato kiritilgan, bekor qilindi' });
    }
    await insert('payments', ['student_id', 'group_id', 'amount', 'month', 'year', 'status', 'paid_at', 'payment_type', 'cash_amount', 'card_amount', 'note', 'created_by', 'center_id', 'created_at', 'updated_at', 'cancelled_at'], payments, t);
    const [{ sum }] = await sel(`SELECT COALESCE(SUM(amount), 0)::bigint AS sum FROM payments WHERE center_id = :C AND cancelled_at IS NULL AND status IN ('paid','partial')`, { C }, t);
    await db.query(`UPDATE education_centers SET balance = :sum WHERE id = :C`, { replacements: { sum, C }, transaction: t });
    log(`${payments.length} payments (${todayCount} today), balance ${Number(sum).toLocaleString('ru-RU')} so'm`);

    /* receipts for the last 45 days of payments */
    const recent = await sel(`SELECT id, amount, paid_at, created_by FROM payments WHERE center_id = :C AND cancelled_at IS NULL AND paid_at >= :since ORDER BY paid_at`, { C, since: parseKey(addDays(TODAY, -45)) }, t);
    let seq = 0;
    await insert('receipts', ['receipt_number', 'payment_id', 'amount', 'discount', 'penalty', 'total', 'status', 'center_id', 'printed_by', 'print_attempts', 'printed_at', 'created_at', 'updated_at'],
      recent.map((r) => { const d = new Date(r.paid_at); const printed = new Date(d.getTime() + 60000); return { receipt_number: `KA${C}-${key(d).replace(/-/g, '').slice(2)}-${String(++seq).padStart(5, '0')}`, payment_id: r.id, amount: r.amount, discount: 0, penalty: 0, total: r.amount, status: 'printed', center_id: C, printed_by: r.created_by, print_attempts: 1, printed_at: printed, created_at: printed, updated_at: printed }; }), t);
    log(`${recent.length} receipts`);

    /* parents (12% of families have two children here) */
    const parentRows = [];
    const links = [];
    const byFamily = new Map();
    people.forEach((p, i) => { if (chance(0.88)) { const k = p.family; if (!byFamily.has(k)) byFamily.set(k, []); byFamily.get(k).push(i); } });
    let pseq = 0;
    for (const [family, members] of byFamily) {
      const queue = shuffle([...members]);
      while (queue.length) {
        const kids = [queue.pop()];
        if (queue.length && chance(0.12)) kids.push(queue.pop());
        const mother = chance(0.55);
        const ph = `+99800${String(5000000 + ++pseq).padStart(7, '0')}`;
        parentRows.push({ first_name: mother ? pick(FEMALE) : pick(MALE), last_name: surname(family, mother), phone_number: ph, password: String(between(100000, 999999)), center_id: C, created_at: now, updated_at: now, kids });
      }
    }
    await insert('parents', ['first_name', 'last_name', 'phone_number', 'password', 'center_id', 'created_at', 'updated_at'], parentRows, t);
    const parentIds = new Map((await sel(`SELECT id, phone_number FROM parents WHERE center_id = :C`, { C }, t)).map((r) => [r.phone_number, Number(r.id)]));
    for (const pr of parentRows) for (const k of pr.kids) links.push({ parent_id: parentIds.get(pr.phone_number), student_id: people[k].id, created_at: now });
    await insert('parent_students', ['parent_id', 'student_id', 'created_at'], links, t);
    log(`${parentRows.length} parents linked to ${links.length} students`);

    /* CRM */
    const SOURCES = [['Instagram reklama', 'instagram'], ['Telegram kanal', 'telegram'], ['Tanish-bilish tavsiyasi', 'referral'], ['Google qidiruv', 'google'], ['Flayer va banner', 'offline']];
    await insert('lead_sources', ['center_id', 'name', 'platform', 'code', 'is_active', 'createdAt', 'updatedAt'],
      SOURCES.map(([name, platform], i) => ({ center_id: C, name, platform, code: `kelajak${C}-${platform}-${i + 1}`, is_active: true, createdAt: now, updatedAt: now })), t);
    const sources = await sel(`SELECT id, platform FROM lead_sources WHERE center_id = :C ORDER BY id`, { C }, t);
    const COURSES = ['IELTS', 'General English', 'Kids English', 'Matematika', 'Kimyo va Biologiya', 'Fizika', 'Koreys tili', 'Python dasturlash'];
    await insert('courses', ['center_id', 'name', 'created_at', 'updated_at'], COURSES.map((name) => ({ center_id: C, name, created_at: now, updated_at: now })), t);
    const recentStudents = memberships.filter((m) => m.joined >= addDays(TODAY, -60)).map((m) => people[m.person]);
    const leads = [];
    for (let i = 0; i < 230; i++) {
      const female = chance(0.5);
      const created = at(addDays(TODAY, -Math.floor(Math.pow(rnd(), 1.3) * 75)), between(9, 21), between(0, 59));
      const status = weighted([['new', 14], ['contacted', 20], ['interested', 15], ['not_interested', 11], ['trial_registered', 13], ['enrolled', 20], ['archived', 7]]);
      const src = weighted(sources.map((s, j) => [s, [40, 25, 18, 10, 7][j]]));
      const enrolledStudent = status === 'enrolled' && recentStudents.length ? recentStudents[i % recentStudents.length] : null;
      leads.push({
        center_id: C,
        first_name: enrolledStudent ? enrolledStudent.first_name : female ? pick(FEMALE) : pick(MALE),
        last_name: enrolledStudent ? enrolledStudent.last_name : surname(pick(FAMILY), female),
        phone_number: `+99800${String(7000000 + i).padStart(7, '0')}`,
        comment: chance(0.4) ? pick(['Kechki guruh kerak', 'Narxini soʻradi', 'Imtihonga 3 oy qoldi', 'Ukasi ham qatnashmoqchi', 'Onlayn variant bormi?']) : null,
        status, source_id: src.id, source_platform: src.platform, courses: pick(COURSES),
        callback_date: ['contacted', 'interested'].includes(status) ? addDays(TODAY, between(-2, 7)) : null,
        contacted_at: status === 'new' ? null : new Date(created.getTime() + between(1, 48) * 3600000),
        trial_group_id: status === 'trial_registered' ? pick(groups).id : null,
        student_id: enrolledStudent ? enrolledStudent.id : null,
        created_at: created, updatedAt: created,
      });
    }
    await insert('leads', ['center_id', 'first_name', 'last_name', 'phone_number', 'comment', 'status', 'source_id', 'source_platform', 'courses', 'callback_date', 'contacted_at', 'trial_group_id', 'student_id', 'created_at', 'updatedAt'], leads, t);
    log(`${leads.length} leads, ${sources.length} sources, ${COURSES.length} courses`);

    /* expenses */
    const expenses = [];
    for (const mk of monthKeys(monthOf(OPENED), CURRENT_MONTH)) {
      const d = (dd) => { const k = `${mk}-${pad(dd)}`; return k > TODAY ? TODAY : k; };
      expenses.push({ amount: 12000000, description: 'Bino ijarasi', date: d(1) });
      expenses.push({ amount: between(14, 26) * 100000, description: 'Kommunal toʻlovlar (svet, gaz, suv)', date: d(10) });
      expenses.push({ amount: 650000, description: 'Internet va telefon', date: d(5) });
      expenses.push({ amount: between(28, 55) * 100000, description: 'Instagram va Telegram reklama', date: d(3) });
      expenses.push({ amount: 1500000, description: 'Tozalash xizmati', date: d(25) });
      if (chance(0.6)) expenses.push({ amount: between(8, 40) * 100000, description: pick(['Proyektor va doska', 'Kanselyariya', 'Kitoblar va testlar', 'Konditsioner taʻmiri', 'Mebel (stol, stul)']), date: d(between(6, 24)) });
    }
    await insert('expenses', ['amount', 'description', 'date', 'created_by', 'center_id', 'created_at', 'updated_at'], expenses.map((e) => ({ ...e, created_by: directorId, center_id: C, created_at: parseKey(e.date), updated_at: parseKey(e.date) })), t);
    log(`${expenses.length} expenses`);

    /* teacher check-ins (geolocation) for this month */
    const [loc] = await sel(`INSERT INTO teacher_attendance_locations (center_id, name, latitude, longitude, address, radius, is_active, created_at, updated_at)
      VALUES (:C, 'Kelajak Akademiyasi · Chilonzor', 41.2856, 69.2041, 'Chilonzor tumani, 9-kvartal, 14-uy', 150, true, NOW(), NOW()) RETURNING id`, { C }, t);
    const checks = [];
    groups.forEach((g) => {
      const tid = teachers[g.teacherIdx].id;
      for (const l of lessonsByGroup.get(g.id)) {
        if (monthOf(l.day) !== CURRENT_MONTH || l.day > TODAY) continue;
        if (checks.some((c) => c.teacher_id === tid && c.date === l.day)) continue;
        const [h, mi] = g.startTime.split(':').map(Number);
        const inAt = at(l.day, h, mi); inAt.setMinutes(inAt.getMinutes() - between(5, 25));
        const outAt = l.day === TODAY ? null : at(l.day, Number(g.endTime.slice(0, 2)), Number(g.endTime.slice(3)) + between(5, 30));
        const lat = 41.2856 + (rnd() - 0.5) * 0.0006; const lng = 69.2041 + (rnd() - 0.5) * 0.0006;
        checks.push({ teacher_id: tid, location_id: loc.id, center_id: C, check_in: inAt, check_out: outAt, check_in_latitude: lat, check_in_longitude: lng, check_out_latitude: outAt ? lat : null, check_out_longitude: outAt ? lng : null, distance: between(4, 60), status: outAt ? 'checked_out' : 'checked_in', date: l.day, created_at: inAt, updated_at: outAt || inAt });
      }
    });
    await insert('teacher_attendance_records', ['teacher_id', 'location_id', 'center_id', 'check_in', 'check_out', 'check_in_latitude', 'check_in_longitude', 'check_out_latitude', 'check_out_longitude', 'distance', 'status', 'date', 'created_at', 'updated_at'], checks, t);
    log(`${checks.length} teacher check-ins`);

    /* receipt header and center contacts */
    await db.query(`INSERT INTO academy_settings (center_id, academy_name, address, phone1, phone2, telegram_bot_link, instagram, working_hours, receipt_header, receipt_footer, receipt_thank_you_text, created_at, updated_at)
      VALUES (:C, :name, 'Toshkent sh., Chilonzor tumani, 9-kvartal, 14-uy', '+998 00 100 00 00', '+998 00 100 00 01', 'https://t.me/kelajak_demo_bot', '@kelajak.akademiyasi', 'Du-Sha 08:00-21:00', 'Kelajak Akademiyasi', 'Toʻlov uchun rahmat! Chekni saqlab qoʻying.', 'Bilim kelajak kaliti!', NOW(), NOW())`,
      { replacements: { C, name: CENTER_NAME }, transaction: t });

    /* a few recent notifications for the director */
    const notes = [
      ['Yangi toʻlov qabul qilindi', 'Kassaga bugun yangi toʻlovlar tushdi.', '/payments/today'],
      ['Yangi lead: Instagram', 'Instagram reklamasidan yangi ariza keldi.', '/leads'],
      ['Davomat belgilanmagan', 'Bugungi darslardan birida davomat hali belgilanmagan.', '/attendance'],
      ['Qarzdorlik eslatmasi', 'Bu oy toʻlamaganlar roʻyxati tayyor.', '/payments'],
      ['Oʻqituvchi kechikdi', 'Bugun bir oʻqituvchi darsga 15 daqiqa kech keldi.', '/teacher-attendance/records'],
      ['Sinov darsi', 'Ertaga 3 ta yangi oʻquvchi sinov darsiga yozildi.', '/leads/trial'],
    ];
    await insert('notifications', ['user_id', 'role', 'title', 'description', 'link', 'is_read', 'sender_type', 'center_id', 'createdAt', 'updatedAt'],
      notes.map(([title, description, link], i) => { const c = new Date(Date.now() - i * 5 * 3600000); return { user_id: directorId, role: 'admin', title, description, link, is_read: i > 2, sender_type: 'system', center_id: C, createdAt: c, updatedAt: c }; }), t);

    console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(1)}s. Demo center id: ${C}. Logins: scripts/DEMO.md`);
  });
}

(async () => {
  try {
    const arg = process.argv[2];
    if (arg === '--remove') await remove();
    else if (arg === '--reset') { await remove(); await create(); }
    else await create();
  } catch (e) {
    console.error('Seed failed, nothing was written:', e.message);
    if (e.parent?.detail) console.error('  detail:', e.parent.detail);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
})();
