-- ============================================================================
-- Samara University DAPMS — DEVELOPMENT-ONLY Fictional Sample Seed (MySQL 8.0+)
-- WARNING: DO NOT run in production! Contains fictional test records only.
-- Run AFTER database/schema.sql and database/seed.sql.
-- ============================================================================

USE samara_dapms;

-- Example fictional academic catalog (replace with verified university catalog in production)
INSERT IGNORE INTO colleges (code, name) VALUES
  ('DEMO-CET', 'Sample College of Engineering & Technology'),
  ('DEMO-CBE', 'Sample College of Business & Economics');

INSERT IGNORE INTO departments (college_id, code, name)
SELECT c.id, 'DEMO-IT', 'Sample Information Technology' FROM colleges c WHERE c.code = 'DEMO-CET';
INSERT IGNORE INTO departments (college_id, code, name)
SELECT c.id, 'DEMO-CS', 'Sample Computer Science' FROM colleges c WHERE c.code = 'DEMO-CET';
INSERT IGNORE INTO departments (college_id, code, name)
SELECT c.id, 'DEMO-MGMT', 'Sample Management' FROM colleges c WHERE c.code = 'DEMO-CBE';

INSERT IGNORE INTO programs (department_id, name, degree_level)
SELECT d.id, 'Sample BSc Degree', 'Undergraduate' FROM departments d WHERE d.code IN ('DEMO-IT', 'DEMO-CS');
INSERT IGNORE INTO programs (department_id, name, degree_level)
SELECT d.id, 'Sample BA Degree', 'Undergraduate' FROM departments d WHERE d.code = 'DEMO-MGMT';

-- Fictional sample student roster entries (unregistered; must request activation & be approved)
-- Password hash is an unusable placeholder until student sets password during activation request.
DROP PROCEDURE IF EXISTS seed_dapms_dev_only;
DELIMITER $$
CREATE PROCEDURE seed_dapms_dev_only()
BEGIN
  DECLARE v_uid INT;
  DECLARE v_b1 INT;
  DECLARE v_f1 INT;
  DECLARE v_r1 INT;
  DECLARE v_bed1 INT;
  DECLARE v_b12 INT;
  DECLARE v_f12 INT;
  DECLARE v_r12 INT;
  DECLARE v_bed12 INT;

  SELECT id INTO v_b1 FROM blocks WHERE block_code = 'B1' LIMIT 1;
  SELECT id INTO v_f1 FROM floors WHERE block_id = v_b1 AND floor_number = 1 LIMIT 1;
  SELECT id INTO v_r1 FROM rooms WHERE block_id = v_b1 AND room_number = 'Dorm 1' LIMIT 1;
  SELECT id INTO v_bed1 FROM beds WHERE room_id = v_r1 AND bed_number = 1 LIMIT 1;

  SELECT id INTO v_b12 FROM blocks WHERE block_code = 'B12' LIMIT 1;
  SELECT id INTO v_f12 FROM floors WHERE block_id = v_b12 AND floor_number = 1 LIMIT 1;
  SELECT id INTO v_r12 FROM rooms WHERE block_id = v_b12 AND room_number = 'Dorm 1' LIMIT 1;
  SELECT id INTO v_bed12 FROM beds WHERE room_id = v_r12 AND bed_number = 1 LIMIT 1;

  IF NOT EXISTS (SELECT 1 FROM students WHERE normalized_student_id = 'SU1501688') THEN
    INSERT INTO users (login_id, password_hash, role_id, full_name, status, is_registered, is_active, is_activated, approval_status)
    VALUES ('SU1990001', 'DEV_UNUSABLE_PLACEHOLDER', 3, 'Fictional Sample Female Student', 'Active', 0, 1, 0, 'PENDING');
    SET v_uid = LAST_INSERT_ID();
    INSERT INTO students (user_id, student_id, normalized_student_id, entry_year, full_name, gender, college, department, program, admission_status, block_id, floor_id, room_id, bed_id, status, registered_at)
    VALUES (v_uid, 'SU1501688', 'SU1990001', 2019, 'Fictional Sample Female Student', 'Female', 'Sample College of Engineering & Technology', 'Sample Computer Science', 'Sample BSc Degree', 'Regular', v_b1, v_f1, v_r1, v_bed1, 'Active', CURDATE());
    UPDATE beds SET status = 'occupied' WHERE id = v_bed1;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM students WHERE normalized_student_id = 'SU1990002') THEN
    INSERT INTO users (login_id, password_hash, role_id, full_name, status, is_registered, is_active, is_activated, approval_status)
    VALUES ('SU1990002', 'DEV_UNUSABLE_PLACEHOLDER', 3, 'Fictional Sample Male Student', 'Active', 0, 1, 0, 'PENDING');
    SET v_uid = LAST_INSERT_ID();
    INSERT INTO students (user_id, student_id, normalized_student_id, entry_year, full_name, gender, college, department, program, admission_status, block_id, floor_id, room_id, bed_id, status, registered_at)
    VALUES (v_uid, 'SU1990002', 'SU1990002', 2019, 'Fictional Sample Male Student', 'Male', 'Sample College of Engineering & Technology', 'Sample Information Technology', 'Sample BSc Degree', 'Regular', v_b12, v_f12, v_r12, v_bed12, 'Active', CURDATE());
    UPDATE beds SET status = 'occupied' WHERE id = v_bed12;
  END IF;
END$$
DELIMITER ;

CALL seed_dapms_dev_only();
DROP PROCEDURE IF EXISTS seed_dapms_dev_only;
