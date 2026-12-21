-- ============================================================================
-- Samara University DAPMS — MySQL 8.0+ Migration 001 (v4 -> v5)
-- Safe, idempotent upgrade adding:
--   * GPS columns on blocks & attendance_submissions
--   * colleges, departments, programs (configurable academic catalog)
--   * proctor_registry (68 pre-approved Proctor IDs PRC-001..PRC-068)
--   * campus_settings (default unverified Semera center 11.7932, 41.0058)
-- Run BACKUP before applying in production.
-- ============================================================================

USE samara_dapms;

-- 1. Add GPS columns on blocks (skip if already present via MySQL procedure)
DROP PROCEDURE IF EXISTS dapms_migrate_v5;
DELIMITER $$
CREATE PROCEDURE dapms_migrate_v5()
BEGIN
  DECLARE v_prc INT DEFAULT 1;

  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'blocks' AND COLUMN_NAME = 'latitude') THEN
    ALTER TABLE blocks
      ADD COLUMN latitude DOUBLE NULL,
      ADD COLUMN longitude DOUBLE NULL,
      ADD COLUMN location_verified TINYINT(1) NOT NULL DEFAULT 0,
      ADD COLUMN location_updated_at DATETIME NULL,
      ADD COLUMN location_updated_by INT NULL,
      ADD CONSTRAINT fk_blocks_loc_user FOREIGN KEY (location_updated_by) REFERENCES users(id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_submissions' AND COLUMN_NAME = 'gps_lat') THEN
    ALTER TABLE attendance_submissions
      ADD COLUMN gps_lat DOUBLE NULL,
      ADD COLUMN gps_lng DOUBLE NULL,
      ADD COLUMN gps_accuracy DOUBLE NULL,
      ADD COLUMN gps_status VARCHAR(32) NOT NULL DEFAULT 'unavailable',
      ADD COLUMN gps_distance_m DOUBLE NULL;
  END IF;

  -- 2. Academic catalog & registry tables
  CREATE TABLE IF NOT EXISTS colleges (
    id INT AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(32) NOT NULL UNIQUE,
    name VARCHAR(150) NOT NULL UNIQUE,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB;

  CREATE TABLE IF NOT EXISTS departments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    college_id INT NOT NULL,
    code VARCHAR(32) NOT NULL,
    name VARCHAR(150) NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_dept_college_name (college_id, name),
    INDEX idx_dept_college (college_id),
    CONSTRAINT fk_dept_college FOREIGN KEY (college_id) REFERENCES colleges(id) ON DELETE CASCADE
  ) ENGINE=InnoDB;

  CREATE TABLE IF NOT EXISTS programs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    department_id INT NOT NULL,
    name VARCHAR(150) NOT NULL,
    degree_level VARCHAR(60) NOT NULL DEFAULT 'Undergraduate',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_prog_dept_name (department_id, name),
    INDEX idx_prog_dept (department_id),
    CONSTRAINT fk_prog_dept FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE
  ) ENGINE=InnoDB;

  CREATE TABLE IF NOT EXISTS proctor_registry (
    id INT AUTO_INCREMENT PRIMARY KEY,
    staff_code VARCHAR(32) NOT NULL UNIQUE,
    full_name VARCHAR(150) DEFAULT '',
    email VARCHAR(150) DEFAULT '',
    phone VARCHAR(40) DEFAULT '',
    office_room VARCHAR(64) DEFAULT '',
    status ENUM('Pre-Approved', 'Requested', 'Active', 'Inactive') NOT NULL DEFAULT 'Pre-Approved',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ENGINE=InnoDB;

  CREATE TABLE IF NOT EXISTS campus_settings (
    id TINYINT PRIMARY KEY CHECK (id = 1),
    campus_lat DOUBLE NOT NULL DEFAULT 11.7932,
    campus_lng DOUBLE NOT NULL DEFAULT 41.0058,
    campus_location_verified TINYINT(1) NOT NULL DEFAULT 0,
    geofence_radius_m INT NOT NULL DEFAULT 500,
    gps_verification_enabled TINYINT(1) NOT NULL DEFAULT 0,
    updated_by INT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_campus_upd_by FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
  ) ENGINE=InnoDB;

  INSERT IGNORE INTO campus_settings (id, campus_lat, campus_lng, campus_location_verified, geofence_radius_m, gps_verification_enabled)
  VALUES (1, 11.7932, 41.0058, 0, 500, 0);

  -- 3. Ensure 68 pre-approved Proctor IDs exist in proctor_registry
  SET v_prc = 1;
  WHILE v_prc <= 68 DO
    INSERT IGNORE INTO proctor_registry (staff_code, full_name, email, phone, office_room, status)
    VALUES (CONCAT('PRC-', LPAD(v_prc, 3, '0')), '', CONCAT('prc-', LPAD(v_prc, 3, '0'), '@su.edu.et'), '', '', 'Pre-Approved');
    SET v_prc = v_prc + 1;
  END WHILE;
END$$
DELIMITER ;

CALL dapms_migrate_v5();
DROP PROCEDURE IF EXISTS dapms_migrate_v5;
