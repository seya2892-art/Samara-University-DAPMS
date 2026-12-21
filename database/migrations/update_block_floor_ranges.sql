-- ============================================================================
-- Samara University DAPMS — Idempotent MySQL 8.0+ Migration
-- File: database/migrations/update_block_floor_ranges.sql
-- Purpose:
--   Correct dormitory floor-to-room ranges across all 25 blocks WITHOUT
--   deleting rooms or altering existing student-to-room/bed allocations.
--
--   Type A (10 blocks: B1, B2, B3, B4, B9, B10, B11, B12, B13, B14 — 51 dorms):
--     Floor 1 (Ground Floor): Dorm 1–15   (15 dorms)
--     Floor 2 (Second Floor): Dorm 16–33  (18 dorms)
--     Floor 3 (Third Floor):  Dorm 34–51  (18 dorms)
--
--   Type B (15 blocks: B5, B6, B7, B8, B15–B25 — 69 dorms):
--     Floor 1 (Ground Floor): Dorm 1–21   (21 dorms)
--     Floor 2 (Second Floor): Dorm 22–45  (24 dorms)
--     Floor 3 (Third Floor):  Dorm 46–69  (24 dorms)
-- ============================================================================

USE samara_dapms;

-- 1. Add authoritative floor range columns if missing (MySQL 8.0+ safe via INFORMATION_SCHEMA)
SET @db := DATABASE();

SET @stmt := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'floors' AND COLUMN_NAME = 'floor_name') = 0,
  'ALTER TABLE floors ADD COLUMN floor_name VARCHAR(50) DEFAULT ''''',
  'SELECT 1'
);
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @stmt := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'floors' AND COLUMN_NAME = 'start_dorm_number') = 0,
  'ALTER TABLE floors ADD COLUMN start_dorm_number INT NULL',
  'SELECT 1'
);
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @stmt := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'floors' AND COLUMN_NAME = 'end_dorm_number') = 0,
  'ALTER TABLE floors ADD COLUMN end_dorm_number INT NULL',
  'SELECT 1'
);
PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 2. Populate authoritative Type A & Type B floor ranges
UPDATE floors f
JOIN blocks b ON b.id = f.block_id
SET
  f.floor_name = CASE f.floor_number
    WHEN 1 THEN 'Ground Floor'
    WHEN 2 THEN 'Second Floor'
    WHEN 3 THEN 'Third Floor'
  END,
  f.start_dorm_number = CASE
    WHEN b.block_number IN (1,2,3,4,9,10,11,12,13,14) THEN
      CASE f.floor_number WHEN 1 THEN 1 WHEN 2 THEN 16 WHEN 3 THEN 34 END
    ELSE
      CASE f.floor_number WHEN 1 THEN 1 WHEN 2 THEN 22 WHEN 3 THEN 46 END
  END,
  f.end_dorm_number = CASE
    WHEN b.block_number IN (1,2,3,4,9,10,11,12,13,14) THEN
      CASE f.floor_number WHEN 1 THEN 15 WHEN 2 THEN 33 WHEN 3 THEN 51 END
    ELSE
      CASE f.floor_number WHEN 1 THEN 21 WHEN 2 THEN 45 WHEN 3 THEN 69 END
  END;

-- 3. Update block_templates descriptions (neutralize legacy uniform per-floor labels)
UPDATE block_templates
SET name = 'Block Type A (51 Dorms: G 1–15, F2 16–33, F3 34–51)', dorms_per_floor = 18
WHERE template_code = 'A';

UPDATE block_templates
SET name = 'Block Type B (69 Dorms: G 1–21, F2 22–45, F3 46–69)', dorms_per_floor = 24
WHERE template_code = 'B';

-- 4. Allocation-preserving room.floor_id correction (never deletes rooms or changes room_id/bed_id)
START TRANSACTION;

UPDATE rooms r
JOIN blocks b ON b.id = r.block_id
JOIN floors f ON f.block_id = r.block_id
SET r.floor_id = f.id
WHERE r.room_type = 'dorm'
  AND r.room_number REGEXP '^Dorm [0-9]+$'
  AND CAST(SUBSTRING(r.room_number, 6) AS UNSIGNED) BETWEEN f.start_dorm_number AND f.end_dorm_number
  AND r.floor_id <> f.id;

-- 5. Sync students.floor_id and bed_assignments.floor_id to match their exact assigned room_id
UPDATE students s
JOIN rooms r ON r.id = s.room_id
SET s.floor_id = r.floor_id
WHERE s.room_id IS NOT NULL AND (s.floor_id IS NULL OR s.floor_id <> r.floor_id);

UPDATE bed_assignments ba
JOIN rooms r ON r.id = ba.room_id
SET ba.floor_id = r.floor_id
WHERE ba.room_id IS NOT NULL AND (ba.floor_id IS NULL OR ba.floor_id <> r.floor_id);

COMMIT;
