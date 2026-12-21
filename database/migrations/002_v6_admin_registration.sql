-- ============================================================================
-- Samara University DAPMS — MySQL 8.0+ Migration: v5 -> v6
-- Adds Admin Register & Activate Student Module tables and columns:
--   - admission_statuses
--   - bed_assignments (unique active_bed_key + active_student_key)
--   - transfer_logs
--   - student_activation_tokens
--   - bulk_import_batches & bulk_import_errors
--   - students columns: college_id, department_id, ad_status_id,
--     registered_by_admin_id, activation_method, updated_at
-- Safe to run multiple times (idempotent).
-- ============================================================================

CREATE TABLE IF NOT EXISTS admission_statuses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(100) NOT NULL UNIQUE,
  description VARCHAR(255) DEFAULT '',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

INSERT IGNORE INTO admission_statuses (code, name, description, is_active, sort_order) VALUES
  ('REG', 'Regular / Degree', 'Full-time regular undergraduate or degree student', 1, 1),
  ('EXT', 'Extension', 'Evening or weekend extension program student', 1, 2),
  ('SUM', 'Summer', 'Summer in-service program student', 1, 3),
  ('REM', 'Remediation', 'Remedial program student', 1, 4),
  ('OTH', 'Other', 'Other officially approved admission status', 1, 5);

CREATE TABLE IF NOT EXISTS bed_assignments (
  assignment_id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  block_id INT NOT NULL,
  floor_id INT NULL,
  room_id INT NOT NULL,
  dorm_number VARCHAR(32) NOT NULL,
  bed_id INT NOT NULL,
  bed_number TINYINT NOT NULL CHECK (bed_number BETWEEN 1 AND 6),
  assigned_by_admin_id INT NULL,
  assigned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  assignment_status ENUM('ACTIVE', 'RELEASED', 'TRANSFERRED', 'SWAPPED') NOT NULL DEFAULT 'ACTIVE',
  released_at DATETIME NULL,
  active_bed_key VARCHAR(80) NULL UNIQUE,
  active_student_key INT NULL UNIQUE,
  INDEX idx_ba_student (student_id),
  INDEX idx_ba_status (assignment_status),
  CONSTRAINT fk_ba_student FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  CONSTRAINT fk_ba_block FOREIGN KEY (block_id) REFERENCES blocks(id),
  CONSTRAINT fk_ba_floor FOREIGN KEY (floor_id) REFERENCES floors(id) ON DELETE SET NULL,
  CONSTRAINT fk_ba_room FOREIGN KEY (room_id) REFERENCES rooms(id),
  CONSTRAINT fk_ba_bed FOREIGN KEY (bed_id) REFERENCES beds(id),
  CONSTRAINT fk_ba_admin FOREIGN KEY (assigned_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS transfer_logs (
  transfer_id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  previous_block_id INT NULL,
  previous_floor_id INT NULL,
  previous_room_id INT NULL,
  previous_dorm_number VARCHAR(32) NULL,
  previous_bed_id INT NULL,
  previous_bed_number TINYINT NULL,
  new_block_id INT NULL,
  new_floor_id INT NULL,
  new_room_id INT NULL,
  new_dorm_number VARCHAR(32) NULL,
  new_bed_id INT NULL,
  new_bed_number TINYINT NULL,
  transfer_type ENUM('INITIAL', 'TRANSFER', 'SWAP', 'RELEASE') NOT NULL,
  paired_student_id INT NULL,
  reason VARCHAR(400) DEFAULT '',
  transferred_by_admin_id INT NULL,
  transferred_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_tl_student (student_id),
  INDEX idx_tl_date (transferred_at),
  CONSTRAINT fk_tl_student FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  CONSTRAINT fk_tl_paired FOREIGN KEY (paired_student_id) REFERENCES students(id) ON DELETE SET NULL,
  CONSTRAINT fk_tl_admin FOREIGN KEY (transferred_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS student_activation_tokens (
  id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  user_id INT NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  created_by_admin_id INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_sat_student (student_id),
  CONSTRAINT fk_sat_student FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  CONSTRAINT fk_sat_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_sat_admin FOREIGN KEY (created_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS bulk_import_batches (
  import_id INT AUTO_INCREMENT PRIMARY KEY,
  original_file_name VARCHAR(255) NOT NULL,
  imported_by_admin_id INT NULL,
  total_rows INT NOT NULL DEFAULT 0,
  valid_rows INT NOT NULL DEFAULT 0,
  invalid_rows INT NOT NULL DEFAULT 0,
  successful_rows INT NOT NULL DEFAULT 0,
  failed_rows INT NOT NULL DEFAULT 0,
  import_status ENUM('DRY_RUN', 'COMPLETED', 'PARTIAL', 'FAILED') NOT NULL DEFAULT 'DRY_RUN',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  CONSTRAINT fk_bib_admin FOREIGN KEY (imported_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS bulk_import_errors (
  id INT AUTO_INCREMENT PRIMARY KEY,
  import_id INT NOT NULL,
  row_number INT NOT NULL,
  student_id_raw VARCHAR(80) DEFAULT '',
  error_code VARCHAR(64) NOT NULL,
  error_description VARCHAR(500) NOT NULL,
  INDEX idx_bie_import (import_id),
  CONSTRAINT fk_bie_batch FOREIGN KEY (import_id) REFERENCES bulk_import_batches(import_id) ON DELETE CASCADE
) ENGINE=InnoDB;

DELIMITER $$
DROP PROCEDURE IF EXISTS dapms_migrate_v6 $$
CREATE PROCEDURE dapms_migrate_v6()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'students' AND COLUMN_NAME = 'college_id') THEN
    ALTER TABLE students ADD COLUMN college_id INT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'students' AND COLUMN_NAME = 'department_id') THEN
    ALTER TABLE students ADD COLUMN department_id INT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'students' AND COLUMN_NAME = 'ad_status_id') THEN
    ALTER TABLE students ADD COLUMN ad_status_id INT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'students' AND COLUMN_NAME = 'registered_by_admin_id') THEN
    ALTER TABLE students ADD COLUMN registered_by_admin_id INT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'students' AND COLUMN_NAME = 'activation_method') THEN
    ALTER TABLE students ADD COLUMN activation_method VARCHAR(32) NOT NULL DEFAULT 'MANUAL_FORM';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'students' AND COLUMN_NAME = 'updated_at') THEN
    ALTER TABLE students ADD COLUMN updated_at DATETIME NULL;
  END IF;
END $$
CALL dapms_migrate_v6() $$
DROP PROCEDURE dapms_migrate_v6 $$
DELIMITER ;

-- Backfill ACTIVE bed_assignments from any existing Active students
INSERT IGNORE INTO bed_assignments
  (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number, assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
SELECT
  s.id, s.block_id, s.floor_id, s.room_id, r.room_number, s.bed_id, bd.bed_number, NULL, s.created_at, 'ACTIVE',
  CONCAT(b.block_code, ':', r.room_number, ':', bd.bed_number),
  s.id
FROM students s
JOIN blocks b ON b.id = s.block_id
JOIN rooms r ON r.id = s.room_id
JOIN beds bd ON bd.id = s.bed_id
LEFT JOIN bed_assignments ba ON ba.student_id = s.id AND ba.assignment_status = 'ACTIVE'
WHERE s.status = 'Active' AND s.bed_id IS NOT NULL AND ba.assignment_id IS NULL;
