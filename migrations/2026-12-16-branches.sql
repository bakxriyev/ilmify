-- Branches (filiallar). Applied automatically on start by BranchSchemaService; idempotent.
-- Kept here for review and manual runs: psql -f migrations/2026-12-16-branches.sql
BEGIN;

ALTER TABLE center_branches ADD COLUMN IF NOT EXISTS is_main BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE center_branches ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX IF NOT EXISTS center_branches_center_name_uq ON center_branches (center_id, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS center_branches_one_main_uq ON center_branches (center_id) WHERE is_main;

-- Every center gets a main branch; an existing first branch becomes main.
UPDATE center_branches b SET is_main = true
 WHERE b.id = (SELECT MIN(x.id) FROM center_branches x WHERE x.center_id = b.center_id)
   AND NOT EXISTS (SELECT 1 FROM center_branches y WHERE y.center_id = b.center_id AND y.is_main);
INSERT INTO center_branches (center_id, name, is_main, "createdAt", "updatedAt")
SELECT c.id, 'Asosiy filial', true, NOW(), NOW() FROM education_centers c
 WHERE NOT EXISTS (SELECT 1 FROM center_branches b WHERE b.center_id = c.id);

CREATE OR REPLACE FUNCTION ilmify_main_branch(c BIGINT) RETURNS BIGINT AS $fn$
DECLARE b BIGINT;
BEGIN
  IF c IS NULL THEN RETURN NULL; END IF;
  SELECT id INTO b FROM center_branches WHERE center_id = c ORDER BY is_main DESC, id ASC LIMIT 1;
  IF b IS NULL THEN
    INSERT INTO center_branches (center_id, name, is_main, "createdAt", "updatedAt")
    VALUES (c, 'Asosiy filial', true, NOW(), NOW()) ON CONFLICT DO NOTHING;
    SELECT id INTO b FROM center_branches WHERE center_id = c ORDER BY is_main DESC, id ASC LIMIT 1;
  END IF;
  RETURN b;
END $fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION ilmify_fill_branch() RETURNS trigger AS $fn$
DECLARE bc BIGINT;
BEGIN
  IF NEW.branch_id IS NULL THEN
    NEW.branch_id := ilmify_main_branch(NEW.center_id);
  ELSIF NEW.center_id IS NOT NULL THEN
    SELECT center_id INTO bc FROM center_branches WHERE id = NEW.branch_id;
    IF bc IS DISTINCT FROM NEW.center_id THEN
      RAISE EXCEPTION 'Filial boshqa markazga tegishli (branch %, center %)', NEW.branch_id, NEW.center_id
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION ilmify_payment_branch() RETURNS trigger AS $fn$
DECLARE b BIGINT;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.branch_id IS NULL
     OR (NEW.group_id IS NOT NULL AND NEW.group_id IS DISTINCT FROM OLD.group_id) THEN
    b := NULL;
    IF NEW.group_id IS NOT NULL THEN SELECT branch_id INTO b FROM groups WHERE id = NEW.group_id; END IF;
    IF b IS NULL AND NEW.student_id IS NOT NULL THEN SELECT branch_id INTO b FROM students WHERE id = NEW.student_id; END IF;
    IF b IS NULL THEN b := ilmify_main_branch(NEW.center_id); END IF;
    NEW.branch_id := b;
  END IF;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;

-- A group that moves to another branch takes its payments along, so a month's
-- roster (by group) and its money (by payment) always agree.
CREATE OR REPLACE FUNCTION ilmify_group_moved() RETURNS trigger AS $fn$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id AND NEW.branch_id IS NOT NULL THEN
    UPDATE payments SET branch_id = NEW.branch_id WHERE group_id = NEW.id;
  END IF;
  RETURN NEW;
END $fn$ LANGUAGE plpgsql;

ALTER TABLE "students" ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "students_center_branch_idx" ON "students" (center_id, branch_id);
DROP TRIGGER IF EXISTS "students_fill_branch" ON "students";
CREATE TRIGGER "students_fill_branch" BEFORE INSERT OR UPDATE OF branch_id, center_id ON "students"
  FOR EACH ROW EXECUTE FUNCTION ilmify_fill_branch();
UPDATE "students" SET branch_id = ilmify_main_branch(center_id) WHERE branch_id IS NULL AND center_id IS NOT NULL;

ALTER TABLE "teachers" ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "teachers_center_branch_idx" ON "teachers" (center_id, branch_id);
DROP TRIGGER IF EXISTS "teachers_fill_branch" ON "teachers";
CREATE TRIGGER "teachers_fill_branch" BEFORE INSERT OR UPDATE OF branch_id, center_id ON "teachers"
  FOR EACH ROW EXECUTE FUNCTION ilmify_fill_branch();
UPDATE "teachers" SET branch_id = ilmify_main_branch(center_id) WHERE branch_id IS NULL AND center_id IS NOT NULL;

ALTER TABLE "groups" ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "groups_center_branch_idx" ON "groups" (center_id, branch_id);
DROP TRIGGER IF EXISTS "groups_fill_branch" ON "groups";
CREATE TRIGGER "groups_fill_branch" BEFORE INSERT OR UPDATE OF branch_id, center_id ON "groups"
  FOR EACH ROW EXECUTE FUNCTION ilmify_fill_branch();
UPDATE "groups" SET branch_id = ilmify_main_branch(center_id) WHERE branch_id IS NULL AND center_id IS NOT NULL;

ALTER TABLE "rooms" ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "rooms_center_branch_idx" ON "rooms" (center_id, branch_id);
DROP TRIGGER IF EXISTS "rooms_fill_branch" ON "rooms";
CREATE TRIGGER "rooms_fill_branch" BEFORE INSERT OR UPDATE OF branch_id, center_id ON "rooms"
  FOR EACH ROW EXECUTE FUNCTION ilmify_fill_branch();
UPDATE "rooms" SET branch_id = ilmify_main_branch(center_id) WHERE branch_id IS NULL AND center_id IS NOT NULL;

ALTER TABLE "expenses" ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "expenses_center_branch_idx" ON "expenses" (center_id, branch_id);
DROP TRIGGER IF EXISTS "expenses_fill_branch" ON "expenses";
CREATE TRIGGER "expenses_fill_branch" BEFORE INSERT OR UPDATE OF branch_id, center_id ON "expenses"
  FOR EACH ROW EXECUTE FUNCTION ilmify_fill_branch();
UPDATE "expenses" SET branch_id = ilmify_main_branch(center_id) WHERE branch_id IS NULL AND center_id IS NOT NULL;

ALTER TABLE "leads" ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "leads_center_branch_idx" ON "leads" (center_id, branch_id);
DROP TRIGGER IF EXISTS "leads_fill_branch" ON "leads";
CREATE TRIGGER "leads_fill_branch" BEFORE INSERT OR UPDATE OF branch_id, center_id ON "leads"
  FOR EACH ROW EXECUTE FUNCTION ilmify_fill_branch();
UPDATE "leads" SET branch_id = ilmify_main_branch(center_id) WHERE branch_id IS NULL AND center_id IS NOT NULL;

ALTER TABLE payments ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS payments_center_branch_idx ON payments (center_id, branch_id, year, month);
DROP TRIGGER IF EXISTS payments_branch ON payments;
CREATE TRIGGER payments_branch BEFORE INSERT OR UPDATE OF group_id, branch_id ON payments
  FOR EACH ROW EXECUTE FUNCTION ilmify_payment_branch();
UPDATE payments SET branch_id = NULL WHERE branch_id IS NULL;

DROP TRIGGER IF EXISTS groups_moved_branch ON groups;
CREATE TRIGGER groups_moved_branch AFTER UPDATE OF branch_id ON groups
  FOR EACH ROW EXECUTE FUNCTION ilmify_group_moved();

ALTER TABLE admin ADD COLUMN IF NOT EXISTS branch_id BIGINT REFERENCES center_branches(id) ON DELETE SET NULL;

COMMIT;
