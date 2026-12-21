-- =========================================================================
-- Samara University — Dormitory Attendance & Property Management System (DAPMS)
-- Migration 003 (v7): Student Registry Sync, Roster Mismatch Review & Override,
--                     5-Service Automatic Entitlements & Service Audit Logs
-- Target Engine: MySQL 8.0+ (utf8mb4_unicode_ci, InnoDB)
-- =========================================================================

-- 1. Extend students with optional program_id reference
ALTER TABLE students
  ADD COLUMN IF NOT EXISTS program_id INT NULL AFTER department_id;

-- 2. Extend account_activation_requests with roster mismatch & override audit columns
ALTER TABLE account_activation_requests
  ADD COLUMN IF NOT EXISTS gender VARCHAR(20) DEFAULT '' AFTER program,
  ADD COLUMN IF NOT EXISTS admission_status VARCHAR(100) DEFAULT '' AFTER gender,
  ADD COLUMN IF NOT EXISTS mismatch_detected TINYINT(1) NOT NULL DEFAULT 0 AFTER rejection_reason,
  ADD COLUMN IF NOT EXISTS mismatched_fields VARCHAR(255) DEFAULT '' AFTER mismatch_detected,
  ADD COLUMN IF NOT EXISTS submitted_snapshot_json TEXT NULL AFTER mismatched_fields,
  ADD COLUMN IF NOT EXISTS official_snapshot_json TEXT NULL AFTER submitted_snapshot_json,
  ADD COLUMN IF NOT EXISTS override_used TINYINT(1) NOT NULL DEFAULT 0 AFTER official_snapshot_json,
  ADD COLUMN IF NOT EXISTS override_reason VARCHAR(500) DEFAULT '' AFTER override_used,
  ADD COLUMN IF NOT EXISTS approved_snapshot_json TEXT NULL AFTER override_reason;

-- 3. Extend facility_issues for student-submitted damage reports & optional image data
ALTER TABLE facility_issues
  ADD COLUMN IF NOT EXISTS student_id INT NULL AFTER reported_by,
  ADD COLUMN IF NOT EXISTS workflow_status ENUM('Submitted', 'Under Review', 'In Progress', 'Resolved', 'Rejected') NOT NULL DEFAULT 'Submitted' AFTER status,
  ADD COLUMN IF NOT EXISTS photo_data MEDIUMTEXT NULL AFTER description,
  ADD COLUMN IF NOT EXISTS review_note VARCHAR(500) DEFAULT '' AFTER workflow_status;

