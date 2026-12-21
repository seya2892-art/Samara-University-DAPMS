-- ============================================================================
-- Samara University - DAPMS Clean Structural MySQL 8.0+ Seed Script (v5)
-- Seeds ONLY official structural dormitory data, pre-approved Proctor IDs,
-- campus GPS default, and the single Admin account:
--   * 3 roles (admin, proctor, student)
--   * 2 block templates (Type A: Dorm 1-51, Type B: Dorm 1-69)
--   * 25 blocks (B1-B10 Female, B11-B25 Male)
--   * 75 floors, 1,545 sequential dorms, 50 special rooms, 9,270 available beds
--   * 275 floor/block facility rows & 6,180 room_inventory rows
--   * 68 pre-approved Proctor IDs (PRC-001..PRC-068) in proctor_registry ONLY
--   * Default unverified Semera campus center (11.7932, 41.0058) in campus_settings
--   * 1 authorized Admin account (ADM-001) + admin_profiles
--   * ZERO demonstration student accounts
--   * ZERO active demonstration proctor accounts
--   * ZERO sample attendance, warnings, issues, or notes
-- Safe to re-run without duplicating records or recreating deleted accounts.
-- IMPORTANT: Replace the placeholder password hash with a strong bcrypt/argon2
-- hash before production deployment.
-- ============================================================================

USE samara_dapms;

INSERT IGNORE INTO roles (id, name, label) VALUES
  (1, 'admin', 'Administrator'),
  (2, 'proctor', 'Proctor'),
  (3, 'student', 'Student');

INSERT IGNORE INTO warning_settings (id, mode, threshold, academic_year, semester, university_name, office_name)
VALUES (1, 'total', 3, '2025/2026', 'Semester II', 'Samara University', 'Office of Student Dormitory & Residence Affairs');

INSERT IGNORE INTO campus_settings (id, campus_lat, campus_lng, campus_location_verified, geofence_radius_m, gps_verification_enabled)
VALUES (1, 11.7932, 41.0058, 0, 500, 0);

INSERT IGNORE INTO block_templates
  (id, template_code, name, floors_count, dorms_per_floor, toilets_per_floor, fridges_per_floor, showers_per_floor, store_rooms, proctor_offices, beds_per_dorm, lockers_per_dorm, sockets_per_dorm, tables_per_dorm)
VALUES
  (1, 'A', 'Block Type A (51 Dorms: G 1–15, F2 16–33, F3 34–51)', 3, 18, 5, 1, 3, 1, 1, 6, 4, 2, 1),
  (2, 'B', 'Block Type B (69 Dorms: G 1–21, F2 22–45, F3 46–69)', 3, 24, 6, 1, 6, 1, 1, 6, 4, 2, 2);

INSERT IGNORE INTO inventory_items (id, code, name, unit) VALUES
  (1, 'BED', 'Student Bed', 'pcs'),
  (2, 'LOCKER', 'Metal Locker', 'pcs'),
  (3, 'SOCKET', 'Charging Socket/Switch', 'pcs'),
  (4, 'TABLE', 'Study Table', 'pcs');

