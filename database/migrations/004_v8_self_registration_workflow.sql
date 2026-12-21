-- =============================================================================
-- Samara University DAPMS — MySQL 8.0+ Migration 004 (v8)
-- Student Self-Registration, Admin Approval Queue, Secure ID Documents,
-- Review History, In-App Notifications & Atomic Bed Allocation Support
-- =============================================================================
USE samara_dapms;

-- 1. Review/approval audit columns on students (idempotent check via procedure)
DROP PROCEDURE IF EXISTS dapms_add_v8_student_cols;
DELIMITER $$
CREATE PROCEDURE dapms_add_v8_student_cols()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'students' AND column_name = 'reviewed_by_admin_id'
  ) THEN
    ALTER TABLE students
      ADD COLUMN reviewed_by_admin_id INT NULL,
      ADD COLUMN reviewed_at DATETIME NULL,
      ADD COLUMN approved_at DATETIME NULL,
      ADD COLUMN registration_source VARCHAR(30) NOT NULL DEFAULT 'ADMIN_DIRECT',
      ADD CONSTRAINT fk_students_reviewed_admin FOREIGN KEY (reviewed_by_admin_id) REFERENCES users(id) ON DELETE SET NULL;
  END IF;
END$$
DELIMITER ;
CALL dapms_add_v8_student_cols();
DROP PROCEDURE IF EXISTS dapms_add_v8_student_cols;

-- 2. Student Self-Registration Applications
CREATE TABLE IF NOT EXISTS student_registration_requests (
  application_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  application_ref VARCHAR(40) NOT NULL UNIQUE,
  user_id INT NOT NULL,
  student_id INT NULL,
  student_code VARCHAR(32) NOT NULL,
  display_student_id VARCHAR(32) NOT NULL,
  entry_year_ec SMALLINT NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  gender ENUM('Female', 'Male') NOT NULL,
  college VARCHAR(160) NOT NULL,
  college_id INT NULL,
  department VARCHAR(160) NOT NULL,
  department_id INT NULL,
  program VARCHAR(160) NOT NULL,
  program_id INT NULL,
  admission_status VARCHAR(100) NOT NULL DEFAULT 'Regular / Degree',
  ad_status_id INT NULL,
  requested_block_id INT NULL,
  requested_floor_id INT NULL,
  requested_room_id INT NULL,
  requested_dorm_number VARCHAR(32) NOT NULL DEFAULT '',
  requested_bed_id INT NULL,
  requested_bed_number TINYINT NULL,
  registration_method ENUM('ID_SCAN', 'MANUAL_FORM') NOT NULL DEFAULT 'MANUAL_FORM',
  application_status ENUM('PENDING_APPROVAL', 'CORRECTION_REQUESTED', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING_APPROVAL',
  mismatch_detected TINYINT(1) NOT NULL DEFAULT 0,
  mismatched_fields VARCHAR(255) NOT NULL DEFAULT '',
  submitted_snapshot_json LONGTEXT NULL,
  official_snapshot_json LONGTEXT NULL,
  approved_snapshot_json LONGTEXT NULL,
  rejection_reason TEXT NULL,
  admin_notes TEXT NULL,
  reviewed_by_admin_id INT NULL,
  submitted_at DATETIME NOT NULL,
  reviewed_at DATETIME NULL,
  approved_at DATETIME NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  CONSTRAINT chk_srr_batch CHECK (entry_year_ec BETWEEN 2014 AND 2019),
  INDEX idx_srr_status (application_status, submitted_at),
  INDEX idx_srr_student_code (student_code),
  INDEX idx_srr_user_id (user_id),
  CONSTRAINT fk_srr_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_srr_student FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE SET NULL,
  CONSTRAINT fk_srr_block FOREIGN KEY (requested_block_id) REFERENCES blocks(id) ON DELETE SET NULL,
  CONSTRAINT fk_srr_floor FOREIGN KEY (requested_floor_id) REFERENCES floors(id) ON DELETE SET NULL,
  CONSTRAINT fk_srr_room FOREIGN KEY (requested_room_id) REFERENCES rooms(id) ON DELETE SET NULL,
  CONSTRAINT fk_srr_bed FOREIGN KEY (requested_bed_id) REFERENCES beds(id) ON DELETE SET NULL,
  CONSTRAINT fk_srr_admin FOREIGN KEY (reviewed_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Secure Uploaded ID Document Metadata (files stored outside public web root)
CREATE TABLE IF NOT EXISTS student_registration_documents (
  document_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  application_id BIGINT UNSIGNED NOT NULL,
  storage_file_name VARCHAR(200) NOT NULL UNIQUE,
  original_file_name VARCHAR(160) NOT NULL DEFAULT '',
  mime_type VARCHAR(64) NOT NULL,
  file_size INT UNSIGNED NOT NULL,
  uploaded_at DATETIME NOT NULL,
  INDEX idx_srd_app_id (application_id),
  CONSTRAINT fk_srd_app FOREIGN KEY (application_id) REFERENCES student_registration_requests(application_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Application Review History (preserves every submission, rejection, correction, and approval)
CREATE TABLE IF NOT EXISTS registration_review_history (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  application_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(64) NOT NULL,
  previous_status VARCHAR(40) NULL,
  new_status VARCHAR(40) NOT NULL,
  acted_by_user_id INT NULL,
  acted_role VARCHAR(24) NOT NULL DEFAULT 'system',
  reason TEXT NULL,
  previous_values_json LONGTEXT NULL,
  new_values_json LONGTEXT NULL,
  acted_at DATETIME NOT NULL,
  INDEX idx_rrh_app_id (application_id, acted_at),
  CONSTRAINT fk_rrh_app FOREIGN KEY (application_id) REFERENCES student_registration_requests(application_id) ON DELETE CASCADE,
  CONSTRAINT fk_rrh_user FOREIGN KEY (acted_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. In-App Notifications for Students and Administrators
CREATE TABLE IF NOT EXISTS in_app_notifications (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT NULL,
  role_target ENUM('user', 'admin') NOT NULL DEFAULT 'user',
  type VARCHAR(64) NOT NULL,
  title VARCHAR(160) NOT NULL,
  message TEXT NOT NULL,
  application_id BIGINT UNSIGNED NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  INDEX idx_notif_user (user_id, is_read, created_at),
  INDEX idx_notif_role (role_target, is_read, created_at),
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_notif_app FOREIGN KEY (application_id) REFERENCES student_registration_requests(application_id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