-- 4. Canonical university student registry synced on Admin registration & bulk import
CREATE TABLE IF NOT EXISTS student_registry (
  id INT AUTO_INCREMENT PRIMARY KEY,
  student_id VARCHAR(20) NOT NULL,
  normalized_student_id VARCHAR(20) NOT NULL,
  entry_year SMALLINT UNSIGNED NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  gender ENUM('Female', 'Male') NOT NULL,
  college VARCHAR(160) NOT NULL,
  department VARCHAR(160) NOT NULL,
  program VARCHAR(160) NOT NULL DEFAULT 'BSc/BA Degree',
  admission_status VARCHAR(100) NOT NULL DEFAULT 'Regular / Degree',
  source ENUM('ADMIN_REGISTRATION', 'BULK_IMPORT', 'ROSTER_IMPORT', 'LEGACY_SYNC', 'ADMIN_OVERRIDE') NOT NULL DEFAULT 'ADMIN_REGISTRATION',
  created_by_admin_id INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_student_registry_norm (normalized_student_id),
  CONSTRAINT chk_sr_entry_year CHECK (entry_year BETWEEN 2000 AND 2099),
  CONSTRAINT fk_sr_admin FOREIGN KEY (created_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Official service definitions catalog
CREATE TABLE IF NOT EXISTS service_definitions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  service_code VARCHAR(64) NOT NULL,
  service_name VARCHAR(160) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  is_default TINYINT(1) NOT NULL DEFAULT 1,
  is_optional TINYINT(1) NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_service_code (service_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Student-level service access entitlements
CREATE TABLE IF NOT EXISTS student_service_access (
  id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  service_id INT NOT NULL,
  service_status ENUM('ACTIVE', 'RESTRICTED', 'PENDING', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
  restriction_reason VARCHAR(400) DEFAULT '',
  manually_revoked TINYINT(1) NOT NULL DEFAULT 0,
  granted_by_admin_id INT NULL,
  updated_by_admin_id INT NULL,
  granted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_student_service (student_id, service_id),
  INDEX idx_ssa_student (student_id),
  INDEX idx_ssa_status (service_status),
  CONSTRAINT fk_ssa_student FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  CONSTRAINT fk_ssa_service FOREIGN KEY (service_id) REFERENCES service_definitions(id) ON DELETE CASCADE,
  CONSTRAINT fk_ssa_granted_by FOREIGN KEY (granted_by_admin_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_ssa_updated_by FOREIGN KEY (updated_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Service access audit trail
CREATE TABLE IF NOT EXISTS service_access_audit_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  service_code VARCHAR(64) NOT NULL,
  action VARCHAR(80) NOT NULL,
  previous_status VARCHAR(20) NULL,
  new_status VARCHAR(20) NOT NULL,
  reason VARCHAR(400) DEFAULT '',
  acted_by_admin_id INT NULL,
  acted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_saal_student (student_id),
  CONSTRAINT fk_saal_student FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  CONSTRAINT fk_saal_admin FOREIGN KEY (acted_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Seed ONLY the 5 canonical default Samara University student services
INSERT IGNORE INTO service_definitions (service_code, service_name, description, is_default, is_optional, sort_order, is_active) VALUES
  ('DORM_BED_ACCESS', 'Dorm & Bed Access', 'View assigned dormitory block, floor, dorm number, bed number, and accommodation status.', 1, 0, 1, 1),
  ('NIGHTLY_ATTENDANCE', 'Nightly Attendance Tracking', 'View nightly dormitory attendance records, summary counts, and absence warnings.', 1, 0, 2, 1),
  ('PERMISSION_SICK_REQUEST', 'Permission & Sick Request', 'Submit and track dormitory permission and sick leave requests.', 1, 0, 3, 1),
  ('FACILITY_DAMAGE_REPORT', 'Facility / Damage Report', 'Submit and track maintenance and facility damage reports for your dormitory.', 1, 0, 4, 1),
  ('CAMPUS_MAP_GPS', 'Campus Map & GPS View', 'View Samara University campus center and your assigned dormitory block location.', 1, 0, 5, 1);

-- 9. Idempotently backfill student_registry for existing students
INSERT IGNORE INTO student_registry
  (student_id, normalized_student_id, entry_year, full_name, gender, college, department, program, admission_status, source, created_by_admin_id, created_at, updated_at)
SELECT
  s.student_id, s.normalized_student_id, s.entry_year, s.full_name, s.gender,
  s.college, s.department, COALESCE(NULLIF(s.program, ''), 'BSc/BA Degree'),
  COALESCE(NULLIF(s.admission_status, ''), 'Regular / Degree'),
  'LEGACY_SYNC', s.registered_by_admin_id, COALESCE(s.created_at, NOW()), NOW()
FROM students s;

-- 10. Idempotently backfill the 5 default services for existing students
INSERT IGNORE INTO student_service_access
  (student_id, service_id, service_status, restriction_reason, manually_revoked, granted_by_admin_id, updated_by_admin_id, granted_at, updated_at)
SELECT
  s.id,
  sd.id,
  CASE WHEN s.status = 'Active' AND s.entry_year BETWEEN 2014 AND 2019 THEN 'ACTIVE' ELSE 'RESTRICTED' END,
  CASE
    WHEN s.status <> 'Active' THEN 'Student account is inactive.'
    WHEN s.entry_year NOT BETWEEN 2014 AND 2019 THEN 'Student batch is outside active range (2014-2019 E.C.).'
    ELSE ''
  END,
  0,
  s.registered_by_admin_id,
  s.registered_by_admin_id,
  NOW(),
  NOW()
FROM students s
CROSS JOIN service_definitions sd
WHERE sd.is_default = 1 AND sd.is_active = 1;
