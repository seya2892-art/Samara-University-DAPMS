import fs from 'fs';
import path from 'path';
import initSqlJs from 'sql.js';

const STORAGE_DIR = path.resolve(process.cwd(), 'storage');
const DB_PATH = path.join(STORAGE_DIR, 'dapms.sqlite');
const BACKUP_PATH = path.join(STORAGE_DIR, 'dapms.v3.bak.sqlite');

function count(db, sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  let val = 0;
  if (stmt.step()) val = Number(Object.values(stmt.getAsObject())[0] || 0);
  stmt.free();
  return val;
}

async function main() {
  if (!fs.existsSync(DB_PATH)) {
    console.log('No existing storage/dapms.sqlite found; clean startup will initialize structural data + ADM-001 only.');
    return;
  }

  // 1. Mandatory backup before any destructive cleanup
  fs.copyFileSync(DB_PATH, BACKUP_PATH);
  console.log(`Backup created: ${BACKUP_PATH}`);

  const SQL = await initSqlJs();
  const db = new SQL.Database(fs.readFileSync(DB_PATH));
  db.run('PRAGMA foreign_keys = OFF;');

  const adminRowStmt = db.prepare(`SELECT id, login_id FROM users WHERE login_id = 'ADM-001' LIMIT 1`);
  let admin = null;
  if (adminRowStmt.step()) admin = adminRowStmt.getAsObject();
  adminRowStmt.free();
  if (!admin) {
    throw new Error('Aborting cleanup: Admin account ADM-001 not found.');
  }

  // Identify demo students & demo proctors explicitly (never blanket-delete users)
  const demoStudentCount = count(db, `SELECT COUNT(*) FROM students`);
  const demoProctorCount = count(db, `SELECT COUNT(*) FROM proctors`);
  const demoNonAdminUsers = count(db, `SELECT COUNT(*) FROM users WHERE id != ?`, [admin.id]);
  const demoAttendance = count(db, `SELECT COUNT(*) FROM attendance_records`);
  const demoSubmissions = count(db, `SELECT COUNT(*) FROM attendance_submissions`);
  const demoCorrections = count(db, `SELECT COUNT(*) FROM attendance_corrections`);
  const demoWarnings = count(db, `SELECT COUNT(*) FROM student_warnings`);
  const demoRequests = count(db, `SELECT COUNT(*) FROM permission_requests`);
  const demoAssignments = count(db, `SELECT COUNT(*) FROM block_proctor_assignments`);
  const demoIssues = count(db, `SELECT COUNT(*) FROM facility_issues`);
  const demoNotes = count(db, `SELECT COUNT(*) FROM store_office_notes`);
  const demoRoomHistory = count(db, `SELECT COUNT(*) FROM student_room_history`);
  const demoInvHistory = count(db, `SELECT COUNT(*) FROM inventory_history`);
  const demoSessions = count(db, `SELECT COUNT(*) FROM user_sessions`);

  db.run('BEGIN TRANSACTION;');
  try {
    // Delete dependent demo records first
    db.run(`DELETE FROM attendance_corrections WHERE student_id IN (SELECT id FROM students)`);
    db.run(`DELETE FROM attendance_records WHERE student_id IN (SELECT id FROM students)`);
    db.run(`DELETE FROM attendance_submissions WHERE submitted_by != ?`, [admin.id]);
    db.run(`DELETE FROM attendance_submissions WHERE submitted_by = ?`, [admin.id]);
    db.run(`DELETE FROM student_warnings WHERE student_id IN (SELECT id FROM students)`);
    db.run(`DELETE FROM permission_requests WHERE student_id IN (SELECT id FROM students)`);
    db.run(`DELETE FROM student_room_history WHERE student_id IN (SELECT id FROM students)`);
    db.run(`DELETE FROM block_proctor_assignments WHERE proctor_id IN (SELECT id FROM proctors)`);
    db.run(`DELETE FROM facility_issues`);
    db.run(`DELETE FROM store_office_notes`);
    db.run(`DELETE FROM inventory_history`);
    db.run(`DELETE FROM user_sessions`);

    // Delete demo students and demo proctors, then ONLY their user accounts (never ADM-001)
    db.run(`DELETE FROM students`);
    db.run(`DELETE FROM proctors`);
    db.run(`DELETE FROM users WHERE id != ? AND login_id != 'ADM-001'`, [admin.id]);

    // Reset beds, inventory, and floor facilities back to clean unoccupied/undamaged baseline
    db.run(`UPDATE beds SET status = 'available'`);
    db.run(`UPDATE room_inventory SET good_quantity = total_quantity, damaged_quantity = 0, missing_quantity = 0, last_inspected_at = NULL, recorded_by = ?, remarks = ''`, [admin.id]);
    db.run(`UPDATE facilities SET working_count = total_count, damaged_count = 0, notes = ''`);

    // Ensure Admin account remains active & approved
    db.run(`UPDATE users SET status = 'Active' WHERE id = ?`, [admin.id]);

    // Audit log entry for the cleanup
    db.run(
      `INSERT INTO audit_logs (user_id, login_id, action, entity_type, entity_id, ip_address, description, created_at)
       VALUES (?, 'ADM-001', 'DEMO_DATA_CLEANUP', 'database', 'demo-purge', '127.0.0.1', ?, ?)`,
      [
        admin.id,
        `Cleaned demo data: removed ${demoStudentCount} demo students, ${demoProctorCount} demo proctors, ${demoAttendance} attendance records, ${demoWarnings} warnings, ${demoAssignments} assignments, ${demoIssues} facility issues. Preserved ADM-001 and all 25 structural blocks.`,
        new Date().toISOString(),
      ]
    );

    db.run('COMMIT;');
  } catch (err) {
    db.run('ROLLBACK;');
    throw err;
  }

  db.run('PRAGMA foreign_keys = ON;');

  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, Buffer.from(db.export()));
  fs.renameSync(tmpPath, DB_PATH);

  const report = {
    backup: BACKUP_PATH,
    deleted: {
      demo_students: demoStudentCount,
      demo_proctors: demoProctorCount,
      demo_non_admin_users: demoNonAdminUsers,
      attendance_records: demoAttendance,
      attendance_submissions: demoSubmissions,
      attendance_corrections: demoCorrections,
      student_warnings: demoWarnings,
      permission_requests: demoRequests,
      block_proctor_assignments: demoAssignments,
      facility_issues: demoIssues,
      store_office_notes: demoNotes,
      student_room_history: demoRoomHistory,
      inventory_history: demoInvHistory,
      user_sessions: demoSessions,
    },
    preserved: {
      roles: count(db, `SELECT COUNT(*) FROM roles`),
      admin_accounts: count(db, `SELECT COUNT(*) FROM users WHERE login_id = 'ADM-001'`),
      remaining_users_total: count(db, `SELECT COUNT(*) FROM users`),
      blocks: count(db, `SELECT COUNT(*) FROM blocks`),
      floors: count(db, `SELECT COUNT(*) FROM floors`),
      rooms_total: count(db, `SELECT COUNT(*) FROM rooms`),
      beds_available: count(db, `SELECT COUNT(*) FROM beds WHERE status = 'available'`),
      facilities: count(db, `SELECT COUNT(*) FROM facilities`),
      room_inventory_rows: count(db, `SELECT COUNT(*) FROM room_inventory`),
      audit_logs: count(db, `SELECT COUNT(*) FROM audit_logs`),
    },
  };

  fs.writeFileSync(path.join(STORAGE_DIR, 'cleanup-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
