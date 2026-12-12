-- Load-test data for ilmify_load ONLY (never the real ilmify DB): 100 synthetic centers.
-- Per center: 1 admin, 10 teachers, 8 rooms, 40 groups x 15 students = 600 students, 1 parent each.
-- Lessons Jun..Dec 2026 on odd/even days, attendance for past lessons, 7 months of payments, 30 notifications per student.
\set ON_ERROR_STOP on
\timing on
BEGIN;

INSERT INTO education_centers (id, name, location, phone, logo, balance, is_active, public_lead_token, tariff_id, trial_ends_at,
  tariff_duration, tariff_price, tariff_started_at, tariff_ends_at, call_center_enabled, features, server_cost, created_at, updated_at, salary_visible)
SELECT 1000 + c, 'Yuk test markazi ' || c, location, phone, NULL, balance, true, gen_random_uuid(), tariff_id, trial_ends_at,
  tariff_duration, tariff_price, tariff_started_at, tariff_ends_at, call_center_enabled, features, server_cost, now(), now(), salary_visible
FROM education_centers e, generate_series(1, 100) c WHERE e.id = 5;

INSERT INTO admin (id, full_name, email, password, phone_number, role, permissions, center_id)
SELECT 10000000 + c, 'Yuk admin ' || c, 'load.admin' || c || '@test.local', a.password,
  '+99873' || lpad(c::text, 3, '0') || '0001', a.role, a.permissions, 1000 + c
FROM admin a, generate_series(1, 100) c WHERE a.id = 11;

INSERT INTO teachers (id, first_name, last_name, gmail, phone_number, password, teacher_type, center_id)
SELECT 10000000 + c * 100 + t, 'Ustoz' || t, 'Markaz' || c, 'load.t' || c || '.' || t || '@test.local',
  '+99871' || lpad(c::text, 3, '0') || lpad(t::text, 4, '0'), 'load1234', 'MAIN_TEACHER', 1000 + c
FROM generate_series(1, 100) c, generate_series(1, 10) t;

INSERT INTO rooms (id, name, capacity, center_id, created_at, updated_at)
SELECT 10000000 + c * 100 + r, r || '-xona', 16, 1000 + c, now(), now()
FROM generate_series(1, 100) c, generate_series(1, 8) r;

INSERT INTO groups (id, name, teacher_id, level_id, room_id, monthly_price, created_at, updated_at, center_id, parity, subject)
SELECT 10000000 + c * 100 + g, 'Guruh ' || g, 10000000 + c * 100 + ((g - 1) % 10) + 1, ((g - 1) % 6) + 1,
  10000000 + c * 100 + ((g - 1) % 8) + 1, 600000, now(), now(), 1000 + c,
  (CASE WHEN g % 2 = 1 THEN 'odd' ELSE 'even' END)::enum_groups_parity, 'english'
FROM generate_series(1, 100) c, generate_series(1, 40) g;

INSERT INTO students (id, first_name, last_name, age, phone_number, password, "isActive", percentage, group_id, center_id)
SELECT 10000000 + c * 1000 + s, 'Oquvchi' || s, 'Markaz' || c, 14 + s % 10,
  '+99870' || lpad(c::text, 3, '0') || lpad(s::text, 4, '0'), 'load1234', true, 0,
  10000000 + c * 100 + ((s - 1) / 15) + 1, 1000 + c
FROM generate_series(1, 100) c, generate_series(1, 600) s;

INSERT INTO group_students (group_id, student_id, joined_date)
SELECT group_id, id, '2026-06-01' FROM students WHERE id >= 10000000;

INSERT INTO parents (id, first_name, last_name, phone_number, password, center_id, created_at, updated_at)
SELECT id, 'Ota', last_name, '+99872' || substr(phone_number, 7), 'load1234', center_id, now(), now()
FROM students WHERE id >= 10000000;

INSERT INTO parent_students (parent_id, student_id, created_at)
SELECT id, id, now() FROM students WHERE id >= 10000000;

-- odd groups: Mon/Wed/Fri, even groups: Tue/Thu/Sat
INSERT INTO group_lessons (group_id, room_id, date, time, start_time, end_time, parity, day_type)
SELECT g.id, g.room_id, d + time '14:00', time '14:00', time '14:00', time '15:30', g.parity::text::enum_group_lessons_parity, 'lesson'
FROM groups g, generate_series(date '2026-06-01', date '2026-12-31', interval '1 day') d
WHERE g.id >= 10000000
  AND ((g.parity = 'odd' AND extract(isodow FROM d) IN (1, 3, 5)) OR (g.parity = 'even' AND extract(isodow FROM d) IN (2, 4, 6)));

INSERT INTO attendances (group_id, student_id, lesson_id, date, is_present, reason, "createdAt", "updatedAt")
SELECT l.group_id, gs.student_id, l.id, l.date::date, random() < 0.9, NULL, l.date, l.date
FROM group_lessons l JOIN group_students gs ON gs.group_id = l.group_id
WHERE l.group_id >= 10000000 AND l.date < date '2026-12-12';

INSERT INTO payments (student_id, group_id, amount, month, year, status, paid_at, center_id, created_at, updated_at, payment_type, cash_amount, card_amount)
SELECT s.id, s.group_id, 600000, m, 2026,
  (CASE WHEN m < 12 OR random() < 0.6 THEN 'paid' ELSE 'unpaid' END)::enum_payments_status,
  make_date(2026, m, 5), s.center_id, make_date(2026, m, 5), make_date(2026, m, 5), 'naqt', 600000, 0
FROM students s, generate_series(6, 12) m WHERE s.id >= 10000000;

INSERT INTO notifications (user_id, role, student_id, title, description, is_read, sender_type, center_id, "createdAt", "updatedAt")
SELECT s.id, 'student', s.id, 'Davomat', 'Bugungi darsda qatnashdingiz', random() < 0.7, 'system', s.center_id,
  timestamp '2026-06-01' + (n * interval '7 days') / 1, timestamp '2026-06-01' + (n * interval '7 days') / 1
FROM students s, generate_series(1, 30) n WHERE s.id >= 10000000;

COMMIT;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['education_centers','admin','teachers','rooms','groups','students','group_students','parents','parent_students','group_lessons','attendances','payments','notifications'] LOOP
    EXECUTE format('SELECT setval(pg_get_serial_sequence(%L, ''id''), (SELECT max(id) FROM %I))', t, t);
  END LOOP;
END $$;
ANALYZE;
