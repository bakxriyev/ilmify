-- lead_sources va leads jadvallariga courses ustunlarini qo'shish
-- Production DB da ishga tushiring: psql -U <user> -d <dbname> -f migrations/2026-08-09-lead-courses.sql

ALTER TABLE lead_sources ADD COLUMN IF NOT EXISTS comment TEXT;
ALTER TABLE lead_sources ADD COLUMN IF NOT EXISTS courses TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS courses TEXT;

-- Kurslar jadvali (alohida kurs boshqaruvi uchun)
CREATE TABLE IF NOT EXISTS courses (
  id BIGSERIAL PRIMARY KEY,
  center_id BIGINT NOT NULL,
  name VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

ALTER TABLE courses ADD COLUMN IF NOT EXISTS center_id BIGINT;
ALTER TABLE courses ALTER COLUMN center_id DROP NOT NULL;