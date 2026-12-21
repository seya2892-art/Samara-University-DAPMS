-- =====================================================================
-- Samara University DAPMS — Migration 006 (v10)
-- Strict 3-Role Authentication & Mawcha Management Upgrade
--
-- Official roles ONLY:
--   1. admin   (Admin / Head Proctor)
--   2. proctor (Proctor — assigned blocks only)
--   3. student (Student — own records only)
--
-- Safely archives any historical fourth-role ('gate_staff') accounts
-- without deleting Mawcha history or audit records, removes role 4,
-- and adds expected_return_date + actor role columns for Mawcha.
-- =====================================================================

-- 1. Archive table for any deactivated legacy fourth-role accounts
CREATE TABLE IF NOT EXISTS archived_legacy_users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  original_user_id INT NOT NULL,
  login_id VARCHAR(80) NOT NULL,
  full_name VARCHAR(160) NOT NULL DEFAULT '',
  email VARCHAR(160) NOT NULL DEFAULT '',
  phone VARCHAR(60) NOT NULL DEFAULT '',
  previous_role VARCHAR(60) NOT NULL,
  archived_reason VARCHAR(255) NOT NULL,
  archived_at VARCHAR(40) NOT NULL,
  UNIQUE KEY uq_archived_orig_user (original_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Copy any legacy non-(admin, proctor, student) accounts into archive
INSERT IGNORE INTO archived_legacy_users
  (original_user_id, login_id, full_name, email, phone, previous_role, archived_reason, archived_at)
SELECT u.id, u.login_id, COALESCE(u.full_name, ''), COALESCE(u.email, ''), COALESCE(u.phone, ''),
       COALESCE(r.name, 'unknown'),
       'Removed fourth role during strict 3-role upgrade (Admin, Proctor, Student)',
       DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%sZ')
FROM users u
JOIN roles r ON r.id = u.role_id
WHERE r.name NOT IN ('admin', 'proctor', 'student');

-- 3. Revoke active sessions & deactivate legacy accounts (never silently delete or convert roles)
DELETE s FROM sessions s
JOIN users u ON u.id = s.user_id
JOIN roles r ON r.id = u.role_id
WHERE r.name NOT IN ('admin', 'proctor', 'student');

UPDATE users u
JOIN roles r ON r.id = u.role_id
SET u.status = 'Inactive', u.is_active = 0, u.is_activated = 0
WHERE r.name NOT IN ('admin', 'proctor', 'student');

-- 4. Remove the legacy role row if no users remain attached to it
DELETE r FROM roles r
LEFT JOIN users u ON u.role_id = r.id
WHERE r.name NOT IN ('admin', 'proctor', 'student') AND u.id IS NULL;

-- 5. Ensure the 3 official roles exist with canonical names
INSERT INTO roles (id, name, label) VALUES (1, 'admin', 'Admin / Head Proctor')
  ON DUPLICATE KEY UPDATE name = 'admin', label = VALUES(label);
INSERT INTO roles (id, name, label) VALUES (2, 'proctor', 'Proctor')
  ON DUPLICATE KEY UPDATE name = 'proctor', label = VALUES(label);
INSERT INTO roles (id, name, label) VALUES (3, 'student', 'Student')
  ON DUPLICATE KEY UPDATE name = 'student', label = VALUES(label);

-- 6. Idempotently add expected_return_date & actor role columns to Mawcha tables
SET @col_req_ret := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mawcha_requests' AND COLUMN_NAME = 'expected_return_date'
);
SET @sql_req_ret := IF(@col_req_ret = 0,
  'ALTER TABLE mawcha_requests ADD COLUMN expected_return_date VARCHAR(20) NULL AFTER exit_date',
  'SELECT 1'
);
PREPARE stmt FROM @sql_req_ret; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col_pass_ret := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mawcha_passes' AND COLUMN_NAME = 'expected_return_date'
);
SET @sql_pass_ret := IF(@col_pass_ret = 0,
  'ALTER TABLE mawcha_passes ADD COLUMN expected_return_date VARCHAR(20) NULL AFTER exit_date',
  'SELECT 1'
);
PREPARE stmt FROM @sql_pass_ret; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col_exit_role := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mawcha_passes' AND COLUMN_NAME = 'exit_recorded_by_role'
);
SET @sql_exit_role := IF(@col_exit_role = 0,
  'ALTER TABLE mawcha_passes ADD COLUMN exit_recorded_by_role VARCHAR(20) NOT NULL DEFAULT \'\' AFTER gate_verified_by_user_id',
  'SELECT 1'
);
PREPARE stmt FROM @sql_exit_role; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col_ret_role := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mawcha_passes' AND COLUMN_NAME = 'return_confirmed_by_role'
);
SET @sql_ret_role := IF(@col_ret_role = 0,
  'ALTER TABLE mawcha_passes ADD COLUMN return_confirmed_by_role VARCHAR(20) NOT NULL DEFAULT \'\' AFTER returned_by_user_id',
  'SELECT 1'
);
PREPARE stmt FROM @sql_ret_role; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col_can_role := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'mawcha_passes' AND COLUMN_NAME = 'cancelled_by_role'
);
SET @sql_can_role := IF(@col_can_role = 0,
  'ALTER TABLE mawcha_passes ADD COLUMN cancelled_by_role VARCHAR(20) NOT NULL DEFAULT \'\' AFTER cancelled_by_user_id',
  'SELECT 1'
);
PREPARE stmt FROM @sql_can_role; EXECUTE stmt; DEALLOCATE PREPARE stmt;
