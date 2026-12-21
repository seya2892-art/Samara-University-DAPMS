import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import initSqlJs, { type Database, type SqlValue } from 'sql.js';
import { SU_DATA } from '../shared/suData.ts';

const STORAGE_DIR = path.resolve(
  process.env.STORAGE_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(process.cwd(), 'storage')
);
const DB_PATH = path.join(STORAGE_DIR, 'dapms.sqlite');

let dbInstance: Database | null = null;
let inTransaction = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let persistDirty = false;
let persistInProgress = false;

function hashSeedPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function getDb(): Database {
  if (!dbInstance) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return dbInstance;
}

export function getStorageInfo(): { storageDir: string; dbPath: string } {
  return { storageDir: STORAGE_DIR, dbPath: DB_PATH };
}

export function persistNow(): void {
  if (!dbInstance) return;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (persistInProgress) {
    persistDirty = true;
    return;
  }
  persistInProgress = true;
  persistDirty = false;
  const tmpPath = `${DB_PATH}.tmp`;
  try {
    if (!fs.existsSync(STORAGE_DIR)) {
      fs.mkdirSync(STORAGE_DIR, { recursive: true });
    }
    const data = dbInstance.export();
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, DB_PATH);
  } catch (err) {
    persistDirty = true;
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  } finally {
    persistInProgress = false;
  }
}

const PERSIST_DEBOUNCE_MS = Number(process.env.DAPMS_PERSIST_DEBOUNCE_MS || 150);

function schedulePersist(): void {
  if (inTransaction) {
    persistDirty = true;
    return;
  }
  persistDirty = true;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (!persistDirty || inTransaction) return;
    try {
      persistNow();
    } catch (err) {
      console.error('[DAPMS DB Persist Error]', err);
    }
  }, PERSIST_DEBOUNCE_MS);
  if (typeof persistTimer.unref === 'function') {
    persistTimer.unref();
  }
}

let shutdownRegistered = false;
function registerShutdownFlush(): void {
  if (shutdownRegistered) return;
  shutdownRegistered = true;
  const flush = () => {
    try {
      if (persistDirty || persistTimer) {
        persistNow();
      }
    } catch {
      // Best-effort flush on exit
    }
  };
  process.on('beforeExit', flush);
  process.on('SIGINT', () => {
    flush();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    flush();
    process.exit(0);
  });
}

export function queryAll<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): T[] {
  const db = getDb();
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const results: T[] = [];
    while (stmt.step()) {
      results.push(stmt.getAsObject() as T);
    }
    return results;
  } finally {
    stmt.free();
  }
}