DROP PROCEDURE IF EXISTS seed_dapms_structural;
DELIMITER $$
CREATE PROCEDURE seed_dapms_structural()
BEGIN
  DECLARE b INT DEFAULT 1;
  DECLARE f INT DEFAULT 1;
  DECLARE d INT DEFAULT 1;
  DECLARE bed INT DEFAULT 1;
  DECLARE is_type_a TINYINT DEFAULT 0;
  DECLARE v_block_id INT;
  DECLARE v_floor_id INT;
  DECLARE v_room_id INT;
  DECLARE v_admin_id INT;
  DECLARE v_floor_start INT;
  DECLARE v_floor_end INT;
  DECLARE v_floor_name VARCHAR(50);
  DECLARE v_total_dorms INT;
  DECLARE v_toilets INT;
  DECLARE v_showers INT;
  DECLARE v_tables INT;
  DECLARE v_block_code VARCHAR(10);
  DECLARE v_gender VARCHAR(10);
  DECLARE v_room_no VARCHAR(20);
  DECLARE v_dorm_seq INT DEFAULT 0;
  DECLARE v_prc INT DEFAULT 1;
  -- Placeholder hash — MUST be replaced with a real strong password hash on deployment
  DECLARE v_placeholder_hash VARCHAR(255) DEFAULT '$2y$10$92IXUNpkjO0rOQ5byMi.Ye4oKoEa3Ro9llC/.og/at2.uheWG/igi';

  -- Single authorized Admin account: Admin (NO demo proctors, NO demo students)
  INSERT IGNORE INTO users (
    login_id, password_hash, role_id, full_name, email, phone,
    status, is_registered, is_active, is_activated, approval_status, approved_at, activated_at
  ) VALUES (
    'Admin', v_placeholder_hash, 1,
    'Administrator', 'admin@su.edu.et', '+251-33-666-0101',
    'Active', 1, 1, 1, 'APPROVED', NOW(), NOW()
  );

  SELECT id INTO v_admin_id FROM users WHERE login_id = 'Admin' LIMIT 1;
  INSERT IGNORE INTO admin_profiles (user_id, title, office_location)
  VALUES (v_admin_id, 'Administrator', 'Central Residence Directorate');

  -- Generate all 25 structural dormitory blocks (idempotent)
  SET b = 1;
  WHILE b <= 25 DO
    SET v_block_code = CONCAT('B', b);
    SET v_gender = IF(b <= 10, 'Female', 'Male');
    SET is_type_a = IF(b IN (1,2,3,4,9,10,11,12,13,14), 1, 0);
    SET v_total_dorms = IF(is_type_a = 1, 51, 69);
    SET v_toilets = IF(is_type_a = 1, 5, 6);
    SET v_showers = IF(is_type_a = 1, 3, 6);
    SET v_tables = IF(is_type_a = 1, 1, 2);

    IF NOT EXISTS (SELECT 1 FROM blocks WHERE block_code = v_block_code) THEN
      INSERT INTO blocks (block_code, block_number, name, gender, template_id, floors_count, total_dorms, total_beds)
      VALUES (v_block_code, b, CONCAT('Block ', b), v_gender, IF(is_type_a = 1, 1, 2), 3, v_total_dorms, v_total_dorms * 6);
      SET v_block_id = LAST_INSERT_ID();

      -- Special rooms (Store Room & Proctor Office / Dorm Teri)
      INSERT INTO rooms (block_id, floor_id, room_number, room_type, capacity) VALUES
        (v_block_id, NULL, CONCAT(v_block_code, '-STORE'), 'store', 0),
        (v_block_id, NULL, CONCAT(v_block_code, '-TERI'), 'proctor_office', 0);
      INSERT INTO facilities (block_id, floor_id, facility_type, total_count, working_count, damaged_count) VALUES
        (v_block_id, NULL, 'store_room', 1, 1, 0),
        (v_block_id, NULL, 'proctor_office', 1, 1, 0);

      SET f = 1;
      WHILE f <= 3 DO
        IF is_type_a = 1 THEN
          IF f = 1 THEN SET v_floor_name = 'Ground Floor'; SET v_floor_start = 1; SET v_floor_end = 15;
          ELSEIF f = 2 THEN SET v_floor_name = 'Second Floor'; SET v_floor_start = 16; SET v_floor_end = 33;
          ELSE SET v_floor_name = 'Third Floor'; SET v_floor_start = 34; SET v_floor_end = 51;
          END IF;
        ELSE
          IF f = 1 THEN SET v_floor_name = 'Ground Floor'; SET v_floor_start = 1; SET v_floor_end = 21;
          ELSEIF f = 2 THEN SET v_floor_name = 'Second Floor'; SET v_floor_start = 22; SET v_floor_end = 45;
          ELSE SET v_floor_name = 'Third Floor'; SET v_floor_start = 46; SET v_floor_end = 69;
          END IF;
        END IF;

        INSERT INTO floors (block_id, floor_number) VALUES (v_block_id, f);
        SET v_floor_id = LAST_INSERT_ID();

        INSERT INTO facilities (block_id, floor_id, facility_type, total_count, working_count, damaged_count) VALUES
          (v_block_id, v_floor_id, 'toilet', v_toilets, v_toilets, 0),
          (v_block_id, v_floor_id, 'fridge', 1, 1, 0),
          (v_block_id, v_floor_id, 'shower', v_showers, v_showers, 0);

        SET v_dorm_seq = v_floor_start;
        WHILE v_dorm_seq <= v_floor_end DO
          SET v_room_no = CONCAT('Dorm ', v_dorm_seq);
          INSERT INTO rooms (block_id, floor_id, room_number, room_type, capacity)
          VALUES (v_block_id, v_floor_id, v_room_no, 'dorm', 6);
          SET v_room_id = LAST_INSERT_ID();

          SET bed = 1;
          WHILE bed <= 6 DO
            INSERT INTO beds (room_id, bed_number, status) VALUES (v_room_id, bed, 'available');
            SET bed = bed + 1;
          END WHILE;

          INSERT INTO room_inventory (room_id, item_id, total_quantity, good_quantity, damaged_quantity, missing_quantity) VALUES
            (v_room_id, 1, 6, 6, 0, 0),
            (v_room_id, 2, 4, 4, 0, 0),
            (v_room_id, 3, 2, 2, 0, 0),
            (v_room_id, 4, v_tables, v_tables, 0, 0);

          SET v_dorm_seq = v_dorm_seq + 1;
        END WHILE;
        SET f = f + 1;
      END WHILE;
    END IF;
    SET b = b + 1;
  END WHILE;

  -- Seed 68 pre-approved Proctor IDs (PRC-001 .. PRC-068) into registry ONLY (not active logins)
  SET v_prc = 1;
  WHILE v_prc <= 68 DO
    INSERT IGNORE INTO proctor_registry (staff_code, full_name, email, phone, office_room, status)
    VALUES (
      CONCAT('PRC-', LPAD(v_prc, 3, '0')),
      '',
      CONCAT('prc-', LPAD(v_prc, 3, '0'), '@su.edu.et'),
      '',
      '',
      'Pre-Approved'
    );
    SET v_prc = v_prc + 1;
  END WHILE;

  IF NOT EXISTS (SELECT 1 FROM audit_logs WHERE action = 'SYSTEM_INIT') THEN
    INSERT INTO audit_logs (user_id, login_id, action, entity_type, entity_id, ip_address, description)
    VALUES (
      v_admin_id, 'ADM-001', 'SYSTEM_INIT', 'database', '25-blocks', '127.0.0.1',
      'Initialized clean structural database (25 blocks, 75 floors, 1,545 sequential dorms, 9,270 beds, 68 pre-approved Proctor registry IDs, 1 Admin account, zero demo logins).'
    );
  END IF;
END$$
DELIMITER ;

CALL seed_dapms_structural();
DROP PROCEDURE IF EXISTS seed_dapms_structural;
