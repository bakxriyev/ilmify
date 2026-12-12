// k6 load test for the TEST backend only (BASE, default http://127.0.0.1:4001 on DB ilmify_load).
// Synthetic users from seed.sql: centers 1001..1100; password load1234 (students/teachers/parents), admins demo seed hash.
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';

const BASE = __ENV.BASE || 'http://127.0.0.1:4001';
// BASES=comma list spreads requests over several backend copies (stands in for a load balancer).
const BASES = (__ENV.BASES || BASE).split(',');
const PEAK = Number(__ENV.PEAK || 300);
const HOLD = __ENV.HOLD || '2m';
const ADMIN_PW = __ENV.ADMIN_PW || 'demo1234';
const errors = new Rate('app_errors');
// k6 only allows metrics declared in the init context, so every endpoint gets its trend up front.
const NAMES = ['student_profile','features','monthly_grid','group_students','student_marks','student_overview','notifications','debts',
  'teacher_groups','today_status','group_marks','lessons','children','dash_stats','dash_monthly_att','dash_recent','dash_growth',
  'admin_groups','admin_students','admin_payments','payments_stats'];
const byName = Object.fromEntries(NAMES.map((n) => [n, new Trend(`ep_${n}`, true)]));
const trend = (n) => byName[n];

export const options = {
  setupTimeout: '5m',
  scenarios: {
    users: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: Math.round(PEAK / 3) },
        { duration: '30s', target: PEAK },
        { duration: HOLD, target: PEAK },
        { duration: '15s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<800'],
    app_errors: ['rate<0.01'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const pad = (n, w) => String(n).padStart(w, '0');
const json = { headers: { 'Content-Type': 'application/json' } };

function login(path, phone, pw) {
  const r = http.post(`${BASE}${path}`, JSON.stringify({ phone_number: phone, password: pw }), json);
  if (r.status !== 200 && r.status !== 201) return null;
  return r.json('access_token');
}

export function setup() {
  const students = [];
  const teachers = [];
  const parents = [];
  const admins = [];
  for (let i = 0; i < 300; i++) {
    const c = (i % 100) + 1;
    const s = ((i * 37) % 600) + 1;
    const token = login('/api/student-auth/login', `+99870${pad(c, 3)}${pad(s, 4)}`, 'load1234');
    if (token) students.push({ token, id: 10000000 + c * 1000 + s, group: 10000000 + c * 100 + Math.floor((s - 1) / 15) + 1 });
  }
  for (let i = 0; i < 100; i++) {
    const c = i + 1;
    const t = (i % 10) + 1;
    const token = login('/teachers/login', `+99871${pad(c, 3)}${pad(t, 4)}`, 'load1234');
    if (token) teachers.push({ token, id: 10000000 + c * 100 + t, groups: [t, t + 10, t + 20, t + 30].map((g) => 10000000 + c * 100 + g) });
  }
  for (let i = 0; i < 100; i++) {
    const c = i + 1;
    const s = ((i * 53) % 600) + 1;
    const token = login('/parents/login', `+99872${pad(c, 3)}${pad(s, 4)}`, 'load1234');
    if (token) parents.push({ token, id: 10000000 + c * 1000 + s, child: 10000000 + c * 1000 + s });
  }
  for (let c = 1; c <= 100; c++) {
    const token = login('/admin/login/phone', `+99873${pad(c, 3)}0001`, ADMIN_PW);
    if (token) admins.push({ token, center: 1000 + c });
  }
  console.log(`logged in: students=${students.length} teachers=${teachers.length} parents=${parents.length} admins=${admins.length}`);
  return { students, teachers, parents, admins };
}

function get(name, url, token) {
  const r = http.get(`${BASES[(__VU + __ITER) % BASES.length]}${url}`, { headers: { Authorization: `Bearer ${token}` }, tags: { name } });
  trend(name).add(r.timings.duration);
  const ok = r.status >= 200 && r.status < 300;
  errors.add(!ok);
  if (!ok && __ITER < 2) console.warn(`${name} -> ${r.status} ${String(r.body).slice(0, 120)}`);
  return r;
}

const pick = (a) => a[Math.floor(Math.random() * a.length)];

function student(d) {
  const u = pick(d.students);
  group('student', () => {
    get('student_profile', `/students/${u.id}`, u.token);
    get('features', '/features/me', u.token);
    get('monthly_grid', `/attendances/group/${u.group}/monthly?year=2026&month=12`, u.token);
    sleep(1);
    get('group_students', `/groups/${u.group}/students`, u.token);
    get('student_marks', '/lms/student/marks?month=2026-12', u.token);
    get('student_overview', '/lms/student/overview', u.token);
    sleep(1);
    get('notifications', `/notifications/user/${u.id}?role=student`, u.token);
    get('debts', `/payments/debts/${u.id}`, u.token);
  });
}

function teacher(d) {
  const u = pick(d.teachers);
  const g = pick(u.groups);
  group('teacher', () => {
    get('teacher_groups', `/teachers/${u.id}/groups`, u.token);
    get('today_status', '/attendances/today-status', u.token);
    sleep(1);
    get('monthly_grid', `/attendances/group/${g}/monthly?year=2026&month=12`, u.token);
    get('group_students', `/groups/${g}/students`, u.token);
    get('group_marks', `/lms/marks/groups/${g}?month=2026-12`, u.token);
    get('lessons', `/lessons/group/${g}`, u.token);
  });
}

function parent(d) {
  const u = pick(d.parents);
  group('parent', () => {
    get('children', `/parents/${u.id}/children`, u.token);
    get('debts', `/payments/debts/${u.child}`, u.token);
  });
}

function admin(d) {
  const u = pick(d.admins);
  group('admin', () => {
    get('dash_stats', '/dashboard/stats', u.token);
    get('dash_monthly_att', '/dashboard/monthly-attendance', u.token);
    get('dash_recent', '/dashboard/recent-activities', u.token);
    get('dash_growth', '/dashboard/student-growth', u.token);
    sleep(1);
    get('admin_groups', '/groups', u.token);
    get('admin_students', '/students?page=1&limit=20', u.token);
    get('admin_payments', '/payments?month=12&year=2026', u.token);
    get('payments_stats', '/payments/stats?month=12&year=2026', u.token);
  });
}

export default function (d) {
  const r = Math.random();
  if (r < 0.6) student(d);
  else if (r < 0.8) teacher(d);
  else if (r < 0.9) parent(d);
  else admin(d);
  sleep(1 + Math.random() * 2);
}