export function queryOne<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): T | null {
  const rows = queryAll<T>(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

export function execute(sql: string, params: SqlValue[] = []): { lastInsertRowid: number; changes: number } {
  const db = getDb();
  db.run(sql, params);
  const changes = db.getRowsModified();
  const idRow = queryOne<{ id: number }>(`SELECT last_insert_rowid() AS id`);
  schedulePersist();
  return { lastInsertRowid: Number(idRow?.id || 0), changes };
}

export function withTransaction<T>(fn: () => T): T {
  const db = getDb();
  const outer = inTransaction;
  if (!outer) {
    db.run('BEGIN TRANSACTION;');
    inTransaction = true;
  }
  try {
    const result = fn();
    if (!outer) {
      db.run('COMMIT;');
      inTransaction = false;
      persistNow();
    }
    return result;
  } catch (err) {
    if (!outer) {
      try {
        db.run('ROLLBACK;');
      } catch {
        // Ignore rollback failure
      }
      inTransaction = false;
    }
    throw err;
  }
}

function createSchema(db: Database): void {
  db.run(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE CHECK (name IN ('admin', 'proctor', 'student')),
      label TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      login_id TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role_id INTEGER NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
      is_registered INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_activated INTEGER NOT NULL DEFAULT 0,
      approval_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
      approved_by INTEGER,
      approved_at TEXT,
      activated_at TEXT,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      last_login_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (role_id) REFERENCES roles(id),
      FOREIGN KEY (approved_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS admin_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE,
      title TEXT NOT NULL DEFAULT 'Administrator',
      office_location TEXT DEFAULT 'Central Residence Directorate',
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      ip_address TEXT DEFAULT 'local',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS proctors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE,
      staff_code TEXT NOT NULL UNIQUE,
      office_room TEXT DEFAULT '',
      hire_date TEXT,
      notes TEXT DEFAULT '',
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS block_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_code TEXT NOT NULL UNIQUE CHECK (template_code IN ('A', 'B')),
      name TEXT NOT NULL,
      floors_count INTEGER NOT NULL DEFAULT 3,
      dorms_per_floor INTEGER NOT NULL,
      toilets_per_floor INTEGER NOT NULL,
      fridges_per_floor INTEGER NOT NULL,
      showers_per_floor INTEGER NOT NULL,
      store_rooms INTEGER NOT NULL DEFAULT 1,
      proctor_offices INTEGER NOT NULL DEFAULT 1,
      beds_per_dorm INTEGER NOT NULL DEFAULT 6,
      lockers_per_dorm INTEGER NOT NULL DEFAULT 4,
      sockets_per_dorm INTEGER NOT NULL DEFAULT 2,
      tables_per_dorm INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blocks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      block_code TEXT NOT NULL UNIQUE,
      block_number INTEGER NOT NULL UNIQUE CHECK (block_number BETWEEN 1 AND 25),
      name TEXT NOT NULL,
      gender TEXT NOT NULL CHECK (gender IN ('Female', 'Male')),
      template_id INTEGER NOT NULL,
      floors_count INTEGER NOT NULL DEFAULT 3,
      total_dorms INTEGER NOT NULL,
      total_beds INTEGER NOT NULL,
      latitude REAL,
      longitude REAL,
      location_verified INTEGER NOT NULL DEFAULT 0,
      location_updated_at TEXT,
      location_updated_by INTEGER,
      FOREIGN KEY (template_id) REFERENCES block_templates(id)
    );

    CREATE TABLE IF NOT EXISTS floors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      block_id INTEGER NOT NULL,
      floor_number INTEGER NOT NULL CHECK (floor_number BETWEEN 1 AND 3),
      floor_name TEXT DEFAULT '',
      start_dorm_number INTEGER,
      end_dorm_number INTEGER,
      created_at TEXT,
      updated_at TEXT,
      UNIQUE (block_id, floor_number),
      FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      block_id INTEGER NOT NULL,
      floor_id INTEGER,
      room_number TEXT NOT NULL,
      room_type TEXT NOT NULL CHECK (room_type IN ('dorm', 'store', 'proctor_office')),
      capacity INTEGER NOT NULL DEFAULT 0,
      UNIQUE (block_id, room_number),
      FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE,
      FOREIGN KEY (floor_id) REFERENCES floors(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS beds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      bed_number INTEGER NOT NULL CHECK (bed_number BETWEEN 1 AND 6),
      status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'occupied', 'maintenance')),
      UNIQUE (room_id, bed_number),
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER UNIQUE,
      student_id TEXT NOT NULL UNIQUE,
      normalized_student_id TEXT NOT NULL UNIQUE,
      entry_year INTEGER NOT NULL CHECK (entry_year BETWEEN 2000 AND 2099),
      full_name TEXT NOT NULL,
      gender TEXT NOT NULL CHECK (gender IN ('Female', 'Male')),
      college TEXT NOT NULL,
      department TEXT NOT NULL,
      program TEXT NOT NULL DEFAULT 'BSc/BA Degree',
      admission_status TEXT NOT NULL DEFAULT 'Regular',
      block_id INTEGER,
      floor_id INTEGER,
      room_id INTEGER,
      bed_id INTEGER UNIQUE,
      status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive', 'Transferred', 'Graduated')),
      registered_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (block_id) REFERENCES blocks(id),
      FOREIGN KEY (floor_id) REFERENCES floors(id),
      FOREIGN KEY (room_id) REFERENCES rooms(id),
      FOREIGN KEY (bed_id) REFERENCES beds(id)
    );

    CREATE TABLE IF NOT EXISTS account_activation_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      role TEXT NOT NULL CHECK (role IN ('student', 'proctor')),
      identifier TEXT NOT NULL,
      display_identifier TEXT NOT NULL,
      full_name TEXT NOT NULL,
      college TEXT DEFAULT '',
      department TEXT DEFAULT '',
      program TEXT DEFAULT '',
      email TEXT DEFAULT '',
      password_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
      rejection_reason TEXT DEFAULT '',
      reviewed_by INTEGER,
      requested_at TEXT NOT NULL,
      reviewed_at TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (reviewed_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS approval_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id INTEGER,
      role TEXT NOT NULL,
      identifier TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('REQUESTED', 'APPROVED', 'REJECTED', 'ACTIVATED', 'DEACTIVATED')),
      reason TEXT DEFAULT '',
      acted_by INTEGER,
      acted_at TEXT NOT NULL,
      FOREIGN KEY (request_id) REFERENCES account_activation_requests(id) ON DELETE SET NULL,
      FOREIGN KEY (acted_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS student_room_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      from_block_id INTEGER,
      from_room_id INTEGER,
      from_bed_id INTEGER,
      to_block_id INTEGER,
      to_room_id INTEGER,
      to_bed_id INTEGER,
      changed_by INTEGER NOT NULL,
      reason TEXT DEFAULT '',
      changed_at TEXT NOT NULL,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (changed_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS block_proctor_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      block_id INTEGER NOT NULL,
      proctor_id INTEGER NOT NULL,
      assigned_by INTEGER NOT NULL,
      assigned_at TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      UNIQUE (block_id, proctor_id, is_active),
      FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE,
      FOREIGN KEY (proctor_id) REFERENCES proctors(id) ON DELETE CASCADE,
      FOREIGN KEY (assigned_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS facilities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      block_id INTEGER NOT NULL,
      floor_id INTEGER,
      facility_type TEXT NOT NULL CHECK (facility_type IN ('toilet', 'fridge', 'shower', 'store_room', 'proctor_office')),
      total_count INTEGER NOT NULL DEFAULT 0,
      working_count INTEGER NOT NULL DEFAULT 0,
      damaged_count INTEGER NOT NULL DEFAULT 0,
      notes TEXT DEFAULT '',
      updated_at TEXT NOT NULL,
      FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE,
      FOREIGN KEY (floor_id) REFERENCES floors(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'pcs'
    );

    CREATE TABLE IF NOT EXISTS room_inventory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id INTEGER NOT NULL,
      item_id INTEGER NOT NULL,
      total_quantity INTEGER NOT NULL CHECK (total_quantity >= 0),
      good_quantity INTEGER NOT NULL CHECK (good_quantity >= 0),
      damaged_quantity INTEGER NOT NULL DEFAULT 0 CHECK (damaged_quantity >= 0),
      missing_quantity INTEGER NOT NULL DEFAULT 0 CHECK (missing_quantity >= 0),
      last_inspected_at TEXT,
      recorded_by INTEGER,
      remarks TEXT DEFAULT '',
      UNIQUE (room_id, item_id),
      CHECK (good_quantity + damaged_quantity + missing_quantity = total_quantity),
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (item_id) REFERENCES inventory_items(id),
      FOREIGN KEY (recorded_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS inventory_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_inventory_id INTEGER NOT NULL,
      room_id INTEGER NOT NULL,
      item_id INTEGER NOT NULL,
      prev_good INTEGER NOT NULL,
      prev_damaged INTEGER NOT NULL,
      prev_missing INTEGER NOT NULL,
      new_good INTEGER NOT NULL,
      new_damaged INTEGER NOT NULL,
      new_missing INTEGER NOT NULL,
      remark TEXT DEFAULT '',
      updated_by INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (room_inventory_id) REFERENCES room_inventory(id) ON DELETE CASCADE,
      FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE,
      FOREIGN KEY (item_id) REFERENCES inventory_items(id),
      FOREIGN KEY (updated_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS facility_issues (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      block_id INTEGER NOT NULL,
      floor_id INTEGER,
      room_id INTEGER,
      location_detail TEXT NOT NULL,
      description TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Low', 'Medium', 'High', 'Critical')),
      assigned_responsibility TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'In Progress', 'Resolved')),
      reported_by INTEGER NOT NULL,
      resolved_by INTEGER,
      report_date TEXT NOT NULL,
      resolved_at TEXT,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE,
      FOREIGN KEY (floor_id) REFERENCES floors(id),
      FOREIGN KEY (room_id) REFERENCES rooms(id),
      FOREIGN KEY (reported_by) REFERENCES users(id),
      FOREIGN KEY (resolved_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS attendance_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      block_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      submitted_by INTEGER NOT NULL,
      submitted_at TEXT NOT NULL,
      updated_by INTEGER,
      updated_at TEXT NOT NULL,
      total_students INTEGER NOT NULL DEFAULT 0,
      gps_lat REAL,
      gps_lng REAL,
      gps_accuracy REAL,
      gps_status TEXT NOT NULL DEFAULT 'unavailable',
      gps_distance_m REAL,
      UNIQUE (block_id, attendance_date),
      FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE,
      FOREIGN KEY (submitted_by) REFERENCES users(id),
      FOREIGN KEY (updated_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS attendance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      block_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      session TEXT NOT NULL DEFAULT 'Nightly' CHECK (session = 'Nightly'),
      status TEXT NOT NULL CHECK (status IN ('Present', 'Absent', 'Permission', 'Sick', 'Late')),
      remark TEXT DEFAULT '',
      recorded_by INTEGER NOT NULL,
      modified_by INTEGER,
      recorded_at TEXT NOT NULL,
      modified_at TEXT,
      UNIQUE (student_id, attendance_date),
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE,
      FOREIGN KEY (recorded_by) REFERENCES users(id),
      FOREIGN KEY (modified_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS attendance_corrections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attendance_record_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL,
      block_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      original_status TEXT NOT NULL,
      original_remark TEXT DEFAULT '',
      corrected_status TEXT NOT NULL CHECK (corrected_status IN ('Present', 'Absent', 'Permission', 'Sick', 'Late')),
      corrected_remark TEXT DEFAULT '',
      reason TEXT NOT NULL,
      corrected_by INTEGER NOT NULL,
      corrected_at TEXT NOT NULL,
      FOREIGN KEY (attendance_record_id) REFERENCES attendance_records(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE,
      FOREIGN KEY (corrected_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS warning_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      mode TEXT NOT NULL DEFAULT 'total' CHECK (mode IN ('total', 'consecutive')),
      threshold INTEGER NOT NULL DEFAULT 3,
      academic_year TEXT NOT NULL DEFAULT '2025/2026',
      semester TEXT NOT NULL DEFAULT 'Semester II',
      university_name TEXT NOT NULL DEFAULT 'Samara University',
      office_name TEXT NOT NULL DEFAULT 'Office of Student Dormitory & Residence Affairs',
      updated_by INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS student_warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      warning_type TEXT NOT NULL,
      absence_count INTEGER NOT NULL,
      threshold_used INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Notice Issued', 'Resolved')),
      notice_issued_at TEXT,
      issued_by INTEGER,
      notice_ref TEXT NOT NULL UNIQUE,
      remarks TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (issued_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS permission_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      block_id INTEGER NOT NULL,
      request_type TEXT NOT NULL CHECK (request_type IN ('Permission', 'Sick')),
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected')),
      review_note TEXT DEFAULT '',
      reviewed_by INTEGER,
      created_at TEXT NOT NULL,
      reviewed_at TEXT,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (block_id) REFERENCES blocks(id),
      FOREIGN KEY (reviewed_by) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS store_office_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      block_id INTEGER NOT NULL,
      note_type TEXT NOT NULL CHECK (note_type IN ('Store Room', 'Proctor Office')),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      author_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (block_id) REFERENCES blocks(id) ON DELETE CASCADE,
      FOREIGN KEY (author_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      login_id TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      ip_address TEXT DEFAULT 'local',
      description TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS colleges (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      college_id INTEGER NOT NULL,
      code TEXT DEFAULT '',
      name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      UNIQUE (college_id, name),
      FOREIGN KEY (college_id) REFERENCES colleges(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS programs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      department_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      degree_level TEXT NOT NULL DEFAULT 'Undergraduate',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      UNIQUE (department_id, name),
      FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS proctor_registry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      staff_code TEXT NOT NULL UNIQUE,
      full_name TEXT DEFAULT '',
      email TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      office_room TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pre-Approved' CHECK (status IN ('Pre-Approved', 'Requested', 'Active', 'Inactive')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS campus_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      campus_lat REAL NOT NULL DEFAULT 11.7932,
      campus_lng REAL NOT NULL DEFAULT 41.0058,
      campus_location_verified INTEGER NOT NULL DEFAULT 0,
      geofence_radius_m INTEGER NOT NULL DEFAULT 500,
      gps_verification_enabled INTEGER NOT NULL DEFAULT 0,
      updated_by INTEGER,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_records(attendance_date);
    CREATE INDEX IF NOT EXISTS idx_attendance_student ON attendance_records(student_id);
    CREATE INDEX IF NOT EXISTS idx_attendance_block ON attendance_records(block_id);
    CREATE INDEX IF NOT EXISTS idx_students_block ON students(block_id);
    CREATE INDEX IF NOT EXISTS idx_students_status ON students(status);
    CREATE INDEX IF NOT EXISTS idx_students_entry_year ON students(entry_year);
    CREATE INDEX IF NOT EXISTS idx_warnings_status ON student_warnings(status);
    CREATE INDEX IF NOT EXISTS idx_issues_block_status ON facility_issues(block_id, status);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_activation_req_status ON account_activation_requests(role, status, identifier);
    CREATE INDEX IF NOT EXISTS idx_approval_hist_req ON approval_history(request_id);
    CREATE TABLE IF NOT EXISTS admission_statuses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL UNIQUE,
      description TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bed_assignments (
      assignment_id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      block_id INTEGER NOT NULL,
      floor_id INTEGER,
      room_id INTEGER NOT NULL,
      dorm_number TEXT NOT NULL,
      bed_id INTEGER NOT NULL,
      bed_number INTEGER NOT NULL CHECK (bed_number BETWEEN 1 AND 6),
      assigned_by_admin_id INTEGER,
      assigned_at TEXT NOT NULL,
      assignment_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (assignment_status IN ('ACTIVE', 'RELEASED', 'TRANSFERRED', 'SWAPPED')),
      released_at TEXT,
      active_bed_key TEXT UNIQUE,
      active_student_key INTEGER UNIQUE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (block_id) REFERENCES blocks(id),
      FOREIGN KEY (floor_id) REFERENCES floors(id),
      FOREIGN KEY (room_id) REFERENCES rooms(id),
      FOREIGN KEY (bed_id) REFERENCES beds(id),
      FOREIGN KEY (assigned_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS transfer_logs (
      transfer_id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      previous_block_id INTEGER,
      previous_floor_id INTEGER,
      previous_room_id INTEGER,
      previous_dorm_number TEXT,
      previous_bed_id INTEGER,
      previous_bed_number INTEGER,
      new_block_id INTEGER,
      new_floor_id INTEGER,
      new_room_id INTEGER,
      new_dorm_number TEXT,
      new_bed_id INTEGER,
      new_bed_number INTEGER,
      transfer_type TEXT NOT NULL CHECK (transfer_type IN ('INITIAL', 'TRANSFER', 'SWAP', 'RELEASE')),
      paired_student_id INTEGER,
      reason TEXT DEFAULT '',
      transferred_by_admin_id INTEGER,
      transferred_at TEXT NOT NULL,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (paired_student_id) REFERENCES students(id) ON DELETE SET NULL,
      FOREIGN KEY (transferred_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS student_activation_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_by_admin_id INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (created_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS bulk_import_batches (
      import_id INTEGER PRIMARY KEY AUTOINCREMENT,
      original_file_name TEXT NOT NULL,
      imported_by_admin_id INTEGER,
      total_rows INTEGER NOT NULL DEFAULT 0,
      valid_rows INTEGER NOT NULL DEFAULT 0,
      invalid_rows INTEGER NOT NULL DEFAULT 0,
      successful_rows INTEGER NOT NULL DEFAULT 0,
      failed_rows INTEGER NOT NULL DEFAULT 0,
      import_status TEXT NOT NULL DEFAULT 'DRY_RUN' CHECK (import_status IN ('DRY_RUN', 'COMPLETED', 'PARTIAL', 'FAILED')),
      created_at TEXT NOT NULL,
      completed_at TEXT,
      FOREIGN KEY (imported_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS bulk_import_errors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      import_id INTEGER NOT NULL,
      row_number INTEGER NOT NULL,
      student_id_raw TEXT DEFAULT '',
      error_code TEXT NOT NULL,
      error_description TEXT NOT NULL,
      FOREIGN KEY (import_id) REFERENCES bulk_import_batches(import_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_dept_college ON departments(college_id);
    CREATE INDEX IF NOT EXISTS idx_prog_dept ON programs(department_id);
    CREATE INDEX IF NOT EXISTS idx_bed_assign_student ON bed_assignments(student_id);
    CREATE INDEX IF NOT EXISTS idx_bed_assign_status ON bed_assignments(assignment_status);
    CREATE INDEX IF NOT EXISTS idx_transfer_student ON transfer_logs(student_id);
    CREATE INDEX IF NOT EXISTS idx_transfer_date ON transfer_logs(transferred_at);
    CREATE INDEX IF NOT EXISTS idx_sat_student ON student_activation_tokens(student_id);
    CREATE INDEX IF NOT EXISTS idx_bie_import ON bulk_import_errors(import_id);

    CREATE TABLE IF NOT EXISTS student_registry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT NOT NULL,
      normalized_student_id TEXT NOT NULL UNIQUE,
      entry_year INTEGER NOT NULL CHECK (entry_year BETWEEN 2000 AND 2099),
      full_name TEXT NOT NULL,
      gender TEXT NOT NULL CHECK (gender IN ('Female', 'Male')),
      college TEXT NOT NULL,
      department TEXT NOT NULL,
      program TEXT NOT NULL DEFAULT 'BSc/BA Degree',
      admission_status TEXT NOT NULL DEFAULT 'Regular / Degree',
      source TEXT NOT NULL DEFAULT 'ADMIN_REGISTRATION' CHECK (source IN ('ADMIN_REGISTRATION', 'BULK_IMPORT', 'ROSTER_IMPORT', 'LEGACY_SYNC', 'ADMIN_OVERRIDE')),
      created_by_admin_id INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (created_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS service_definitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      service_code TEXT NOT NULL UNIQUE,
      service_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      is_default INTEGER NOT NULL DEFAULT 1,
      is_optional INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS student_service_access (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      service_id INTEGER NOT NULL,
      service_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (service_status IN ('ACTIVE', 'RESTRICTED', 'PENDING', 'REVOKED')),
      restriction_reason TEXT DEFAULT '',
      manually_revoked INTEGER NOT NULL DEFAULT 0,
      granted_by_admin_id INTEGER,
      updated_by_admin_id INTEGER,
      granted_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (student_id, service_id),
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (service_id) REFERENCES service_definitions(id) ON DELETE CASCADE,
      FOREIGN KEY (granted_by_admin_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (updated_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS service_access_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      service_code TEXT NOT NULL,
      action TEXT NOT NULL,
      previous_status TEXT,
      new_status TEXT NOT NULL,
      reason TEXT DEFAULT '',
      acted_by_admin_id INTEGER,
      acted_at TEXT NOT NULL,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (acted_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_student_reg_norm ON student_registry(normalized_student_id);
    CREATE INDEX IF NOT EXISTS idx_ssa_student ON student_service_access(student_id);
    CREATE INDEX IF NOT EXISTS idx_ssa_status ON student_service_access(service_status);
    CREATE INDEX IF NOT EXISTS idx_saal_student ON service_access_audit_logs(student_id);
  `);
}

function ensureSchemaV4Columns(db: Database): void {
  const colsRes = db.exec(`PRAGMA table_info(users)`);
  const existing = new Set<string>(colsRes.length ? colsRes[0].values.map((r) => String(r[1])) : []);
  if (!existing.has('is_registered')) {
    db.run(`ALTER TABLE users ADD COLUMN is_registered INTEGER NOT NULL DEFAULT 0`);
    // Mark already-activated accounts (including Admin) as registered
    db.run(`UPDATE users SET is_registered = is_activated`);
  }
  if (!existing.has('is_active')) {
    db.run(`ALTER TABLE users ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1`);
    db.run(`UPDATE users SET is_active = CASE WHEN status = 'Active' THEN 1 ELSE 0 END`);
  }
  if (!existing.has('approval_status')) {
    db.run(`ALTER TABLE users ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'PENDING'`);
    db.run(`UPDATE users SET approval_status = CASE WHEN is_activated = 1 THEN 'APPROVED' ELSE 'PENDING' END`);
  }
  if (!existing.has('approved_by')) {
    db.run(`ALTER TABLE users ADD COLUMN approved_by INTEGER`);
  }
  if (!existing.has('approved_at')) {
    db.run(`ALTER TABLE users ADD COLUMN approved_at TEXT`);
  }
  // Ensure the Admin account is always marked active, registered, activated, and approved
  db.run(
    `UPDATE users SET status = 'Active', is_active = 1, is_registered = 1, is_activated = 1, approval_status = 'APPROVED'
     WHERE login_id = 'ADM-001'`
  );
}

function ensureSchemaV5(db: Database): void {
  const now = new Date().toISOString();

  // 1. Add GPS columns to blocks if missing
  const blockColsRes = db.exec(`PRAGMA table_info(blocks)`);
  const blockCols = new Set<string>(blockColsRes.length ? blockColsRes[0].values.map((r) => String(r[1])) : []);
  if (!blockCols.has('latitude')) db.run(`ALTER TABLE blocks ADD COLUMN latitude REAL`);
  if (!blockCols.has('longitude')) db.run(`ALTER TABLE blocks ADD COLUMN longitude REAL`);
  if (!blockCols.has('location_verified')) db.run(`ALTER TABLE blocks ADD COLUMN location_verified INTEGER NOT NULL DEFAULT 0`);
  if (!blockCols.has('location_updated_at')) db.run(`ALTER TABLE blocks ADD COLUMN location_updated_at TEXT`);
  if (!blockCols.has('location_updated_by')) db.run(`ALTER TABLE blocks ADD COLUMN location_updated_by INTEGER`);

  // 2. Add GPS columns to attendance_submissions if missing
  const attColsRes = db.exec(`PRAGMA table_info(attendance_submissions)`);
  const attCols = new Set<string>(attColsRes.length ? attColsRes[0].values.map((r) => String(r[1])) : []);
  if (!attCols.has('gps_lat')) db.run(`ALTER TABLE attendance_submissions ADD COLUMN gps_lat REAL`);
  if (!attCols.has('gps_lng')) db.run(`ALTER TABLE attendance_submissions ADD COLUMN gps_lng REAL`);
  if (!attCols.has('gps_accuracy')) db.run(`ALTER TABLE attendance_submissions ADD COLUMN gps_accuracy REAL`);
  if (!attCols.has('gps_status')) db.run(`ALTER TABLE attendance_submissions ADD COLUMN gps_status TEXT NOT NULL DEFAULT 'unavailable'`);
  if (!attCols.has('gps_distance_m')) db.run(`ALTER TABLE attendance_submissions ADD COLUMN gps_distance_m REAL`);

  // 3. Seed default unverified campus center (Semera, Afar Region, Ethiopia)
  db.run(
    `INSERT OR IGNORE INTO campus_settings (id, campus_lat, campus_lng, campus_location_verified, geofence_radius_m, gps_verification_enabled, updated_at)
     VALUES (1, 11.7932, 41.0058, 0, 500, 0, ?)`,
    [now]
  );

  // 4. Seed exactly 68 pre-approved Proctor IDs (PRC-001 through PRC-068) into proctor_registry ONLY
  //    (NOT active demo user accounts — cannot log in until requested & Admin approves)
  const regCount = queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM proctor_registry`)?.c || 0;
  if (regCount < 68) {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO proctor_registry (staff_code, full_name, email, phone, office_room, status, created_at, updated_at)
       VALUES (?, '', ?, '', '', 'Pre-Approved', ?, ?)`
    );
    try {
      for (let i = 1; i <= 68; i++) {
        const code = `PRC-${String(i).padStart(3, '0')}`;
        stmt.run([code, `${code.toLowerCase()}@su.edu.et`, now, now]);
      }
    } finally {
      stmt.free();
    }
  }

  // 5. Migrate dormitory room_number values to strict sequential numbering: Dorm 1..Dorm 51 / Dorm 1..Dorm 69
  const nonSeq = queryOne<{ c: number }>(
    `SELECT COUNT(*) AS c FROM rooms WHERE room_type = 'dorm' AND room_number NOT LIKE 'Dorm %'`
  )?.c || 0;
  if (nonSeq > 0) {
    withTransaction(() => {
      const blocks = queryAll<{ id: number; block_number: number }>(`SELECT id, block_number FROM blocks ORDER BY block_number`);
      const upd = db.prepare(`UPDATE rooms SET room_number = ? WHERE id = ?`);
      try {
        for (const blk of blocks) {
          const dorms = queryAll<{ id: number; floor_number: number; room_number: string }>(
            `SELECT r.id, f.floor_number, r.room_number
             FROM rooms r
             JOIN floors f ON f.id = r.floor_id
             WHERE r.block_id = ? AND r.room_type = 'dorm'
             ORDER BY f.floor_number ASC, r.room_number ASC`,
            [blk.id]
          );
          // Pass 1: temporary unique names to avoid UNIQUE(block_id, room_number) collisions
          for (const rm of dorms) {
            upd.run([`TMP_SEQ_${rm.id}`, rm.id]);
          }
          // Pass 2: strict sequential Dorm 1 .. Dorm 51/69
          for (let idx = 0; idx < dorms.length; idx++) {
            upd.run([`Dorm ${idx + 1}`, dorms[idx].id]);
          }
        }
      } finally {
        upd.free();
      }
    });
  }
}

function ensureSchemaV6(db: Database): void {
  const now = new Date().toISOString();

  // 1. Extend students table with v6 catalog, admin registration, and activation metadata
  const stuColsRes = db.exec(`PRAGMA table_info(students)`);
  const stuCols = new Set<string>(stuColsRes.length ? stuColsRes[0].values.map((r) => String(r[1])) : []);
  if (!stuCols.has('college_id')) db.run(`ALTER TABLE students ADD COLUMN college_id INTEGER`);
  if (!stuCols.has('department_id')) db.run(`ALTER TABLE students ADD COLUMN department_id INTEGER`);
  if (!stuCols.has('ad_status_id')) db.run(`ALTER TABLE students ADD COLUMN ad_status_id INTEGER`);
  if (!stuCols.has('registered_by_admin_id')) db.run(`ALTER TABLE students ADD COLUMN registered_by_admin_id INTEGER`);
  if (!stuCols.has('activation_method')) db.run(`ALTER TABLE students ADD COLUMN activation_method TEXT NOT NULL DEFAULT 'MANUAL_FORM'`);
  if (!stuCols.has('updated_at')) db.run(`ALTER TABLE students ADD COLUMN updated_at TEXT`);

  // 2. Seed editable default Admission Status catalog entries (Admin manages these under Settings)
  const statusCount = queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM admission_statuses`)?.c || 0;
  if (statusCount === 0) {
    const stmt = db.prepare(
      `INSERT OR IGNORE INTO admission_statuses (code, name, description, is_active, sort_order, created_at)
       VALUES (?, ?, ?, 1, ?, ?)`
    );
    try {
      const defaults: Array<[string, string, string, number]> = [
        ['REG', 'Regular / Degree', 'Full-time regular undergraduate or degree student', 1],
        ['EXT', 'Extension', 'Evening or weekend extension program student', 2],
        ['SUM', 'Summer', 'Summer in-service program student', 3],
        ['REM', 'Remediation', 'Remedial program student', 4],
        ['OTH', 'Other', 'Other officially approved admission status', 5],
      ];
      for (const [code, name, desc, sortOrder] of defaults) {
        stmt.run([code, name, desc, sortOrder, now]);
      }
    } finally {
      stmt.free();
    }
  }

  // 3. Backfill bed_assignments from any existing Active students who don't yet have an ACTIVE row
  const activeStudents = queryAll<{
    id: number;
    block_id: number;
    floor_id: number | null;
    room_id: number;
    bed_id: number;
    block_code: string;
    room_number: string;
    bed_number: number;
    created_at: string;
  }>(
    `SELECT s.id, s.block_id, s.floor_id, s.room_id, s.bed_id, b.block_code, r.room_number, bd.bed_number, s.created_at
     FROM students s
     JOIN blocks b ON b.id = s.block_id
     JOIN rooms r ON r.id = s.room_id
     JOIN beds bd ON bd.id = s.bed_id
     LEFT JOIN bed_assignments ba ON ba.student_id = s.id AND ba.assignment_status = 'ACTIVE'
     WHERE s.status = 'Active' AND s.bed_id IS NOT NULL AND ba.assignment_id IS NULL`
  );
  if (activeStudents.length > 0) {
    const ins = db.prepare(
      `INSERT OR IGNORE INTO bed_assignments
        (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number, assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, 'ACTIVE', ?, ?)`
    );
    try {
      for (const s of activeStudents) {
        const bedKey = `${s.block_code}:${s.room_number}:${s.bed_number}`;
        ins.run([s.id, s.block_id, s.floor_id, s.room_id, s.room_number, s.bed_id, s.bed_number, s.created_at || now, bedKey, s.id]);
      }
    } finally {
      ins.free();
    }
  }
}

export const DEFAULT_SERVICES: ReadonlyArray<{
  code: string;
  name: string;
  description: string;
  isDefault: number;
  isOptional: number;
  sortOrder: number;
}> = [
  {
    code: 'DORM_BED_ACCESS',
    name: 'Dorm & Bed Access',
    description: 'View assigned dormitory block, floor, dorm number, bed number, and accommodation status.',
    isDefault: 1,
    isOptional: 0,
    sortOrder: 1,
  },
  {
    code: 'NIGHTLY_ATTENDANCE',
    name: 'Nightly Attendance Tracking',
    description: 'View nightly dormitory attendance records, summary counts, and absence warnings.',
    isDefault: 1,
    isOptional: 0,
    sortOrder: 2,
  },
  {
    code: 'PERMISSION_SICK_REQUEST',
    name: 'Permission & Sick Request',
    description: 'Submit and track dormitory permission and sick leave requests.',
    isDefault: 1,
    isOptional: 0,
    sortOrder: 3,
  },
  {
    code: 'FACILITY_DAMAGE_REPORT',
    name: 'Facility / Damage Report',
    description: 'Submit and track maintenance and facility damage reports for your dormitory.',
    isDefault: 1,
    isOptional: 0,
    sortOrder: 4,
  },
  {
    code: 'CAMPUS_MAP_GPS',
    name: 'Campus Map & GPS View',
    description: 'View Samara University campus center and your assigned dormitory block location.',
    isDefault: 1,
    isOptional: 0,
    sortOrder: 5,
  },
];

function ensureSchemaV7(db: Database): void {
  const now = new Date().toISOString();

  // 1. Extend students table with program_id if missing
  const stuColsRes = db.exec(`PRAGMA table_info(students)`);
  const stuCols = new Set<string>(stuColsRes.length ? stuColsRes[0].values.map((r) => String(r[1])) : []);
  if (!stuCols.has('program_id')) db.run(`ALTER TABLE students ADD COLUMN program_id INTEGER`);

  // 2. Extend account_activation_requests with roster mismatch & override audit columns
  const arColsRes = db.exec(`PRAGMA table_info(account_activation_requests)`);
  const arCols = new Set<string>(arColsRes.length ? arColsRes[0].values.map((r) => String(r[1])) : []);
  if (!arCols.has('gender')) db.run(`ALTER TABLE account_activation_requests ADD COLUMN gender TEXT DEFAULT ''`);
  if (!arCols.has('admission_status')) db.run(`ALTER TABLE account_activation_requests ADD COLUMN admission_status TEXT DEFAULT ''`);
  if (!arCols.has('mismatch_detected')) db.run(`ALTER TABLE account_activation_requests ADD COLUMN mismatch_detected INTEGER NOT NULL DEFAULT 0`);
  if (!arCols.has('mismatched_fields')) db.run(`ALTER TABLE account_activation_requests ADD COLUMN mismatched_fields TEXT DEFAULT ''`);
  if (!arCols.has('submitted_snapshot_json')) db.run(`ALTER TABLE account_activation_requests ADD COLUMN submitted_snapshot_json TEXT DEFAULT ''`);
  if (!arCols.has('official_snapshot_json')) db.run(`ALTER TABLE account_activation_requests ADD COLUMN official_snapshot_json TEXT DEFAULT ''`);
  if (!arCols.has('override_used')) db.run(`ALTER TABLE account_activation_requests ADD COLUMN override_used INTEGER NOT NULL DEFAULT 0`);
  if (!arCols.has('override_reason')) db.run(`ALTER TABLE account_activation_requests ADD COLUMN override_reason TEXT DEFAULT ''`);
  if (!arCols.has('approved_snapshot_json')) db.run(`ALTER TABLE account_activation_requests ADD COLUMN approved_snapshot_json TEXT DEFAULT ''`);

  // 3. Extend facility_issues for student-submitted damage reports & optional image attachment
  const fiColsRes = db.exec(`PRAGMA table_info(facility_issues)`);
  const fiCols = new Set<string>(fiColsRes.length ? fiColsRes[0].values.map((r) => String(r[1])) : []);
  if (!fiCols.has('student_id')) db.run(`ALTER TABLE facility_issues ADD COLUMN student_id INTEGER`);
  if (!fiCols.has('workflow_status')) db.run(`ALTER TABLE facility_issues ADD COLUMN workflow_status TEXT NOT NULL DEFAULT 'Submitted'`);
  if (!fiCols.has('photo_data')) db.run(`ALTER TABLE facility_issues ADD COLUMN photo_data TEXT DEFAULT ''`);
  if (!fiCols.has('review_note')) db.run(`ALTER TABLE facility_issues ADD COLUMN review_note TEXT DEFAULT ''`);

  // 4. Seed ONLY the 5 canonical default service definitions (idempotent)
  const svcStmt = db.prepare(
    `INSERT OR IGNORE INTO service_definitions
       (service_code, service_name, description, is_default, is_optional, sort_order, is_active, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
  );
  try {
    for (const s of DEFAULT_SERVICES) {
      svcStmt.run([s.code, s.name, s.description, s.isDefault, s.isOptional, s.sortOrder, now]);
    }
  } finally {
    svcStmt.free();
  }

  // 5. Idempotently backfill student_registry for any existing students
  const existingStudents = queryAll<{
    id: number;
    student_id: string;
    normalized_student_id: string;
    entry_year: number;
    full_name: string;
    gender: string;
    college: string;
    department: string;
    program: string;
    admission_status: string;
    status: string;
    registered_by_admin_id: number | null;
    created_at: string;
  }>(
    `SELECT id, student_id, normalized_student_id, entry_year, full_name, gender, college, department, program, admission_status, status, registered_by_admin_id, created_at
     FROM students`
  );
  if (existingStudents.length > 0) {
    const regStmt = db.prepare(
      `INSERT OR IGNORE INTO student_registry
         (student_id, normalized_student_id, entry_year, full_name, gender, college, department, program, admission_status, source, created_by_admin_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'LEGACY_SYNC', ?, ?, ?)`
    );
    const serviceRows = queryAll<{ id: number; service_code: string }>(
      `SELECT id, service_code FROM service_definitions WHERE is_default = 1 AND is_active = 1 ORDER BY sort_order ASC`
    );
    const ssaStmt = db.prepare(
      `INSERT OR IGNORE INTO student_service_access
         (student_id, service_id, service_status, restriction_reason, manually_revoked, granted_by_admin_id, updated_by_admin_id, granted_at, updated_at)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`
    );
    try {
      for (const stu of existingStudents) {
        regStmt.run([
          stu.student_id,
          stu.normalized_student_id,
          stu.entry_year,
          stu.full_name,
          stu.gender,
          stu.college,
          stu.department,
          stu.program || 'BSc/BA Degree',
          stu.admission_status || 'Regular / Degree',
          stu.registered_by_admin_id,
          stu.created_at || now,
          now,
        ]);
        const eligible = stu.status === 'Active' && stu.entry_year >= 2014 && stu.entry_year <= 2019;
        const targetStatus = eligible ? 'ACTIVE' : 'RESTRICTED';
        const reason = eligible
          ? ''
          : stu.status !== 'Active'
            ? 'Student account is inactive.'
            : 'Student batch is outside active range (2014–2019 E.C.).';
        for (const svc of serviceRows) {
          ssaStmt.run([stu.id, svc.id, targetStatus, reason, stu.registered_by_admin_id, stu.registered_by_admin_id, now, now]);
        }
      }
    } finally {
      regStmt.free();
      ssaStmt.free();
    }
  }
}

function ensureSchemaV8(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS student_registration_requests (
      application_id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_ref TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      student_id INTEGER,
      student_code TEXT NOT NULL,
      display_student_id TEXT NOT NULL,
      entry_year_ec INTEGER NOT NULL CHECK (entry_year_ec BETWEEN 2014 AND 2019),
      full_name TEXT NOT NULL,
      gender TEXT NOT NULL CHECK (gender IN ('Female', 'Male')),
      college TEXT NOT NULL,
      college_id INTEGER,
      department TEXT NOT NULL,
      department_id INTEGER,
      program TEXT NOT NULL,
      program_id INTEGER,
      admission_status TEXT NOT NULL DEFAULT 'Regular / Degree',
      ad_status_id INTEGER,
      requested_block_id INTEGER,
      requested_floor_id INTEGER,
      requested_room_id INTEGER,
      requested_dorm_number TEXT DEFAULT '',
      requested_bed_id INTEGER,
      requested_bed_number INTEGER,
      registration_method TEXT NOT NULL DEFAULT 'MANUAL_FORM' CHECK (registration_method IN ('ID_SCAN', 'MANUAL_FORM')),
      application_status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (application_status IN ('PENDING_APPROVAL', 'CORRECTION_REQUESTED', 'APPROVED', 'REJECTED')),
      mismatch_detected INTEGER NOT NULL DEFAULT 0,
      mismatched_fields TEXT DEFAULT '',
      submitted_snapshot_json TEXT DEFAULT '',
      official_snapshot_json TEXT DEFAULT '',
      approved_snapshot_json TEXT DEFAULT '',
      rejection_reason TEXT DEFAULT '',
      admin_notes TEXT DEFAULT '',
      reviewed_by_admin_id INTEGER,
      submitted_at TEXT NOT NULL,
      reviewed_at TEXT,
      approved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE SET NULL,
      FOREIGN KEY (requested_block_id) REFERENCES blocks(id) ON DELETE SET NULL,
      FOREIGN KEY (requested_floor_id) REFERENCES floors(id) ON DELETE SET NULL,
      FOREIGN KEY (requested_room_id) REFERENCES rooms(id) ON DELETE SET NULL,
      FOREIGN KEY (requested_bed_id) REFERENCES beds(id) ON DELETE SET NULL,
      FOREIGN KEY (reviewed_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_srr_status ON student_registration_requests(application_status, submitted_at);
    CREATE INDEX IF NOT EXISTS idx_srr_student_code ON student_registration_requests(student_code);
    CREATE INDEX IF NOT EXISTS idx_srr_user_id ON student_registration_requests(user_id);

    CREATE TABLE IF NOT EXISTS student_registration_documents (
      document_id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      storage_file_name TEXT NOT NULL UNIQUE,
      original_file_name TEXT DEFAULT '',
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      uploaded_at TEXT NOT NULL,
      FOREIGN KEY (application_id) REFERENCES student_registration_requests(application_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_srd_app_id ON student_registration_documents(application_id);

    CREATE TABLE IF NOT EXISTS registration_review_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      previous_status TEXT,
      new_status TEXT NOT NULL,
      acted_by_user_id INTEGER,
      acted_role TEXT NOT NULL DEFAULT 'system',
      reason TEXT DEFAULT '',
      previous_values_json TEXT DEFAULT '',
      new_values_json TEXT DEFAULT '',
      acted_at TEXT NOT NULL,
      FOREIGN KEY (application_id) REFERENCES student_registration_requests(application_id) ON DELETE CASCADE,
      FOREIGN KEY (acted_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_rrh_app_id ON registration_review_history(application_id, acted_at);

    CREATE TABLE IF NOT EXISTS in_app_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      role_target TEXT NOT NULL DEFAULT 'user' CHECK (role_target IN ('user', 'admin')),
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      application_id INTEGER,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (application_id) REFERENCES student_registration_requests(application_id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notif_user ON in_app_notifications(user_id, is_read, created_at);
    CREATE INDEX IF NOT EXISTS idx_notif_role ON in_app_notifications(role_target, is_read, created_at);
  `);

  const stuColsRes = db.exec(`PRAGMA table_info(students)`);
  const stuCols = new Set<string>(stuColsRes.length ? stuColsRes[0].values.map((r) => String(r[1])) : []);
  if (!stuCols.has('reviewed_by_admin_id')) db.run(`ALTER TABLE students ADD COLUMN reviewed_by_admin_id INTEGER`);
  if (!stuCols.has('reviewed_at')) db.run(`ALTER TABLE students ADD COLUMN reviewed_at TEXT`);
  if (!stuCols.has('approved_at')) db.run(`ALTER TABLE students ADD COLUMN approved_at TEXT`);
  if (!stuCols.has('registration_source')) db.run(`ALTER TABLE students ADD COLUMN registration_source TEXT DEFAULT 'ADMIN_DIRECT'`);
}

/**
 * v9 Migration:
 *  - Centralized SU_DATA config table & idempotent seeding (7 colleges, 6 Engineering depts, 5 exact admission statuses)
 *  - Campus Police / Gate Verification role ('gate_staff')
 *  - Mandatory Property Clearance tables
 *  - Mawcha (Campus Gate Exit Pass) requests, passes, verification events & settings
 */
function ensureSchemaV9(db: Database): void {
  const now = new Date().toISOString();

  // 1. Ensure strictly 3 official roles exist (migration v10 removes any legacy gate_staff role)
  db.run(`INSERT OR IGNORE INTO roles (id, name, label) VALUES (1, 'admin', 'Administrator')`);
  db.run(`INSERT OR IGNORE INTO roles (id, name, label) VALUES (2, 'proctor', 'Proctor')`);
  db.run(`INSERT OR IGNORE INTO roles (id, name, label) VALUES (3, 'student', 'Student')`);

  // 2. Centralized SU_DATA config table + Mawcha & Property Clearance schema
  db.run(`
    CREATE TABLE IF NOT EXISTS su_data_config (
      config_key TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mawcha_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      default_validity_hours INTEGER NOT NULL DEFAULT 72,
      max_pass_days INTEGER NOT NULL DEFAULT 30,
      university_timezone TEXT NOT NULL DEFAULT 'Africa/Addis_Ababa',
      attendance_cutoff_hour INTEGER NOT NULL DEFAULT 21,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS property_clearance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id INTEGER NOT NULL,
      assignment_id INTEGER,
      block_id INTEGER NOT NULL,
      room_id INTEGER NOT NULL,
      bed_id INTEGER,
      proctor_id INTEGER,
      inspected_by_user_id INTEGER NOT NULL,
      overall_status TEXT NOT NULL CHECK (overall_status IN ('CLEARED', 'HOLD_DAMAGED', 'PENDING')),
      remarks TEXT DEFAULT '',
      override_used INTEGER NOT NULL DEFAULT 0,
      override_reason TEXT DEFAULT '',
      override_by_admin_id INTEGER,
      override_at TEXT,
      inspected_at TEXT NOT NULL,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (assignment_id) REFERENCES bed_assignments(assignment_id) ON DELETE SET NULL,
      FOREIGN KEY (block_id) REFERENCES blocks(id),
      FOREIGN KEY (room_id) REFERENCES rooms(id),
      FOREIGN KEY (bed_id) REFERENCES beds(id),
      FOREIGN KEY (proctor_id) REFERENCES proctors(id) ON DELETE SET NULL,
      FOREIGN KEY (inspected_by_user_id) REFERENCES users(id),
      FOREIGN KEY (override_by_admin_id) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pcr_student ON property_clearance_records(student_id, inspected_at);

    CREATE TABLE IF NOT EXISTS property_clearance_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      clearance_id INTEGER NOT NULL,
      item_name TEXT NOT NULL CHECK (item_name IN ('Bed', 'Locker', 'Key', 'Switch', 'Table')),
      item_status TEXT NOT NULL CHECK (item_status IN ('CLEARED', 'DAMAGED', 'MISSING', 'NOT_APPLICABLE')),
      remarks TEXT DEFAULT '',
      UNIQUE (clearance_id, item_name),
      FOREIGN KEY (clearance_id) REFERENCES property_clearance_records(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS mawcha_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_ref TEXT NOT NULL UNIQUE,
      student_id INTEGER NOT NULL,
      block_id INTEGER NOT NULL,
      room_id INTEGER NOT NULL,
      exit_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      explanation TEXT DEFAULT '',
      emergency_contact TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING_PROCTOR_APPROVAL'
        CHECK (status IN ('PENDING_PROCTOR_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED')),
      reviewed_by_user_id INTEGER,
      reviewed_at TEXT,
      rejection_reason TEXT DEFAULT '',
      submitted_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (block_id) REFERENCES blocks(id),
      FOREIGN KEY (room_id) REFERENCES rooms(id),
      FOREIGN KEY (reviewed_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mr_student ON mawcha_requests(student_id, submitted_at);
    CREATE INDEX IF NOT EXISTS idx_mr_block_status ON mawcha_requests(block_id, status);

    CREATE TABLE IF NOT EXISTS mawcha_passes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pass_code TEXT NOT NULL UNIQUE,
      verification_token_hash TEXT NOT NULL UNIQUE,
      token_nonce TEXT NOT NULL,
      student_id INTEGER NOT NULL,
      request_id INTEGER,
      clearance_id INTEGER NOT NULL,
      block_id INTEGER NOT NULL,
      room_id INTEGER NOT NULL,
      bed_id INTEGER,
      issued_by_proctor_id INTEGER,
      issued_by_user_id INTEGER NOT NULL,
      issued_at TEXT NOT NULL,
      exit_date TEXT NOT NULL,
      valid_from TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      reason TEXT NOT NULL,
      explanation TEXT DEFAULT '',
      emergency_contact TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ISSUED'
        CHECK (status IN ('ISSUED', 'EXITED', 'RETURNED', 'CANCELLED', 'EXPIRED')),
      gate_exited_at TEXT,
      gate_verified_by_user_id INTEGER,
      gate_verified_by_label TEXT DEFAULT '',
      returned_at TEXT,
      returned_by_user_id INTEGER,
      return_remarks TEXT DEFAULT '',
      cancellation_reason TEXT DEFAULT '',
      cancelled_by_user_id INTEGER,
      cancelled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (request_id) REFERENCES mawcha_requests(id) ON DELETE SET NULL,
      FOREIGN KEY (clearance_id) REFERENCES property_clearance_records(id),
      FOREIGN KEY (block_id) REFERENCES blocks(id),
      FOREIGN KEY (room_id) REFERENCES rooms(id),
      FOREIGN KEY (bed_id) REFERENCES beds(id),
      FOREIGN KEY (issued_by_proctor_id) REFERENCES proctors(id) ON DELETE SET NULL,
      FOREIGN KEY (issued_by_user_id) REFERENCES users(id),
      FOREIGN KEY (gate_verified_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (returned_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (cancelled_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mp_student_status ON mawcha_passes(student_id, status);
    CREATE INDEX IF NOT EXISTS idx_mp_block_status ON mawcha_passes(block_id, status);
    CREATE INDEX IF NOT EXISTS idx_mp_exit_date ON mawcha_passes(exit_date);

    CREATE TABLE IF NOT EXISTS mawcha_verification_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pass_id INTEGER,
      pass_code_attempted TEXT NOT NULL,
      result TEXT NOT NULL,
      gate_user_id INTEGER,
      gate_label TEXT DEFAULT '',
      ip_address TEXT DEFAULT 'local',
      note TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (pass_id) REFERENCES mawcha_passes(id) ON DELETE SET NULL,
      FOREIGN KEY (gate_user_id) REFERENCES users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mve_pass ON mawcha_verification_events(pass_id, created_at);
  `);

  // 3. Seed SU_DATA config snapshot & Mawcha settings idempotently
  db.run(
    `INSERT OR IGNORE INTO su_data_config (config_key, config_json, updated_at) VALUES ('SU_DATA', ?, ?)`,
    [JSON.stringify(SU_DATA), now]
  );
  db.run(
    `INSERT OR IGNORE INTO mawcha_settings (id, default_validity_hours, max_pass_days, university_timezone, attendance_cutoff_hour, updated_at)
     VALUES (1, 72, 30, ?, 21, ?)`,
    [SU_DATA.universityTimezone, now]
  );

  // 4. Idempotently seed the EXACT 7 SU_DATA colleges & 6 Engineering & Technology departments
  for (const col of SU_DATA.colleges) {
    db.run(
      `INSERT OR IGNORE INTO colleges (code, name, is_active, created_at) VALUES (?, ?, 1, ?)`,
      [col.code, col.name, now]
    );
    // Ensure code/name match active flag
    const colRow = queryOne<{ id: number }>(`SELECT id FROM colleges WHERE UPPER(code) = ? OR LOWER(name) = LOWER(?)`, [
      col.code.toUpperCase(),
      col.name,
    ]);
    if (colRow && col.departments.length > 0) {
      for (let i = 0; i < col.departments.length; i++) {
        const deptName = col.departments[i];
        const deptCode = `${col.code}-${deptName
          .replace(/[^A-Za-z0-9]+/g, '_')
          .replace(/^_|_$/g, '')
          .slice(0, 12)
          .toUpperCase()}`;
        const exists = queryOne<{ id: number }>(
          `SELECT id FROM departments WHERE college_id = ? AND LOWER(name) = LOWER(?)`,
          [colRow.id, deptName]
        );
        if (!exists) {
          db.run(
            `INSERT INTO departments (college_id, code, name, is_active, created_at) VALUES (?, ?, ?, 1, ?)`,
            [colRow.id, deptCode, deptName, now]
          );
        }
      }
    }
  }

  // 5. Idempotently align admission_statuses with exact 5 SU_DATA options
  db.run(`UPDATE admission_statuses SET name = 'Regular' WHERE code = 'REG' AND name = 'Regular / Degree'`);
  db.run(`UPDATE admission_statuses SET is_active = 0 WHERE code = 'OTH'`);
  for (let idx = 0; idx < SU_DATA.admissionStatuses.length; idx++) {
    const st = SU_DATA.admissionStatuses[idx];
    const existing = queryOne<{ id: number }>(`SELECT id FROM admission_statuses WHERE code = ?`, [st.code]);
    if (existing) {
      db.run(
        `UPDATE admission_statuses SET name = ?, description = ?, is_active = 1, sort_order = ? WHERE id = ?`,
        [st.name, st.description, idx + 1, existing.id]
      );
    } else {
      db.run(
        `INSERT INTO admission_statuses (code, name, description, is_active, sort_order, created_at) VALUES (?, ?, ?, 1, ?, ?)`,
        [st.code, st.name, st.description, idx + 1, now]
      );
    }
  }
}

const TYPE_A_BLOCKS = new Set([1, 2, 3, 4, 9, 10, 11, 12, 13, 14]);

/**
 * Seeds ONLY structural university data and the single Admin account (ADM-001).
 * No demonstration students, proctors, attendance, warnings, or facility issues are created.
 */
function seedStructuralDatabase(db: Database): void {
  const blockCount = queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM blocks`)?.cnt || 0;
  if (blockCount >= 25) return;

  const now = new Date().toISOString();
  const defaultPassword = process.env.DAPMS_DEFAULT_PASSWORD || 'Samara@2026';
  const adminHash = hashSeedPassword(defaultPassword);

  withTransaction(() => {
    // 1. Exactly three roles
    db.run(`INSERT OR IGNORE INTO roles (id, name, label) VALUES (1, 'admin', 'Administrator')`);
    db.run(`INSERT OR IGNORE INTO roles (id, name, label) VALUES (2, 'proctor', 'Proctor')`);
    db.run(`INSERT OR IGNORE INTO roles (id, name, label) VALUES (3, 'student', 'Student')`);

    // 2. Warning settings
    db.run(
      `INSERT OR IGNORE INTO warning_settings (id, mode, threshold, academic_year, semester, university_name, office_name, updated_at)
       VALUES (1, 'total', 3, '2025/2026', 'Semester II', 'Samara University', 'Office of Student Dormitory & Residence Affairs', ?)`,
      [now]
    );

    // 3. Block templates (per-floor counts vary by floor; see floors table for authoritative ranges)
    db.run(
      `INSERT OR IGNORE INTO block_templates
        (id, template_code, name, floors_count, dorms_per_floor, toilets_per_floor, fridges_per_floor, showers_per_floor, store_rooms, proctor_offices, beds_per_dorm, lockers_per_dorm, sockets_per_dorm, tables_per_dorm)
       VALUES
        (1, 'A', 'Block Type A (51 Dorms: G 1–15, F2 16–33, F3 34–51)', 3, 18, 5, 1, 3, 1, 1, 6, 4, 2, 1),
        (2, 'B', 'Block Type B (69 Dorms: G 1–21, F2 22–45, F3 46–69)', 3, 24, 6, 1, 6, 1, 1, 6, 4, 2, 2)`
    );

    // 4. Inventory items
    db.run(
      `INSERT OR IGNORE INTO inventory_items (id, code, name, unit) VALUES
        (1, 'BED', 'Student Bed', 'pcs'),
        (2, 'LOCKER', 'Metal Locker', 'pcs'),
        (3, 'SOCKET', 'Charging Socket/Switch', 'pcs'),
        (4, 'TABLE', 'Study Table', 'pcs')`
    );

    // 5. Single authorized Admin user: ADM-001 (NO demo proctors or students seeded)
    db.run(
      `INSERT OR IGNORE INTO users
        (login_id, password_hash, role_id, full_name, email, phone, status, is_registered, is_active, is_activated, approval_status, approved_at, activated_at, must_change_password, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?, 'Active', 1, 1, 1, 'APPROVED', ?, ?, 0, ?, ?)`,
      ['ADM-001', adminHash, 'Administrator', 'admin@su.edu.et', '+251-33-666-0101', now, now, now, now]
    );
    const adminUser = queryOne<{ id: number }>(`SELECT id FROM users WHERE login_id = 'ADM-001'`)!;
    db.run(
      `INSERT OR IGNORE INTO admin_profiles (user_id, title, office_location) VALUES (?, 'Administrator', 'Central Residence Directorate')`,
      [adminUser.id]
    );

    // 6. Generate all 25 structural blocks (B1-B10 Female, B11-B25 Male) using authoritative SU_DATA floor ranges
    const stmtFloor = db.prepare(
      `INSERT INTO floors (block_id, floor_number, floor_name, start_dorm_number, end_dorm_number, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const stmtRoom = db.prepare(`INSERT INTO rooms (block_id, floor_id, room_number, room_type, capacity) VALUES (?, ?, ?, ?, ?)`);
    const stmtBed = db.prepare(`INSERT INTO beds (room_id, bed_number, status) VALUES (?, ?, 'available')`);
    const stmtFacility = db.prepare(
      `INSERT INTO facilities (block_id, floor_id, facility_type, total_count, working_count, damaged_count, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, '', ?)`
    );
    const stmtInv = db.prepare(
      `INSERT INTO room_inventory (room_id, item_id, total_quantity, good_quantity, damaged_quantity, missing_quantity, last_inspected_at, recorded_by, remarks)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?, '')`
    );

    try {
      for (let bNum = 1; bNum <= 25; bNum++) {
        const isTypeA = TYPE_A_BLOCKS.has(bNum);
        const typeKey = isTypeA ? 'A' : 'B';
        const typeSpec = SU_DATA.blockTypes[typeKey];
        const templateId = isTypeA ? 1 : 2;
        const gender = bNum <= 10 ? 'Female' : 'Male';
        const blockCode = `B${bNum}`;
        const toiletsPerFloor = isTypeA ? 5 : 6;
        const showersPerFloor = isTypeA ? 3 : 6;
        const tablesPerDorm = isTypeA ? 1 : 2;
        const totalDorms = typeSpec.totalDorms;
        const totalBeds = totalDorms * 6;

        db.run(
          `INSERT INTO blocks (block_code, block_number, name, gender, template_id, floors_count, total_dorms, total_beds)
           VALUES (?, ?, ?, ?, ?, 3, ?, ?)`,
          [blockCode, bNum, `Block ${bNum} (${gender} · Type ${typeKey})`, gender, templateId, totalDorms, totalBeds]
        );
        const blockRow = queryOne<{ id: number }>(`SELECT id FROM blocks WHERE block_code = ?`, [blockCode])!;

        // Special rooms excluded from dormitory & occupancy counts
        stmtRoom.run([blockRow.id, null, `${blockCode}-STORE`, 'store', 0]);
        stmtRoom.run([blockRow.id, null, `${blockCode}-TERI`, 'proctor_office', 0]);
        stmtFacility.run([blockRow.id, null, 'store_room', 1, 1, now]);
        stmtFacility.run([blockRow.id, null, 'proctor_office', 1, 1, now]);

        for (const floorSpec of typeSpec.floors) {
          stmtFloor.run([blockRow.id, floorSpec.floor, floorSpec.name, floorSpec.start, floorSpec.end, now, now]);
          const floorRow = queryOne<{ id: number }>(
            `SELECT id FROM floors WHERE block_id = ? AND floor_number = ?`,
            [blockRow.id, floorSpec.floor]
          )!;

          stmtFacility.run([blockRow.id, floorRow.id, 'toilet', toiletsPerFloor, toiletsPerFloor, now]);
          stmtFacility.run([blockRow.id, floorRow.id, 'fridge', 1, 1, now]);
          stmtFacility.run([blockRow.id, floorRow.id, 'shower', showersPerFloor, showersPerFloor, now]);

          for (let dormNum = floorSpec.start; dormNum <= floorSpec.end; dormNum++) {
            const roomNumber = `Dorm ${dormNum}`;
            stmtRoom.run([blockRow.id, floorRow.id, roomNumber, 'dorm', 6]);
            const roomRow = queryOne<{ id: number }>(
              `SELECT id FROM rooms WHERE block_id = ? AND room_number = ?`,
              [blockRow.id, roomNumber]
            )!;

            for (let bed = 1; bed <= 6; bed++) {
              stmtBed.run([roomRow.id, bed]);
            }

            stmtInv.run([roomRow.id, 1, 6, 6, null, adminUser.id]);
            stmtInv.run([roomRow.id, 2, 4, 4, null, adminUser.id]);
            stmtInv.run([roomRow.id, 3, 2, 2, null, adminUser.id]);
            stmtInv.run([roomRow.id, 4, tablesPerDorm, tablesPerDorm, null, adminUser.id]);
          }
        }
      }
    } finally {
      stmtFloor.free();
      stmtRoom.free();
      stmtBed.free();
      stmtFacility.free();
      stmtInv.free();
    }

    db.run(
      `INSERT INTO audit_logs (user_id, login_id, action, entity_type, entity_id, ip_address, description, created_at)
       VALUES (?, 'ADM-001', 'SYSTEM_INIT', 'database', '25-blocks', '127.0.0.1', ?, ?)`,
      [adminUser.id, 'Initialized clean production-ready database: 25 blocks, 75 floors, 1,545 dorms, 9,270 beds, 1 Admin account (ADM-001), 0 demo students, 0 demo proctors.', now]
    );
  });
}

export async function initDatabase(): Promise<void> {
  if (dbInstance) return;

  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true });
  }

  const SQL = await initSqlJs();
  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    dbInstance = new SQL.Database(buffer);
  } else {
    dbInstance = new SQL.Database();
  }
  // Safe sql.js PRAGMAs (note: sql.js runs in-memory and exports snapshots; WAL does not provide concurrent file-backed writes here)
  dbInstance.run('PRAGMA foreign_keys = ON;');
  dbInstance.run('PRAGMA cache_size = -8192;');
  dbInstance.run('PRAGMA temp_store = MEMORY;');

  createSchema(dbInstance);
  ensureSchemaV4Columns(dbInstance);
  seedStructuralDatabase(dbInstance);
  ensureSchemaV5(dbInstance);
  ensureSchemaV6(dbInstance);
  ensureSchemaV7(dbInstance);
  ensureSchemaV8(dbInstance);
  ensureSchemaV9(dbInstance);
  ensureSchemaV10(dbInstance);
  ensureSchemaV11FloorRangesAndIndexes(dbInstance);
  persistNow();
  registerShutdownFlush();
}

/**
 * v10 Migration — Strict 3-Role Enforcement & Mawcha Enhancements:
 *  - Safely deactivates & archives any historical gate_staff accounts (never converts roles or deletes audit/Mawcha history)
 *  - Removes the fourth role ('gate_staff') and constrains roles strictly to ('admin', 'proctor', 'student')
 *  - Adds expected_return_date to mawcha_requests and mawcha_passes
 *  - Adds exit_recorded_by_role, return_confirmed_by_role, cancelled_by_role to mawcha_passes
 */
function ensureSchemaV10(db: Database): void {
  const now = new Date().toISOString();

  // Check for legacy gate_staff users (role name = 'gate_staff' or role_id = 4)
  const legacyRoleRes = db.exec(`SELECT id FROM roles WHERE name = 'gate_staff' OR id NOT IN (1, 2, 3)`);
  const legacyRoleIds: number[] = [];
  if (legacyRoleRes.length > 0 && legacyRoleRes[0].values) {
    for (const v of legacyRoleRes[0].values) {
      if (v[0] !== null && v[0] !== undefined) legacyRoleIds.push(Number(v[0]));
    }
  }

  if (legacyRoleIds.length > 0) {
    // Archive any historical fourth-role accounts safely without converting them or breaking foreign keys
    db.run(`
      CREATE TABLE IF NOT EXISTS archived_legacy_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        original_user_id INTEGER,
        login_id TEXT NOT NULL,
        full_name TEXT NOT NULL,
        email TEXT DEFAULT '',
        phone TEXT DEFAULT '',
        previous_role TEXT NOT NULL,
        archived_reason TEXT NOT NULL,
        archived_at TEXT NOT NULL
      );
    `);

    for (const rid of legacyRoleIds) {
      const legacyUsers = db.exec(
        `SELECT u.id, u.login_id, u.full_name, u.email, u.phone, r.name
         FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.role_id = ${Number(rid)}`
      );
      if (legacyUsers.length > 0 && legacyUsers[0].values) {
        for (const row of legacyUsers[0].values) {
          const origId = Number(row[0]);
          const loginId = String(row[1] || '');
          const fullName = String(row[2] || '');
          const email = String(row[3] || '');
          const phone = String(row[4] || '');
          const prevRole = String(row[5] || 'gate_staff');
          // Deactivate and revoke all sessions first
          db.run(`DELETE FROM user_sessions WHERE user_id = ?`, [origId]);
          db.run(
            `UPDATE users SET status = 'Inactive', is_active = 0, is_activated = 0, updated_at = ? WHERE id = ?`,
            [now, origId]
          );
          db.run(
            `INSERT INTO archived_legacy_users (original_user_id, login_id, full_name, email, phone, previous_role, archived_reason, archived_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [origId, loginId, fullName, email, phone, prevRole, 'Removed fourth role (v10 strict 3-role enforcement)', now]
          );
          db.run(
            `INSERT INTO audit_logs (user_id, login_id, action, entity_type, entity_id, ip_address, description, created_at)
             VALUES (NULL, 'SYSTEM', 'LEGACY_ROLE_ARCHIVED', 'user', ?, '127.0.0.1', ?, ?)`,
            [loginId, `Archived and deactivated legacy ${prevRole} account ${loginId} prior to removing the fourth role.`, now]
          );
        }
      }
    }

    // Only delete legacy role rows if no active users still hold a FK reference; if historical archived rows still point to users.role_id,
    // allow safe detachment by keeping FK integrity intact via nullable/archived check or deleting only when unreferenced.
    const refCountRes = db.exec(
      `SELECT COUNT(*) FROM users WHERE role_id IN (${legacyRoleIds.map((id) => Number(id)).join(',')})`
    );
    const refCount = refCountRes.length && refCountRes[0].values[0] ? Number(refCountRes[0].values[0][0]) : 0;

    if (refCount === 0) {
      db.run(`PRAGMA foreign_keys = OFF;`);
      db.run(`
        CREATE TABLE roles_v10 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE CHECK (name IN ('admin', 'proctor', 'student')),
          label TEXT NOT NULL
        );
        INSERT INTO roles_v10 (id, name, label)
          SELECT id, name, label FROM roles WHERE name IN ('admin', 'proctor', 'student');
        DROP TABLE roles;
        ALTER TABLE roles_v10 RENAME TO roles;
      `);
      db.run(`PRAGMA foreign_keys = ON;`);
    }
  } else {
    // No legacy role rows — tighten CHECK constraint if it still mentions gate_staff
    const rolesMeta = db.exec(`SELECT sql FROM sqlite_master WHERE type='table' AND name='roles'`);
    const rolesSql = rolesMeta.length && rolesMeta[0].values[0] ? String(rolesMeta[0].values[0][0]) : '';
    if (rolesSql.includes('gate_staff')) {
      db.run(`PRAGMA foreign_keys = OFF;`);
      db.run(`
        CREATE TABLE roles_v10 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL UNIQUE CHECK (name IN ('admin', 'proctor', 'student')),
          label TEXT NOT NULL
        );
        INSERT INTO roles_v10 (id, name, label)
          SELECT id, name, label FROM roles WHERE name IN ('admin', 'proctor', 'student');
        DROP TABLE roles;
        ALTER TABLE roles_v10 RENAME TO roles;
      `);
      db.run(`PRAGMA foreign_keys = ON;`);
    }
  }

  // Ensure strictly 3 official roles exist
  db.run(`INSERT OR IGNORE INTO roles (id, name, label) VALUES (1, 'admin', 'Administrator')`);
  db.run(`INSERT OR IGNORE INTO roles (id, name, label) VALUES (2, 'proctor', 'Proctor')`);
  db.run(`INSERT OR IGNORE INTO roles (id, name, label) VALUES (3, 'student', 'Student')`);

  // Add Mawcha expected_return_date & role audit columns idempotently
  const getCols = (table: string): Set<string> => {
    const res = db.exec(`PRAGMA table_info(${table})`);
    const cols = new Set<string>();
    if (res.length && res[0].values) {
      for (const r of res[0].values) cols.add(String(r[1]));
    }
    return cols;
  };

  const mrCols = getCols('mawcha_requests');
  if (!mrCols.has('expected_return_date')) {
    db.run(`ALTER TABLE mawcha_requests ADD COLUMN expected_return_date TEXT`);
  }

  const mpCols = getCols('mawcha_passes');
  if (!mpCols.has('expected_return_date')) {
    db.run(`ALTER TABLE mawcha_passes ADD COLUMN expected_return_date TEXT`);
  }
  if (!mpCols.has('exit_recorded_by_role')) {
    db.run(`ALTER TABLE mawcha_passes ADD COLUMN exit_recorded_by_role TEXT DEFAULT ''`);
  }
  if (!mpCols.has('return_confirmed_by_role')) {
    db.run(`ALTER TABLE mawcha_passes ADD COLUMN return_confirmed_by_role TEXT DEFAULT ''`);
  }
  if (!mpCols.has('cancelled_by_role')) {
    db.run(`ALTER TABLE mawcha_passes ADD COLUMN cancelled_by_role TEXT DEFAULT ''`);
  }
}

export interface FloorRangeMigrationReport {
  floorsUpdated: number;
  roomsReassigned: number;
  studentsFloorSynced: number;
  assignmentsFloorSynced: number;
  anomalousRooms: Array<{ blockCode: string; roomId: number; roomNumber: string }>;
}

/**
 * v11 Migration — Authoritative Floor Dorm Ranges & Lookup Indexes:
 *  - Type A (B1, B2, B3, B4, B9, B10, B11, B12, B13, B14): G 1-15, F2 16-33, F3 34-51 (51 dorms)
 *  - Type B (B5, B6, B7, B8, B15-B25): G 1-21, F2 22-45, F3 46-69 (69 dorms)
 *  - Allocation-preserving: ONLY updates floor_id references for existing rooms/students/assignments;
 *    never deletes rooms, never changes room_id or bed_id, never silently moves students.
 */
export function ensureSchemaV11FloorRangesAndIndexes(db: Database): FloorRangeMigrationReport {
  const now = new Date().toISOString();
  const report: FloorRangeMigrationReport = {
    floorsUpdated: 0,
    roomsReassigned: 0,
    studentsFloorSynced: 0,
    assignmentsFloorSynced: 0,
    anomalousRooms: [],
  };

  // Ensure floors metadata columns exist
  const fColsRes = db.exec(`PRAGMA table_info(floors)`);
  const fCols = new Set<string>(fColsRes.length && fColsRes[0].values ? fColsRes[0].values.map((r) => String(r[1])) : []);
  if (!fCols.has('floor_name')) db.run(`ALTER TABLE floors ADD COLUMN floor_name TEXT DEFAULT ''`);
  if (!fCols.has('start_dorm_number')) db.run(`ALTER TABLE floors ADD COLUMN start_dorm_number INTEGER`);
  if (!fCols.has('end_dorm_number')) db.run(`ALTER TABLE floors ADD COLUMN end_dorm_number INTEGER`);
  if (!fCols.has('created_at')) db.run(`ALTER TABLE floors ADD COLUMN created_at TEXT`);
  if (!fCols.has('updated_at')) db.run(`ALTER TABLE floors ADD COLUMN updated_at TEXT`);

  // Check if any floor ranges or room mappings need updating
  const blocks = queryAll<{ id: number; block_code: string; block_number: number }>(
    `SELECT id, block_code, block_number FROM blocks ORDER BY block_number ASC`
  );

  withTransaction(() => {
    // Update block_templates descriptions (neutralize stale uniform per-floor labels)
    db.run(
      `UPDATE block_templates
       SET name = 'Block Type A (51 Dorms: G 1–15, F2 16–33, F3 34–51)', dorms_per_floor = 18
       WHERE template_code = 'A' AND (name NOT LIKE '%1–15%' OR dorms_per_floor != 18)`
    );
    db.run(
      `UPDATE block_templates
       SET name = 'Block Type B (69 Dorms: G 1–21, F2 22–45, F3 46–69)', dorms_per_floor = 24
       WHERE template_code = 'B' AND (name NOT LIKE '%1–21%' OR dorms_per_floor != 24)`
    );

    // Sync SU_DATA config snapshot
    db.run(
      `INSERT INTO su_data_config (config_key, config_json, updated_at) VALUES ('SU_DATA', ?, ?)
       ON CONFLICT(config_key) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`,
      [JSON.stringify(SU_DATA), now]
    );

    for (const blk of blocks) {
      const isTypeA = TYPE_A_BLOCKS.has(Number(blk.block_number));
      const specs = SU_DATA.blockTypes[isTypeA ? 'A' : 'B'].floors;
      const floorIdByNumber = new Map<number, number>();

      for (const spec of specs) {
        const existingFloor = queryOne<{
          id: number;
          floor_name: string | null;
          start_dorm_number: number | null;
          end_dorm_number: number | null;
          created_at: string | null;
        }>(
          `SELECT id, floor_name, start_dorm_number, end_dorm_number, created_at
           FROM floors WHERE block_id = ? AND floor_number = ?`,
          [blk.id, spec.floor]
        );
        if (!existingFloor) continue;
        floorIdByNumber.set(spec.floor, existingFloor.id);

        if (
          existingFloor.floor_name !== spec.name ||
          Number(existingFloor.start_dorm_number) !== spec.start ||
          Number(existingFloor.end_dorm_number) !== spec.end ||
          !existingFloor.created_at
        ) {
          db.run(
            `UPDATE floors
             SET floor_name = ?, start_dorm_number = ?, end_dorm_number = ?,
                 created_at = COALESCE(created_at, ?), updated_at = ?
             WHERE id = ?`,
            [spec.name, spec.start, spec.end, now, now, existingFloor.id]
          );
          report.floorsUpdated++;
        }
      }

      // Safely re-associate existing dorm rooms to their authoritative floor_id without touching room_id or bed_id
      const rooms = queryAll<{ id: number; room_number: string; floor_id: number | null }>(
        `SELECT id, room_number, floor_id FROM rooms WHERE block_id = ? AND room_type = 'dorm'`,
        [blk.id]
      );

      for (const rm of rooms) {
        const match = String(rm.room_number).trim().match(/^Dorm\s+(\d+)$/i);
        if (!match) {
          report.anomalousRooms.push({ blockCode: blk.block_code, roomId: rm.id, roomNumber: rm.room_number });
          continue;
        }
        const dormNum = Number(match[1]);
        const targetSpec = specs.find((s) => dormNum >= s.start && dormNum <= s.end);
        if (!targetSpec) {
          report.anomalousRooms.push({ blockCode: blk.block_code, roomId: rm.id, roomNumber: rm.room_number });
          continue;
        }
        const targetFloorId = floorIdByNumber.get(targetSpec.floor);
        if (!targetFloorId) continue;

        if (Number(rm.floor_id) !== targetFloorId) {
          db.run(`UPDATE rooms SET floor_id = ? WHERE id = ?`, [targetFloorId, rm.id]);
          report.roomsReassigned++;
        }

        // Keep students.floor_id and active bed_assignments.floor_id synchronized with the room's floor_id
        db.run(`UPDATE students SET floor_id = ? WHERE room_id = ? AND (floor_id IS NULL OR floor_id != ?)`, [
          targetFloorId,
          rm.id,
          targetFloorId,
        ]);
        report.studentsFloorSynced += db.getRowsModified();

        db.run(
          `UPDATE bed_assignments SET floor_id = ? WHERE room_id = ? AND (floor_id IS NULL OR floor_id != ?)`,
          [targetFloorId, rm.id, targetFloorId]
        );
        report.assignmentsFloorSynced += db.getRowsModified();
      }
    }

    // Add missing lookup indexes for low-memory, fast queries (idempotent)
    db.run(`
      CREATE INDEX IF NOT EXISTS idx_floors_block_num ON floors(block_id, floor_number);
      CREATE INDEX IF NOT EXISTS idx_rooms_block_type_floor ON rooms(block_id, room_type, floor_id);
      CREATE INDEX IF NOT EXISTS idx_beds_room_status ON beds(room_id, status);
      CREATE INDEX IF NOT EXISTS idx_students_norm_id ON students(normalized_student_id);
      CREATE INDEX IF NOT EXISTS idx_students_room_status ON students(room_id, status);
      CREATE INDEX IF NOT EXISTS idx_attendance_block_date ON attendance_records(block_id, attendance_date);
      CREATE INDEX IF NOT EXISTS idx_users_login_id ON users(login_id);
      CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
    `);

    if (report.roomsReassigned > 0 || report.floorsUpdated > 0) {
      db.run(
        `INSERT INTO audit_logs (user_id, login_id, action, entity_type, entity_id, ip_address, description, created_at)
         VALUES (NULL, 'SYSTEM', 'FLOOR_RANGES_MIGRATED', 'floors', '25-blocks', '127.0.0.1', ?, ?)`,
        [
          `Applied authoritative Type A/B floor dorm ranges: ${report.floorsUpdated} floor record(s) updated, ${report.roomsReassigned} dorm room(s) re-mapped to correct floor_id, ${report.studentsFloorSynced} student floor reference(s) synced, ${report.assignmentsFloorSynced} bed assignment floor reference(s) synced, ${report.anomalousRooms.length} anomalous room(s) skipped.`,
          now,
        ]
      );
      console.log('[DAPMS Migration v11]', JSON.stringify(report));
    }
  });

  return report;
}

export interface BlockFloorRange {
  id: number;
  floor_number: number;
  floor_name: string;
  start_dorm_number: number;
  end_dorm_number: number;
}

/** Reads authoritative floor ranges directly from the database `floors` table. */
export function getFloorRangesForBlock(blockId: number): BlockFloorRange[] {
  return queryAll<BlockFloorRange>(
    `SELECT id, floor_number, COALESCE(floor_name, 'Floor ' || floor_number) AS floor_name,
            start_dorm_number, end_dorm_number
     FROM floors
     WHERE block_id = ?
     ORDER BY floor_number ASC`,
    [blockId]
  );
}

/** Validates that a dorm room number lies within its assigned DB floor's [start_dorm_number, end_dorm_number] range. */
export function validateRoomFloorConsistency(roomId: number): { ok: boolean; error?: string } {
  const row = queryOne<{
    room_number: string;
    floor_number: number;
    floor_name: string | null;
    start_dorm_number: number | null;
    end_dorm_number: number | null;
  }>(
    `SELECT r.room_number, f.floor_number, f.floor_name, f.start_dorm_number, f.end_dorm_number
     FROM rooms r
     JOIN floors f ON f.id = r.floor_id
     WHERE r.id = ? AND r.room_type = 'dorm'`,
    [roomId]
  );
  if (!row) return { ok: false, error: 'Dormitory room not found.' };
  const match = String(row.room_number).trim().match(/^Dorm\s+(\d+)$/i);
  if (!match) return { ok: false, error: `Invalid dorm room numbering format: ${row.room_number}.` };
  const dormNum = Number(match[1]);
  if (row.start_dorm_number !== null && row.end_dorm_number !== null) {
    if (dormNum < Number(row.start_dorm_number) || dormNum > Number(row.end_dorm_number)) {
      return {
        ok: false,
        error: `${row.room_number} is outside ${row.floor_name || `Floor ${row.floor_number}`} range (${row.start_dorm_number}–${row.end_dorm_number}).`,
      };
    }
  }
  return { ok: true };
}

export function getTodayDate(): string {
  return new Date().toISOString().slice(0, 10);
}
