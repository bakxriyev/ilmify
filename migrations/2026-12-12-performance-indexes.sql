-- Indexes found missing by the 100-center load test (60k students, 5M attendance rows).
-- Without them the hottest screens read whole tables on every request:
--   monthly attendance grid / teacher "today" status -> attendances.lesson_id (5M rows per query)
--   notifications list + unread count                -> notifications (no index at all)
--   logins                                           -> phone_number on students / teachers / admin
-- CONCURRENTLY: builds without locking writes, so it is safe on a live database.
-- Run outside a transaction: psql -U <user> -d <dbname> -f migrations/2026-12-12-performance-indexes.sql

CREATE INDEX CONCURRENTLY IF NOT EXISTS attendances_lesson_student ON attendances (lesson_id, student_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS notifications_student_created ON notifications (student_id, "createdAt" DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS notifications_teacher_created ON notifications (teacher_id, "createdAt" DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS notifications_user_role ON notifications (user_id, role);
CREATE INDEX CONCURRENTLY IF NOT EXISTS notifications_center ON notifications (center_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS students_phone ON students (phone_number);
CREATE INDEX CONCURRENTLY IF NOT EXISTS teachers_phone ON teachers (phone_number);
CREATE INDEX CONCURRENTLY IF NOT EXISTS teachers_center ON teachers (center_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS admin_phone ON admin (phone_number);

CREATE INDEX CONCURRENTLY IF NOT EXISTS groups_center ON groups (center_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS groups_teacher ON groups (teacher_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS groups_support_teacher ON groups (support_teacher_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS parent_students_parent ON parent_students (parent_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS parent_students_student ON parent_students (student_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS parents_center ON parents (center_id);

CREATE INDEX CONCURRENTLY IF NOT EXISTS auto_notification_logs_student ON auto_notification_logs (student_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS user_devices_student ON user_devices (student_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS user_devices_teacher ON user_devices (teacher_id);

ANALYZE attendances, notifications, students, teachers, admin, groups, parent_students, parents;
