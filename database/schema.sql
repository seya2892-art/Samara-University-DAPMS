

-- =====================================================================
-- v9 Upgrade: SU_DATA Snapshot & Mawcha (መውጫ) Gate Exit Pass Module
-- =====================================================================

CREATE TABLE IF NOT EXISTS su_data_config (
  id INT PRIMARY KEY,
  config_json LONGTEXT NOT NULL,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS mawcha_settings (
  id INT PRIMARY KEY,
  default_validity_hours INT NOT NULL DEFAULT 72,
  max_pass_days INT NOT NULL DEFAULT 30,
  university_timezone VARCHAR(64) NOT NULL DEFAULT 'Africa/Addis_Ababa',
  attendance_cutoff_hour INT NOT NULL DEFAULT 21,
  updated_by INT NULL,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS property_clearance_records (
  id INT AUTO_INCREMENT PRIMARY KEY,
  student_id INT NOT NULL,
  block_id INT NOT NULL,
  room_id INT NOT NULL,
  bed_id INT NULL,
  overall_status ENUM('PENDING', 'CLEARED', 'HOLD_DAMAGED') NOT NULL,
  inspected_by_user_id INT NOT NULL,
  inspected_at VARCHAR(40) NOT NULL,
  remarks TEXT NOT NULL,
  override_used TINYINT(1) NOT NULL DEFAULT 0,
  override_by_admin_id INT NULL,
  override_reason TEXT NULL,
  override_at VARCHAR(40) NULL,
  FOREIGN KEY (student_id) REFERENCES students(id),
  FOREIGN KEY (block_id) REFERENCES blocks(id),
  FOREIGN KEY (room_id) REFERENCES rooms(id),
  FOREIGN KEY (inspected_by_user_id) REFERENCES users(id),
  FOREIGN KEY (override_by_admin_id) REFERENCES users(id),
  INDEX idx_pcr_student (student_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS property_clearance_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  clearance_id INT NOT NULL,
  item_name ENUM('Bed', 'Locker', 'Key', 'Switch', 'Table') NOT NULL,
  item_status ENUM('CLEARED', 'DAMAGED', 'MISSING', 'NOT_APPLICABLE') NOT NULL,
  remarks VARCHAR(300) NOT NULL DEFAULT '',
  UNIQUE KEY uq_pci_clearance_item (clearance_id, item_name),
  FOREIGN KEY (clearance_id) REFERENCES property_clearance_records(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS mawcha_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  request_ref VARCHAR(40) NOT NULL UNIQUE,
  student_id INT NOT NULL,
  block_id INT NOT NULL,
  room_id INT NOT NULL,
  exit_date VARCHAR(20) NOT NULL,
  expected_return_date VARCHAR(20) NULL,
  reason VARCHAR(80) NOT NULL,
  explanation TEXT NOT NULL,
  emergency_contact VARCHAR(40) NOT NULL DEFAULT '',
  status ENUM('PENDING_PROCTOR_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_PROCTOR_APPROVAL',
  reviewed_by_user_id INT NULL,
  reviewed_at VARCHAR(40) NULL,
  rejection_reason TEXT NULL,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  FOREIGN KEY (student_id) REFERENCES students(id),
  FOREIGN KEY (block_id) REFERENCES blocks(id),
  FOREIGN KEY (room_id) REFERENCES rooms(id),
  FOREIGN KEY (reviewed_by_user_id) REFERENCES users(id),
  INDEX idx_mawcha_req_student (student_id),
  INDEX idx_mawcha_req_status (status),
  INDEX idx_mawcha_req_block (block_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS mawcha_passes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  pass_code VARCHAR(40) NOT NULL UNIQUE,
  verification_token_hash CHAR(64) NOT NULL UNIQUE,
  token_nonce VARCHAR(64) NOT NULL,
  request_id INT NULL,
  student_id INT NOT NULL,
  block_id INT NOT NULL,
  room_id INT NOT NULL,
  bed_id INT NULL,
  clearance_id INT NOT NULL,
  exit_date VARCHAR(20) NOT NULL,
  expected_return_date VARCHAR(20) NULL,
  reason VARCHAR(80) NOT NULL,
  explanation TEXT NOT NULL,
  emergency_contact VARCHAR(40) NOT NULL DEFAULT '',
  issued_by_user_id INT NOT NULL,
  issued_at VARCHAR(40) NOT NULL,
  expires_at VARCHAR(40) NOT NULL,
  status ENUM('ISSUED', 'EXITED', 'RETURNED', 'CANCELLED', 'EXPIRED') NOT NULL DEFAULT 'ISSUED',
  gate_exited_at VARCHAR(40) NULL,
  gate_verified_by_user_id INT NULL,
  exit_recorded_by_role VARCHAR(20) NOT NULL DEFAULT '',
  returned_at VARCHAR(40) NULL,
  returned_by_user_id INT NULL,
  return_confirmed_by_role VARCHAR(20) NOT NULL DEFAULT '',
  cancelled_at VARCHAR(40) NULL,
  cancelled_by_user_id INT NULL,
  cancelled_by_role VARCHAR(20) NOT NULL DEFAULT '',
  cancellation_reason TEXT NULL,
  updated_at VARCHAR(40) NOT NULL,
  FOREIGN KEY (request_id) REFERENCES mawcha_requests(id),
  FOREIGN KEY (student_id) REFERENCES students(id),
  FOREIGN KEY (block_id) REFERENCES blocks(id),
  FOREIGN KEY (room_id) REFERENCES rooms(id),
  FOREIGN KEY (clearance_id) REFERENCES property_clearance_records(id),
  FOREIGN KEY (issued_by_user_id) REFERENCES users(id),
  FOREIGN KEY (gate_verified_by_user_id) REFERENCES users(id),
  FOREIGN KEY (returned_by_user_id) REFERENCES users(id),
  FOREIGN KEY (cancelled_by_user_id) REFERENCES users(id),
  INDEX idx_mawcha_pass_student (student_id),
  INDEX idx_mawcha_pass_status (status),
  INDEX idx_mawcha_pass_block (block_id),
  INDEX idx_mawcha_pass_exit_date (exit_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS mawcha_verification_events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  pass_id INT NULL,
  pass_code_attempted VARCHAR(64) NOT NULL,
  result VARCHAR(40) NOT NULL,
  gate_user_id INT NULL,
  gate_label VARCHAR(120) NOT NULL DEFAULT '',
  ip_address VARCHAR(64) NOT NULL DEFAULT '',
  note VARCHAR(400) NOT NULL DEFAULT '',
  created_at VARCHAR(40) NOT NULL,
  FOREIGN KEY (pass_id) REFERENCES mawcha_passes(id),
  FOREIGN KEY (gate_user_id) REFERENCES users(id),
  INDEX idx_mve_pass (pass_id),
  INDEX idx_mve_code (pass_code_attempted)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
