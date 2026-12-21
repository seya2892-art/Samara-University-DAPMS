import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import express, { type Request, type Response } from 'express';
import dotenv from 'dotenv';
import * as XLSX from 'xlsx';
import {
  initDatabase,
  queryAll,
  queryOne,
  execute,
  withTransaction,
  getTodayDate,
} from './server/db.ts';
import {
  hashPassword,
  verifyPassword,
  createSession,
  revokeSession,
  revokeAllUserSessions,
  getRateLimitKey,
  isRateLimited,
  recordFailedLogin,
  clearFailedLogins,
  getClientIp,
  logAudit,
  requireAuth,
  requireRole,
  canAccessBlock,
  type AuthedRequest,
} from './server/auth.ts';
import {
  getWarningSettings,
  computeAbsenceMetrics,
  evaluateStudentWarning,
  evaluateAllStudentWarnings,
} from './server/warningEngine.ts';
import { parseCsv, toCsv, toExcelXml } from './server/csv.ts';
import { parseStudentId, normalizeLoginIdentifier, validateActiveBatchStudentId } from './server/studentId.ts';
import { compareRosterFields, buildMismatchMessage } from './server/textNormalize.ts';
import {
  upsertStudentRegistry,
  ensureDefaultStudentServices,
  restrictAllServicesForStudent,
  getStudentServices,
  getStudentServiceSummary,
  checkStudentServiceAccess,
  requireStudentService,
  registerServiceAccessRoutes,
} from './server/serviceAccess.ts';
import { registerAdminRegistrationRoutes } from './server/adminRegistration.ts';
import { registerSelfRegistrationRoutes } from './server/selfRegistration.ts';
import {
  registerMawchaAndSuDataRoutes,
  syncMawchaAttendanceForDate,
  getMawchaDashboardCounts,
} from './server/mawcha.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const VALID_ATTENDANCE = new Set(['Present', 'Absent', 'Permission', 'Sick', 'Late']);
const VALID_ISSUE_STATUS = new Set(['Open', 'In Progress', 'Resolved']);
const VALID_PRIORITIES = new Set(['Low', 'Medium', 'High', 'Critical']);

function validateGenderBlock(gender: string, blockNumber: number): string | null {
  if (gender === 'Female' && (blockNumber < 1 || blockNumber > 10)) {
    return `Gender validation failed: Female students must be assigned to blocks B1–B10 (got B${blockNumber}).`;
  }
  if (gender === 'Male' && (blockNumber < 11 || blockNumber > 25)) {
    return `Gender validation failed: Male students must be assigned to blocks B11–B25 (got B${blockNumber}).`;
  }
  return null;
}

function getScopeBlockIds(user: AuthedRequest['user'], requestedBlockId?: number | null): number[] | null {
  if (!user) return [];
  if (user.role === 'admin') {
    return requestedBlockId ? [requestedBlockId] : null; // null = all blocks
  }
  if (user.role === 'proctor') {
    if (requestedBlockId) {
      return user.assigned_block_ids.includes(requestedBlockId) ? [requestedBlockId] : [];
    }
    return user.assigned_block_ids;
  }
  return [];
}

function placeholders(count: number): string {
  return Array(count).fill('?').join(', ');
}

function sendDbError(res: Response, err: unknown, fallback = 'An unexpected server error occurred.'): void {
  const msg = err instanceof Error ? err.message : fallback;
  if (/UNIQUE constraint|CHECK constraint|FOREIGN KEY constraint/i.test(msg)) {
    res.status(409).json({ error: msg.includes('attendance_records') ? 'Duplicate attendance record for this student and date.' : 'Data constraint violation: please verify unique IDs, bed availability, and quantity limits.' });
    return;
  }
  console.error('[DAPMS API Error]', err);
  res.status(500).json({ error: fallback });
}

async function startServer(): Promise<void> {
  await initDatabase();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '6mb' }));

  // Basic security headers (no X-Frame-Options to preserve iframe preview)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self)');
    next();
  });

  // Health check endpoint for hosting platforms (no secrets or internals exposed)
  app.get('/api/health', (_req: Request, res: Response) => {
    const blocks = queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM blocks`)?.cnt || 0;
    res.json({ ok: true, databaseReady: blocks === 25 });
  });

  // =========================================================
  // AUTH ROUTES
  // =========================================================
  app.post('/api/auth/login', (req: Request, res: Response) => {
    try {
      const rawLoginId = typeof req.body?.loginId === 'string' ? req.body.loginId.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!rawLoginId || !password) {
        res.status(400).json({ error: 'Login ID and password are required.' });
        return;
      }
      const expectedRole = typeof req.body?.expectedRole === 'string' ? req.body.expectedRole.trim().toLowerCase() : '';
      if (expectedRole && !['admin', 'proctor', 'student'].includes(expectedRole)) {
        res.status(400).json({
          error: 'Unsupported role. Only Admin, Proctor, and Student portals are allowed.',
          code: 'UNSUPPORTED_ROLE',
        });
        return;
      }

      const ip = getClientIp(req);
      const norm = normalizeLoginIdentifier(rawLoginId);
      const rlKey = getRateLimitKey(req, norm.normalizedStudentId || norm.upper);
      if (isRateLimited(rlKey)) {
        logAudit({
          userId: null,
          loginId: rawLoginId,
          action: 'LOGIN_RATE_LIMITED',
          entityType: 'auth',
          ipAddress: ip,
          description: `Rate-limited login attempt for ${rawLoginId}.`,
        });
        res.status(429).json({ error: 'Too many failed attempts. Please wait 15 minutes and try again.' });
        return;
      }

      const userRow = queryOne<{
        id: number;
        login_id: string;
        password_hash: string;
        role: string;
        role_label: string;
        full_name: string;
        email: string;
        phone: string;
        status: string;
        is_registered: number;
        is_active: number;
        is_activated: number;
        approval_status: string;
        must_change_password: number;
      }>(
        `SELECT u.id, u.login_id, u.password_hash, r.name AS role, r.label AS role_label,
                u.full_name, u.email, u.phone, u.status, u.is_registered, u.is_active, u.is_activated,
                u.approval_status, u.must_change_password
         FROM users u
         JOIN roles r ON r.id = u.role_id
         LEFT JOIN students s ON s.user_id = u.id
         WHERE UPPER(u.login_id) = ? OR (? IS NOT NULL AND s.normalized_student_id = ?)`,
        [norm.upper, norm.normalizedStudentId, norm.normalizedStudentId]
      );

      // Check if this is a v8 student self-registration applicant (PENDING_APPROVAL / REJECTED / CORRECTION_REQUESTED)
      let selfRegApp: { application_id: number; application_status: string; student_code: string; entry_year_ec: number } | null = null;
      if (userRow && userRow.role === 'student') {
        selfRegApp = queryOne<{ application_id: number; application_status: string; student_code: string; entry_year_ec: number }>(
          `SELECT application_id, application_status, student_code, entry_year_ec
           FROM student_registration_requests
           WHERE user_id = ?
           ORDER BY application_id DESC LIMIT 1`,
          [userRow.id]
        );
      }

      // Gate non-Admin accounts through strict Admin approval & activation checks
      // Self-registered students with PENDING_APPROVAL / REJECTED / CORRECTION_REQUESTED are allowed to sign in
      // ONLY to the restricted Pending Student Portal (enforced server-side in requireAuth).
      const allowRestrictedPendingPortal =
        userRow?.role === 'student' &&
        selfRegApp &&
        (selfRegApp.application_status === 'PENDING_APPROVAL' ||
          selfRegApp.application_status === 'REJECTED' ||
          selfRegApp.application_status === 'CORRECTION_REQUESTED');

      if (userRow && userRow.role !== 'admin' && !allowRestrictedPendingPortal) {
        const latestReq = queryOne<{ status: string; rejection_reason: string }>(
          `SELECT status, rejection_reason FROM account_activation_requests
           WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
          [userRow.id]
        );
        if (latestReq?.status === 'PENDING' || (userRow.approval_status === 'PENDING' && latestReq)) {
          res.status(403).json({
            error: 'Your account activation request is pending Admin approval. Please wait until the administrator approves it.',
            code: 'ACCOUNT_PENDING_APPROVAL',
          });
          return;
        }
        if (latestReq?.status === 'REJECTED' || userRow.approval_status === 'REJECTED') {
          const reasonText = latestReq?.rejection_reason ? ` Reason: ${latestReq.rejection_reason}` : '';
          res.status(403).json({
            error: `Your account activation request was rejected by the administrator.${reasonText}`,
            code: 'ACCOUNT_REJECTED',
          });
          return;
        }
        if (userRow.is_registered === 0 || userRow.is_activated === 0) {
          res.status(403).json({
            error: 'Your account has not been activated yet. Please submit an activation request from your portal tab.',
            code: 'ACCOUNT_NOT_ACTIVATED',
          });
          return;
        }
      }

      if (!userRow || !verifyPassword(password, userRow.password_hash)) {
        recordFailedLogin(rlKey);
        logAudit({
          userId: userRow?.id ?? null,
          loginId: rawLoginId,
          action: 'LOGIN_FAILED',
          entityType: 'auth',
          ipAddress: ip,
          description: `Failed login attempt for ${rawLoginId}.`,
        });
        res.status(401).json({ error: 'Invalid Login ID or password.' });
        return;
      }

      if (!['admin', 'proctor', 'student'].includes(userRow.role)) {
        res.status(403).json({
          error: 'This account does not hold an active supported role.',
          code: 'ROLE_REMOVED',
        });
        return;
      }
      if (expectedRole && userRow.role !== expectedRole) {
        const portalLabel =
          userRow.role === 'admin'
            ? 'Admin'
            : userRow.role === 'proctor'
              ? 'Proctor'
              : 'Student';
        res.status(403).json({
          error: `Please sign in using the ${portalLabel} tab.`,
          code: 'ROLE_PORTAL_MISMATCH',
        });
        return;
      }

      if (userRow.status !== 'Active' || userRow.is_active === 0) {
        res.status(403).json({
          error: 'This account has been deactivated. Contact the system administrator.',
          code: 'ACCOUNT_DEACTIVATED',
        });
        return;
      }

      clearFailedLogins(rlKey);
      const now = new Date().toISOString();
      execute(`UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?`, [now, now, userRow.id]);

      const { token, expiresAt } = createSession(userRow.id, ip);

      let assignedBlocks: Array<{ id: number; block_code: string; name: string; gender: string }> = [];
      let proctorId: number | null = null;
      let studentCode: string | null = null;
      let entryYear: number | null = null;
      let accountStatus: 'ACTIVE' | 'PENDING_APPROVAL' | 'REJECTED' | 'CORRECTION_REQUESTED' = 'ACTIVE';
      let applicationId: number | null = null;
      if (userRow.role === 'proctor') {
        const prc = queryOne<{ id: number }>(`SELECT id FROM proctors WHERE user_id = ?`, [userRow.id]);
        if (prc) {
          proctorId = prc.id;
          assignedBlocks = queryAll(
            `SELECT b.id, b.block_code, b.name, b.gender
             FROM block_proctor_assignments bpa
             JOIN blocks b ON b.id = bpa.block_id
             WHERE bpa.proctor_id = ? AND bpa.is_active = 1
             ORDER BY b.block_number ASC`,
            [prc.id]
          );
        }
      } else if (userRow.role === 'student') {
        const stu = queryOne<{ student_id: string; entry_year: number }>(`SELECT student_id, entry_year FROM students WHERE user_id = ?`, [userRow.id]);
        studentCode = stu?.student_id || selfRegApp?.student_code || null;
        entryYear = stu?.entry_year ?? selfRegApp?.entry_year_ec ?? null;
        if (selfRegApp) {
          applicationId = selfRegApp.application_id;
          if (
            selfRegApp.application_status === 'PENDING_APPROVAL' ||
            selfRegApp.application_status === 'REJECTED' ||
            selfRegApp.application_status === 'CORRECTION_REQUESTED'
          ) {
            accountStatus = selfRegApp.application_status;
          }
        }
      }

      logAudit({
        userId: userRow.id,
        loginId: userRow.login_id,
        action: 'LOGIN_SUCCESS',
        entityType: 'auth',
        ipAddress: ip,
        description: `User ${userRow.login_id} (${userRow.role}${accountStatus !== 'ACTIVE' ? ` / ${accountStatus}` : ''}) signed in.`,
      });

      res.json({
        token,
        expiresAt,
        user: {
          id: userRow.id,
          login_id: userRow.login_id,
          role: userRow.role,
          role_label: userRow.role_label,
          full_name: userRow.full_name,
          email: userRow.email,
          phone: userRow.phone,
          must_change_password: Boolean(userRow.must_change_password),
          proctor_id: proctorId,
          student_code: studentCode,
          entry_year: entryYear,
          assigned_blocks: assignedBlocks,
          account_status: accountStatus,
          application_id: applicationId,
        },
      });
    } catch (err) {
      sendDbError(res, err, 'Login failed.');
    }
  });

  // Public Student account activation request (PENDING until Admin approves — never grants immediate access)
  app.post('/api/auth/request-activation/student', (req: Request, res: Response) => {
    try {
      const rawId = typeof req.body?.studentId === 'string' ? req.body.studentId.trim() : '';
      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
      const college = typeof req.body?.college === 'string' ? req.body.college.trim() : '';
      const department = typeof req.body?.department === 'string' ? req.body.department.trim() : '';
      const program = typeof req.body?.program === 'string' ? req.body.program.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
      const ip = getClientIp(req);

      const parsedCheck = validateActiveBatchStudentId(rawId);
      if (!parsedCheck.ok) {
        res.status(400).json({ error: parsedCheck.message, code: parsedCheck.code });
        return;
      }
      const parsed = parsedCheck.data;
      const rlKey = getRateLimitKey(req, `REQ_STU_${parsed.normalizedId}`);
      if (isRateLimited(rlKey)) {
        res.status(429).json({ error: 'Too many activation requests. Please wait 15 minutes and try again.' });
        return;
      }
      if (!fullName || !college || !department || !program) {
        res.status(400).json({ error: 'Student ID, Full Name, College, Department, and Program are all required.' });
        return;
      }
      if (password.length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters long.' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Password and confirmation do not match.' });
        return;
      }
      const reqGender = typeof req.body?.gender === 'string' ? req.body.gender.trim() : '';
      const reqAdmission = typeof req.body?.admission_status === 'string' ? req.body.admission_status.trim() : '';
      const allowReviewRequest = req.body?.allowReviewRequest === true;

      const row = queryOne<{
        id: number;
        user_id: number;
        student_id: string;
        normalized_student_id: string;
        full_name: string;
        gender: string;
        college: string;
        department: string;
        program: string;
        admission_status: string;
        entry_year: number;
        status: string;
        user_status: string;
        is_registered: number;
        is_activated: number;
      }>(
        `SELECT s.id, s.user_id, s.student_id, s.normalized_student_id, s.full_name, s.gender, s.college, s.department, s.program, s.admission_status,
                s.entry_year, s.status, u.status AS user_status, u.is_registered, u.is_activated
         FROM students s
         JOIN users u ON u.id = s.user_id
         WHERE s.normalized_student_id = ?`,
        [parsed.normalizedId]
      );

      if (!row) {
        recordFailedLogin(rlKey);
        res.status(404).json({
          error: 'Your Student ID was not found in the official university registry. Please contact the system administrator.',
        });
        return;
      }
      if (row.is_registered === 1 || row.is_activated === 1) {
        res.status(409).json({ error: 'An account already exists for this Student ID.' });
        return;
      }
      if (row.status !== 'Active' || row.user_status !== 'Active') {
        res.status(403).json({ error: 'This student record is currently inactive. Please contact the system administrator.' });
        return;
      }

      const existingPending = queryOne<{ id: number }>(
        `SELECT id FROM account_activation_requests WHERE role = 'student' AND identifier = ? AND status = 'PENDING'`,
        [parsed.normalizedId]
      );
      if (existingPending) {
        res.status(409).json({ error: 'An activation request is already pending Admin approval for this Student ID.' });
        return;
      }

      // Compare against canonical student_registry record when present, falling back to students row
      const regRow = queryOne<{
        full_name: string;
        gender: string;
        college: string;
        department: string;
        program: string;
        admission_status: string;
      }>(
        `SELECT full_name, gender, college, department, program, admission_status FROM student_registry WHERE normalized_student_id = ?`,
        [parsed.normalizedId]
      );
      const officialRecord = {
        full_name: regRow?.full_name || row.full_name,
        college: regRow?.college || row.college,
        department: regRow?.department || row.department,
        program: regRow?.program || row.program,
        gender: regRow?.gender || row.gender,
        admission_status: regRow?.admission_status || row.admission_status,
      };
      const submittedRecord = {
        full_name: fullName,
        college,
        department,
        program,
        gender: reqGender || undefined,
        admission_status: reqAdmission || undefined,
      };

      const comparison = compareRosterFields(submittedRecord, officialRecord);
      const mismatchDetected = !comparison.allMatch;
      const submittedSnapshotJson = JSON.stringify({
        student_id: parsed.normalizedId,
        full_name: fullName,
        college,
        department,
        program,
        gender: reqGender || '',
        admission_status: reqAdmission || '',
      });
      const officialSnapshotJson = JSON.stringify({
        student_id: row.normalized_student_id,
        ...officialRecord,
      });

      if (mismatchDetected && !allowReviewRequest) {
        recordFailedLogin(rlKey);
        const msg = buildMismatchMessage(comparison.mismatchedLabels);
        logAudit({
          userId: row.user_id,
          loginId: parsed.normalizedId,
          action: 'ACTIVATION_REQUEST_MISMATCH',
          entityType: 'student',
          entityId: parsed.normalizedId,
          ipAddress: ip,
          description: `Normalized roster mismatch on [${comparison.mismatchedFields.join(', ')}] during student activation request for ${parsed.normalizedId}.`,
        });
        res.status(403).json({
          error: msg,
          code: 'ROSTER_MISMATCH',
          mismatchedFields: comparison.mismatchedFields,
          mismatchedLabels: comparison.mismatchedLabels,
          canRequestReview: true,
        });
        return;
      }

      clearFailedLogins(rlKey);
      const now = new Date().toISOString();
      const hashed = hashPassword(password);

      withTransaction(() => {
        const reqRes = execute(
          `INSERT INTO account_activation_requests
            (user_id, role, identifier, display_identifier, full_name, college, department, program, gender, admission_status,
             password_hash, status, mismatch_detected, mismatched_fields, submitted_snapshot_json, official_snapshot_json, requested_at, updated_at)
           VALUES (?, 'student', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?)`,
          [
            row.user_id,
            parsed.normalizedId,
            row.student_id,
            fullName,
            college,
            department,
            program,
            reqGender,
            reqAdmission,
            hashed,
            mismatchDetected ? 1 : 0,
            comparison.mismatchedFields.join(','),
            submittedSnapshotJson,
            officialSnapshotJson,
            now,
            now,
          ]
        );
        execute(`UPDATE users SET approval_status = 'PENDING', updated_at = ? WHERE id = ?`, [now, row.user_id]);
        execute(
          `INSERT INTO approval_history (request_id, role, identifier, action, reason, acted_by, acted_at)
           VALUES (?, 'student', ?, 'REQUESTED', ?, ?, ?)`,
          [
            reqRes.lastInsertRowid,
            parsed.normalizedId,
            mismatchDetected
              ? `Submitted for Admin review (mismatch in: ${comparison.mismatchedLabels.join(', ')})`
              : 'Submitted via public Student portal (normalized roster match)',
            row.user_id,
            now,
          ]
        );
        logAudit({
          userId: row.user_id,
          loginId: parsed.normalizedId,
          action: mismatchDetected ? 'STUDENT_ACTIVATION_REVIEW_REQUESTED' : 'STUDENT_ACTIVATION_REQUESTED',
          entityType: 'activation_request',
          entityId: String(reqRes.lastInsertRowid),
          ipAddress: ip,
          description: mismatchDetected
            ? `Student ${row.student_id} submitted activation review request with flagged roster mismatch (${comparison.mismatchedLabels.join(', ')}).`
            : `Student ${row.student_id} (${row.entry_year} E.C.) submitted account activation request pending Admin approval.`,
        });
      });

      res.status(201).json({
        ok: true,
        status: 'PENDING',
        identifier: row.student_id,
        entryYear: row.entry_year,
        mismatchDetected,
        mismatchedLabels: comparison.mismatchedLabels,
        message: mismatchDetected
          ? 'Your request has been submitted for Admin review because some details differ from the official university roster. You will be able to sign in once approved.'
          : 'Your account activation request has been submitted and is waiting for Admin approval.',
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to submit student activation request.');
    }
  });

  // Public Proctor account activation request (Admin-authorized Proctor IDs only, PENDING until Admin approves)
  app.post('/api/auth/request-activation/proctor', (req: Request, res: Response) => {
    try {
      const staffCode = typeof req.body?.proctorId === 'string' ? req.body.proctorId.trim().toUpperCase() : '';
      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
      const ip = getClientIp(req);

      if (!staffCode) {
        res.status(400).json({ error: 'Proctor ID is required.' });
        return;
      }
      const rlKey = getRateLimitKey(req, `REQ_PRC_${staffCode}`);
      if (isRateLimited(rlKey)) {
        res.status(429).json({ error: 'Too many activation requests. Please wait 15 minutes and try again.' });
        return;
      }
      if (!fullName && !email) {
        res.status(400).json({ error: 'Please enter your registered Full Name or Email to verify your identity.' });
        return;
      }
      if (password.length < 8) {
        res.status(400).json({ error: 'Password must be at least 8 characters long.' });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Password and confirmation do not match.' });
        return;
      }

      let row = queryOne<{ user_id: number; full_name: string; email: string; status: string; is_registered: number; is_activated: number }>(
        `SELECT p.user_id, u.full_name, u.email, u.status, u.is_registered, u.is_activated
         FROM proctors p
         JOIN users u ON u.id = p.user_id
         WHERE UPPER(p.staff_code) = ?`,
        [staffCode]
      );

      // Also check the 68 pre-approved Proctor IDs in proctor_registry (PRC-001 .. PRC-068)
      const regRow = !row
        ? queryOne<{ id: number; staff_code: string; full_name: string; email: string; status: string }>(
            `SELECT id, staff_code, full_name, email, status FROM proctor_registry WHERE UPPER(staff_code) = ?`,
            [staffCode]
          )
        : null;

      if (!row && !regRow) {
        recordFailedLogin(rlKey);
        res.status(404).json({ error: 'Your Proctor ID was not found in the authorized staff registry. Please contact the system administrator.' });
        return;
      }

      if (regRow && !row) {
        if (regRow.status === 'Inactive') {
          res.status(403).json({ error: 'This proctor ID is deactivated. Contact the system administrator.' });
          return;
        }
        if (!fullName) {
          res.status(400).json({ error: 'Full Name is required to submit an activation request for a pre-approved Proctor ID.' });
          return;
        }
        const existingPendingReg = queryOne<{ id: number }>(
          `SELECT id FROM account_activation_requests WHERE role = 'proctor' AND identifier = ? AND status = 'PENDING'`,
          [staffCode]
        );
        if (existingPendingReg) {
          res.status(409).json({ error: 'An activation request is already pending Admin approval for this Proctor ID.' });
          return;
        }
        const nowReg = new Date().toISOString();
        const unusableHash = hashPassword(crypto.randomBytes(24).toString('hex'));
        const reqEmail = email || regRow.email || `${staffCode.toLowerCase()}@su.edu.et`;
        withTransaction(() => {
          const uRes = execute(
            `INSERT INTO users (login_id, password_hash, role_id, full_name, email, status, is_registered, is_active, is_activated, approval_status, must_change_password, created_at, updated_at)
             VALUES (?, ?, 2, ?, ?, 'Active', 0, 1, 0, 'PENDING', 0, ?, ?)`,
            [staffCode, unusableHash, fullName, reqEmail, nowReg, nowReg]
          );
          execute(
            `INSERT INTO proctors (user_id, staff_code, office_room, hire_date, notes) VALUES (?, ?, ?, ?, 'Activated from pre-approved proctor registry')`,
            [uRes.lastInsertRowid, staffCode, regRow.staff_code + '-OFFICE', getTodayDate()]
          );
          execute(
            `UPDATE proctor_registry SET full_name = ?, email = ?, status = 'Requested', updated_at = ? WHERE id = ?`,
            [fullName, reqEmail, nowReg, regRow.id]
          );
          row = { user_id: uRes.lastInsertRowid, full_name: fullName, email: reqEmail, status: 'Active', is_registered: 0, is_activated: 0 };
        });
      }

      if (!row) {
        res.status(404).json({ error: 'Your Proctor ID was not found in the authorized staff registry. Please contact the system administrator.' });
        return;
      }
      if (row.is_registered === 1 || row.is_activated === 1) {
        res.status(409).json({ error: 'An account already exists for this Proctor ID.' });
        return;
      }
      if (row.status !== 'Active') {
        res.status(403).json({ error: 'This proctor account is deactivated. Contact the system administrator.' });
        return;
      }

      const existingPending = queryOne<{ id: number }>(
        `SELECT id FROM account_activation_requests WHERE role = 'proctor' AND identifier = ? AND status = 'PENDING'`,
        [staffCode]
      );
      if (existingPending) {
        res.status(409).json({ error: 'An activation request is already pending Admin approval for this Proctor ID.' });
        return;
      }

      const nameOk = fullName && fullName.toLowerCase() === row.full_name.trim().toLowerCase();
      const emailOk = email && row.email && email === row.email.trim().toLowerCase();
      if (!nameOk && !emailOk) {
        recordFailedLogin(rlKey);
        logAudit({
          userId: row.user_id,
          loginId: staffCode,
          action: 'ACTIVATION_REQUEST_MISMATCH',
          entityType: 'proctor',
          entityId: staffCode,
          ipAddress: ip,
          description: `Identity mismatch during proctor activation request for ${staffCode}.`,
        });
        res.status(403).json({ error: 'Provided Full Name or Email does not match the official approved proctor record.' });
        return;
      }

      clearFailedLogins(rlKey);
      const now = new Date().toISOString();
      const hashed = hashPassword(password);

      const targetRow = row;
      withTransaction(() => {
        const reqRes = execute(
          `INSERT INTO account_activation_requests
            (user_id, role, identifier, display_identifier, full_name, email, password_hash, status, requested_at, updated_at)
           VALUES (?, 'proctor', ?, ?, ?, ?, ?, 'PENDING', ?, ?)`,
          [targetRow.user_id, staffCode, staffCode, targetRow.full_name, targetRow.email || '', hashed, now, now]
        );
        execute(`UPDATE users SET approval_status = 'PENDING', updated_at = ? WHERE id = ?`, [now, targetRow.user_id]);
        execute(
          `INSERT INTO approval_history (request_id, role, identifier, action, reason, acted_by, acted_at)
           VALUES (?, 'proctor', ?, 'REQUESTED', 'Submitted via public Proctor portal', ?, ?)`,
          [reqRes.lastInsertRowid, staffCode, targetRow.user_id, now]
        );
        logAudit({
          userId: targetRow.user_id,
          loginId: staffCode,
          action: 'PROCTOR_ACTIVATION_REQUESTED',
          entityType: 'activation_request',
          entityId: String(reqRes.lastInsertRowid),
          ipAddress: ip,
          description: `Proctor ${staffCode} submitted account activation request pending Admin approval.`,
        });
      });

      res.status(201).json({
        ok: true,
        status: 'PENDING',
        identifier: staffCode,
        message: 'Your proctor activation request has been submitted and is waiting for Admin approval.',
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to submit proctor activation request.');
    }
  });

  // Safe non-PII request status lookup for pending/rejected students & proctors
  app.post('/api/auth/activation-status', (req: Request, res: Response) => {
    try {
      const role = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : '';
      const rawId = typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
      if ((role !== 'student' && role !== 'proctor') || !rawId) {
        res.status(400).json({ error: 'Role and ID are required.' });
        return;
      }
      const norm = role === 'student' ? (parseStudentId(rawId)?.normalizedId || rawId.toUpperCase()) : rawId.toUpperCase();
      const latest = queryOne<{
        status: string;
        requested_at: string;
        reviewed_at: string | null;
        rejection_reason: string;
      }>(
        `SELECT status, requested_at, reviewed_at, rejection_reason
         FROM account_activation_requests
         WHERE role = ? AND identifier = ?
         ORDER BY id DESC LIMIT 1`,
        [role, norm]
      );
      if (!latest) {
        res.status(404).json({ error: 'No activation request found for that ID.' });
        return;
      }
      res.json({
        status: latest.status,
        requested_at: latest.requested_at,
        reviewed_at: latest.reviewed_at,
        rejection_reason: latest.status === 'REJECTED' ? latest.rejection_reason : '',
      });
    } catch (err) {
      sendDbError(res, err, 'Unable to check request status.');
    }
  });

  // Disabled direct public activation endpoints (cannot bypass Admin approval)
  app.post('/api/auth/activate/proctor', (_req: Request, res: Response) => {
    res.status(410).json({ error: 'Direct activation is disabled. Please submit an activation request for Admin approval via /api/auth/request-activation/proctor.' });
  });
  app.post('/api/auth/activate/student', (_req: Request, res: Response) => {
    res.status(410).json({ error: 'Direct activation is disabled. Please submit an activation request for Admin approval via /api/auth/request-activation/student.' });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      if (req.tokenHash) revokeSession(req.tokenHash);
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'LOGOUT',
        entityType: 'auth',
        ipAddress: getClientIp(req),
        description: `User ${req.user!.login_id} signed out.`,
      });
      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    const u = req.user!;
    const assignedBlocks =
      u.role === 'proctor' && u.assigned_block_ids.length > 0
        ? queryAll(
            `SELECT id, block_code, name, gender FROM blocks WHERE id IN (${placeholders(u.assigned_block_ids.length)}) ORDER BY block_number ASC`,
            u.assigned_block_ids
          )
        : [];
    res.json({
      user: {
        id: u.id,
        login_id: u.login_id,
        role: u.role,
        role_label: u.role_label,
        full_name: u.full_name,
        email: u.email,
        phone: u.phone,
        must_change_password: u.must_change_password,
        proctor_id: u.proctor_id,
        student_code: u.student_code,
        entry_year: u.entry_year,
        assigned_blocks: assignedBlocks,
        account_status: u.account_status,
        application_id: u.application_id,
      },
      today: getTodayDate(),
    });
  });

  app.post('/api/auth/change-password', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      if (newPassword.length < 8) {
        res.status(400).json({ error: 'New password must be at least 8 characters long.' });
        return;
      }
      if (newPassword === currentPassword) {
        res.status(400).json({ error: 'New password must be different from your current password.' });
        return;
      }
      const userRow = queryOne<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = ?`, [req.user!.id]);
      if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
        res.status(400).json({ error: 'Current password is incorrect.' });
        return;
      }
      const newHash = hashPassword(newPassword);
      execute(`UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?`, [
        newHash,
        new Date().toISOString(),
        req.user!.id,
      ]);
      revokeAllUserSessions(req.user!.id);
      const { token, expiresAt } = createSession(req.user!.id, getClientIp(req));
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'PASSWORD_CHANGED',
        entityType: 'user',
        entityId: req.user!.id,
        ipAddress: getClientIp(req),
        description: `User ${req.user!.login_id} changed their password.`,
      });
      res.json({ ok: true, token, expiresAt, must_change_password: false });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // DASHBOARDS (ALL REAL DATABASE AGGREGATES)
  // =========================================================
  app.get('/api/dashboard/admin', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
    try {
      const today = getTodayDate();
      const blocksSummary = queryOne<{
        total_blocks: number;
        female_blocks: number;
        male_blocks: number;
        type_a_blocks: number;
        type_b_blocks: number;
        total_dorms: number;
        total_beds: number;
      }>(`
        SELECT
          COUNT(*) AS total_blocks,
          SUM(CASE WHEN gender = 'Female' THEN 1 ELSE 0 END) AS female_blocks,
          SUM(CASE WHEN gender = 'Male' THEN 1 ELSE 0 END) AS male_blocks,
          SUM(CASE WHEN template_id = 1 THEN 1 ELSE 0 END) AS type_a_blocks,
          SUM(CASE WHEN template_id = 2 THEN 1 ELSE 0 END) AS type_b_blocks,
          SUM(total_dorms) AS total_dorms,
          SUM(total_beds) AS total_beds
        FROM blocks
      `)!;

      const staffCount = queryOne<{ total_staff: number; proctors_only: number }>(`
        SELECT
          COUNT(*) AS total_staff,
          SUM(CASE WHEN r.name = 'proctor' THEN 1 ELSE 0 END) AS proctors_only
        FROM users u
        JOIN roles r ON r.id = u.role_id
        WHERE r.name IN ('admin', 'proctor')
      `)!;

      const studentSummary = queryOne<{ total_students: number; occupied_beds: number }>(`
        SELECT
          COUNT(*) AS total_students,
          SUM(CASE WHEN bed_id IS NOT NULL THEN 1 ELSE 0 END) AS occupied_beds
        FROM students
        WHERE status = 'Active'
      `)!;

      const occupiedBeds = Number(studentSummary?.occupied_beds || 0);
      const totalBeds = Number(blocksSummary?.total_beds || 0);
      const availableBeds = Math.max(0, totalBeds - occupiedBeds);
      const occupancyRate = totalBeds > 0 ? Number(((occupiedBeds / totalBeds) * 100).toFixed(2)) : 0;

      const activeWarnings = queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM student_warnings WHERE status IN ('Active', 'Notice Issued')`
      )?.cnt || 0;

      const openIssues = queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM facility_issues WHERE status IN ('Open', 'In Progress')`
      )?.cnt || 0;

      const pendingRequests = queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM permission_requests WHERE status = 'Pending'`
      )?.cnt || 0;

      // Latest nightly attendance snapshot (today if recorded, otherwise latest recorded date)
      const latestDateRow = queryOne<{ dt: string }>(`SELECT MAX(attendance_date) AS dt FROM attendance_records`);
      const statsDate = queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM attendance_records WHERE attendance_date = ?`, [today])?.cnt
        ? today
        : latestDateRow?.dt || today;

      const nightlyStats = queryOne<{
        present: number;
        absent: number;
        permission: number;
        sick: number;
        late: number;
        total: number;
      }>(
        `SELECT
          SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END) AS present,
          SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END) AS absent,
          SUM(CASE WHEN status = 'Permission' THEN 1 ELSE 0 END) AS permission,
          SUM(CASE WHEN status = 'Sick' THEN 1 ELSE 0 END) AS sick,
          SUM(CASE WHEN status = 'Late' THEN 1 ELSE 0 END) AS late,
          COUNT(*) AS total
         FROM attendance_records WHERE attendance_date = ?`,
        [statsDate]
      );

      // Attendance trend chart (last 10 recorded days)
      const trend = queryAll(
        `SELECT
          attendance_date AS date,
          SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END) AS Present,
          SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END) AS Absent,
          SUM(CASE WHEN status = 'Permission' THEN 1 ELSE 0 END) AS Permission,
          SUM(CASE WHEN status = 'Sick' THEN 1 ELSE 0 END) AS Sick,
          SUM(CASE WHEN status = 'Late' THEN 1 ELSE 0 END) AS Late
         FROM attendance_records
         GROUP BY attendance_date
         ORDER BY attendance_date ASC
         LIMIT 14`
      );

      // Attendance by block chart (latest full or selected date)
      const blockAttendance = queryAll(
        `SELECT
          b.block_code AS block,
          SUM(CASE WHEN ar.status = 'Present' THEN 1 ELSE 0 END) AS Present,
          SUM(CASE WHEN ar.status = 'Absent' THEN 1 ELSE 0 END) AS Absent,
          SUM(CASE WHEN ar.status IN ('Permission', 'Sick', 'Late') THEN 1 ELSE 0 END) AS ExcusedOrLate
         FROM blocks b
         LEFT JOIN attendance_records ar ON ar.block_id = b.id AND ar.attendance_date = ?
         GROUP BY b.id, b.block_code
         ORDER BY b.block_number ASC`,
        [latestDateRow?.dt || today]
      );

      // Female vs Male occupancy
      const genderOccupancy = queryAll(
        `SELECT
          b.gender,
          SUM(b.total_beds) AS capacity,
          COUNT(s.id) AS occupied
         FROM blocks b
         LEFT JOIN students s ON s.block_id = b.id AND s.status = 'Active'
         GROUP BY b.gender`
      );

      // Type A vs Type B comparison
      const typeComparison = queryAll(
        `SELECT
          bt.template_code AS type,
          COUNT(DISTINCT b.id) AS blocks,
          SUM(b.total_dorms) AS dorms,
          SUM(b.total_beds) AS beds
         FROM block_templates bt
         JOIN blocks b ON b.template_id = bt.id
         GROUP BY bt.id, bt.template_code`
      );

      // Facility damage stats
      const damageStats = queryAll(
        `SELECT
          ii.name AS item,
          SUM(ri.damaged_quantity) AS damaged,
          SUM(ri.missing_quantity) AS missing,
          SUM(ri.total_quantity) AS total
         FROM room_inventory ri
         JOIN inventory_items ii ON ii.id = ri.item_id
         GROUP BY ii.id, ii.name`
      );

      // Blocks with incomplete attendance for TODAY
      const incompleteBlocks = queryAll(
        `SELECT
          b.id, b.block_code, b.name, b.gender,
          COUNT(DISTINCT s.id) AS active_students,
          COUNT(DISTINCT ar.id) AS recorded_today
         FROM blocks b
         LEFT JOIN students s ON s.block_id = b.id AND s.status = 'Active'
         LEFT JOIN attendance_records ar ON ar.block_id = b.id AND ar.attendance_date = ?
         GROUP BY b.id, b.block_code, b.name, b.gender
         HAVING active_students > 0 AND recorded_today < active_students
         ORDER BY b.block_number ASC`,
        [today]
      );

      const warningStudents = queryAll(
        `SELECT
          sw.id, sw.notice_ref, sw.absence_count, sw.threshold_used, sw.status, sw.notice_issued_at, sw.created_at,
          s.id AS student_db_id, s.student_id, s.normalized_student_id, s.entry_year, s.full_name, s.department,
          b.block_code, r.room_number
         FROM student_warnings sw
         JOIN students s ON s.id = sw.student_id
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN rooms r ON r.id = s.room_id
         WHERE sw.status IN ('Active', 'Notice Issued')
         ORDER BY sw.absence_count DESC, sw.created_at DESC
         LIMIT 10`
      );

      const recentActivity = queryAll(
        `SELECT id, login_id, action, entity_type, entity_id, description, created_at
         FROM audit_logs
         ORDER BY id DESC
         LIMIT 12`
      );

      const approvalCounts = {
        pendingStudents: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM account_activation_requests WHERE role = 'student' AND status = 'PENDING'`)?.c || 0,
        approvedStudents: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'student' AND u.is_registered = 1 AND u.approval_status = 'APPROVED'`)?.c || 0,
        rejectedRequests: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM account_activation_requests WHERE status = 'REJECTED'`)?.c || 0,
        pendingProctors: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM account_activation_requests WHERE role = 'proctor' AND status = 'PENDING'`)?.c || 0,
        activeProctors: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'proctor' AND u.is_registered = 1 AND u.status = 'Active'`)?.c || 0,
        inactiveAccounts: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM users WHERE status = 'Inactive' OR is_active = 0`)?.c || 0,
      };

      res.json({
        today,
        statsDate,
        kpis: {
          totalBlocks: Number(blocksSummary?.total_blocks || 0),
          femaleBlocks: Number(blocksSummary?.female_blocks || 0),
          maleBlocks: Number(blocksSummary?.male_blocks || 0),
          typeABlocks: Number(blocksSummary?.type_a_blocks || 0),
          typeBBlocks: Number(blocksSummary?.type_b_blocks || 0),
          totalStaff: Number(staffCount?.total_staff || 0),
          proctorsOnly: Number(staffCount?.proctors_only || 0),
          totalStudents: Number(studentSummary?.total_students || 0),
          totalDorms: Number(blocksSummary?.total_dorms || 0),
          totalBeds,
          occupiedBeds,
          availableBeds,
          occupancyRate,
          activeWarnings,
          openIssues,
          pendingRequests,
        },
        approvals: approvalCounts,
        mawcha: getMawchaDashboardCounts(null),
        nightlyStats: {
          date: statsDate,
          present: Number(nightlyStats?.present || 0),
          absent: Number(nightlyStats?.absent || 0),
          permission: Number(nightlyStats?.permission || 0),
          sick: Number(nightlyStats?.sick || 0),
          late: Number(nightlyStats?.late || 0),
          total: Number(nightlyStats?.total || 0),
        },
        charts: { trend, blockAttendance, genderOccupancy, typeComparison, damageStats },
        incompleteBlocks,
        warningStudents,
        recentActivity,
        warningSettings: getWarningSettings(),
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to load admin dashboard.');
    }
  });

  app.get('/api/dashboard/proctor', requireAuth, requireRole('proctor', 'admin'), (req: AuthedRequest, res: Response) => {
    try {
      const today = getTodayDate();
      const user = req.user!;
      const blockIds = user.role === 'admin'
        ? queryAll<{ id: number }>(`SELECT id FROM blocks ORDER BY block_number ASC`).map((b) => b.id)
        : user.assigned_block_ids;

      if (blockIds.length === 0) {
        res.json({
          today,
          assignedBlocks: [],
          totalStudents: 0,
          recordedToday: 0,
          completionRate: 0,
          nightlyStats: { present: 0, absent: 0, permission: 0, sick: 0, late: 0 },
          activeWarnings: 0,
          openIssues: 0,
          pendingRequests: 0,
          recentSubmissions: [],
          recentNotes: [],
          warningStudents: [],
        });
        return;
      }

      const ph = placeholders(blockIds.length);
      const assignedBlocks = queryAll(
        `SELECT b.id, b.block_code, b.name, b.gender, bt.template_code, b.total_dorms, b.total_beds,
                COUNT(DISTINCT s.id) AS active_students,
                COUNT(DISTINCT ar.id) AS recorded_today
         FROM blocks b
         JOIN block_templates bt ON bt.id = b.template_id
         LEFT JOIN students s ON s.block_id = b.id AND s.status = 'Active'
         LEFT JOIN attendance_records ar ON ar.block_id = b.id AND ar.attendance_date = ?
         WHERE b.id IN (${ph})
         GROUP BY b.id
         ORDER BY b.block_number ASC`,
        [today, ...blockIds]
      );

      const totalStudents = queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM students WHERE status = 'Active' AND block_id IN (${ph})`,
        blockIds
      )?.cnt || 0;

      const recordedToday = queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM attendance_records WHERE attendance_date = ? AND block_id IN (${ph})`,
        [today, ...blockIds]
      )?.cnt || 0;

      const latestDate = queryOne<{ dt: string }>(
        `SELECT MAX(attendance_date) AS dt FROM attendance_records WHERE block_id IN (${ph})`,
        blockIds
      )?.dt || today;
      const statsDate = recordedToday > 0 ? today : latestDate;

      const nightlyStats = queryOne<{ present: number; absent: number; permission: number; sick: number; late: number }>(
        `SELECT
          SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END) AS present,
          SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END) AS absent,
          SUM(CASE WHEN status = 'Permission' THEN 1 ELSE 0 END) AS permission,
          SUM(CASE WHEN status = 'Sick' THEN 1 ELSE 0 END) AS sick,
          SUM(CASE WHEN status = 'Late' THEN 1 ELSE 0 END) AS late
         FROM attendance_records
         WHERE attendance_date = ? AND block_id IN (${ph})`,
        [statsDate, ...blockIds]
      );

      const activeWarnings = queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt
         FROM student_warnings sw
         JOIN students s ON s.id = sw.student_id
         WHERE sw.status IN ('Active', 'Notice Issued') AND s.block_id IN (${ph})`,
        blockIds
      )?.cnt || 0;

      const openIssues = queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM facility_issues WHERE status IN ('Open', 'In Progress') AND block_id IN (${ph})`,
        blockIds
      )?.cnt || 0;

      const pendingRequests = queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM permission_requests WHERE status = 'Pending' AND block_id IN (${ph})`,
        blockIds
      )?.cnt || 0;

      const recentSubmissions = queryAll(
        `SELECT sub.id, sub.attendance_date, sub.submitted_at, sub.total_students, b.block_code, u.login_id AS submitted_by_id, u.full_name AS submitted_by_name
         FROM attendance_submissions sub
         JOIN blocks b ON b.id = sub.block_id
         JOIN users u ON u.id = sub.submitted_by
         WHERE sub.block_id IN (${ph})
         ORDER BY sub.attendance_date DESC, sub.submitted_at DESC
         LIMIT 8`,
        blockIds
      );

      const recentNotes = queryAll(
        `SELECT n.id, n.note_type, n.title, n.content, n.created_at, b.block_code, u.full_name AS author_name
         FROM store_office_notes n
         JOIN blocks b ON b.id = n.block_id
         JOIN users u ON u.id = n.author_id
         WHERE n.block_id IN (${ph})
         ORDER BY n.id DESC
         LIMIT 6`,
        blockIds
      );

      const warningStudents = queryAll(
        `SELECT sw.id, sw.notice_ref, sw.absence_count, sw.status, s.student_id, s.entry_year, s.full_name, s.department, b.block_code, r.room_number
         FROM student_warnings sw
         JOIN students s ON s.id = sw.student_id
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN rooms r ON r.id = s.room_id
         WHERE sw.status IN ('Active', 'Notice Issued') AND s.block_id IN (${ph})
         ORDER BY sw.absence_count DESC`,
        blockIds
      );

      res.json({
        today,
        statsDate,
        assignedBlocks,
        totalStudents,
        recordedToday,
        completionRate: totalStudents > 0 ? Math.round((recordedToday / totalStudents) * 100) : 0,
        nightlyStats: {
          present: Number(nightlyStats?.present || 0),
          absent: Number(nightlyStats?.absent || 0),
          permission: Number(nightlyStats?.permission || 0),
          sick: Number(nightlyStats?.sick || 0),
          late: Number(nightlyStats?.late || 0),
        },
        activeWarnings,
        openIssues,
        pendingRequests,
        recentSubmissions,
        recentNotes,
        warningStudents,
        mawcha: getMawchaDashboardCounts(blockIds),
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to load proctor dashboard.');
    }
  });

  app.get('/api/dashboard/student', requireAuth, requireRole('student'), (req: AuthedRequest, res: Response) => {
    try {
      const stuId = req.user!.student_db_id;
      if (!stuId) {
        res.status(404).json({ error: 'Student profile record not found.' });
        return;
      }

      const rawProfile = queryOne<Record<string, unknown>>(
        `SELECT s.id, s.student_id, s.normalized_student_id, s.entry_year, s.full_name, s.gender, s.college, s.department, s.program, s.admission_status,
                s.status, s.registered_at, u.email, u.phone,
                b.block_code, b.name AS block_name, b.gender AS block_gender,
                f.floor_number, r.room_number, bd.bed_number
         FROM students s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN floors f ON f.id = s.floor_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN beds bd ON bd.id = s.bed_id
         WHERE s.id = ?`,
        [stuId]
      );

      const services = getStudentServices(stuId);
      const serviceSummary = getStudentServiceSummary(stuId);
      const dormAllowed = checkStudentServiceAccess(stuId, 'DORM_BED_ACCESS').allowed;
      const attendanceAllowed = checkStudentServiceAccess(stuId, 'NIGHTLY_ATTENDANCE').allowed;
      const requestsAllowed = checkStudentServiceAccess(stuId, 'PERMISSION_SICK_REQUEST').allowed;
      const facilityAllowed = checkStudentServiceAccess(stuId, 'FACILITY_DAMAGE_REPORT').allowed;
      const mapAllowed = checkStudentServiceAccess(stuId, 'CAMPUS_MAP_GPS').allowed;

      const profile = rawProfile
        ? dormAllowed
          ? rawProfile
          : {
              ...rawProfile,
              block_code: null,
              block_name: null,
              block_gender: null,
              floor_number: null,
              room_number: null,
              bed_number: null,
              accommodation_restricted: true,
            }
        : null;

      const summary = attendanceAllowed
        ? computeAbsenceMetrics(stuId)
        : { totalAbsent: 0, present: 0, permission: 0, sick: 0, late: 0, totalDays: 0, maxConsecutiveAbsent: 0, restricted: true };
      const settings = getWarningSettings();
      const history = attendanceAllowed
        ? queryAll(
            `SELECT attendance_date, session, status, remark, recorded_at
             FROM attendance_records
             WHERE student_id = ?
             ORDER BY attendance_date DESC`,
            [stuId]
          )
        : [];
      const warnings = attendanceAllowed
        ? queryAll(
            `SELECT id, warning_type, absence_count, threshold_used, status, notice_ref, notice_issued_at, remarks, created_at
             FROM student_warnings
             WHERE student_id = ?
             ORDER BY id DESC`,
            [stuId]
          )
        : [];
      const requests = requestsAllowed
        ? queryAll(
            `SELECT id, request_type, start_date, end_date, reason, status, review_note, created_at, reviewed_at
             FROM permission_requests
             WHERE student_id = ?
             ORDER BY id DESC`,
            [stuId]
          )
        : [];
      const facilityReportsCount = facilityAllowed
        ? queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM facility_issues WHERE reported_by = ? OR student_id = ?`, [req.user!.id, stuId])?.c || 0
        : 0;

      res.json({
        profile,
        summary,
        warningSettings: settings,
        history,
        warnings,
        requests,
        services,
        serviceSummary,
        access: {
          dormAllowed,
          attendanceAllowed,
          requestsAllowed,
          facilityAllowed,
          mapAllowed,
        },
        facilityReportsCount,
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to load student dashboard.');
    }
  });

  // =========================================================
  // BLOCKS & FACILITY EXPLORER
  // =========================================================
  app.get('/api/blocks', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const gender = typeof req.query.gender === 'string' ? req.query.gender : '';
      const type = typeof req.query.type === 'string' ? req.query.type : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

      const where: string[] = [];
      const params: Array<string | number> = [];
      const scoped = getScopeBlockIds(req.user);
      if (scoped !== null) {
        if (scoped.length === 0) {
          res.json({ blocks: [] });
          return;
        }
        where.push(`b.id IN (${placeholders(scoped.length)})`);
        params.push(...scoped);
      }
      if (gender === 'Female' || gender === 'Male') {
        where.push(`b.gender = ?`);
        params.push(gender);
      }
      if (type === 'A' || type === 'B') {
        where.push(`bt.template_code = ?`);
        params.push(type);
      }
      if (search) {
        where.push(`(LOWER(b.block_code) LIKE ? OR LOWER(b.name) LIKE ?)`);
        params.push(`%${search}%`, `%${search}%`);
      }

      const today = getTodayDate();
      const sql = `
        SELECT
          b.id, b.block_code, b.block_number, b.name, b.gender, bt.template_code, b.floors_count,
          b.total_dorms, b.total_beds, b.latitude, b.longitude, b.location_verified, b.location_updated_at,
          COUNT(DISTINCT CASE WHEN s.status = 'Active' THEN s.id END) AS occupied_beds,
          (SELECT COUNT(*) FROM facility_issues fi WHERE fi.block_id = b.id AND fi.status IN ('Open', 'In Progress')) AS open_issues,
          (SELECT COUNT(*) FROM student_warnings sw JOIN students st ON st.id = sw.student_id WHERE st.block_id = b.id AND sw.status IN ('Active', 'Notice Issued')) AS active_warnings,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.block_id = b.id AND ar.attendance_date = ?) AS recorded_today,
          (SELECT GROUP_CONCAT(u.login_id, ', ') FROM block_proctor_assignments bpa JOIN proctors p ON p.id = bpa.proctor_id JOIN users u ON u.id = p.user_id WHERE bpa.block_id = b.id AND bpa.is_active = 1) AS proctors
        FROM blocks b
        JOIN block_templates bt ON bt.id = b.template_id
        LEFT JOIN students s ON s.block_id = b.id
        ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
        GROUP BY b.id
        ORDER BY b.block_number ASC
      `;

      const rows = queryAll<Record<string, unknown>>(sql, [today, ...params]).map((r) => {
        const totalBeds = Number(r.total_beds || 0);
        const occupied = Number(r.occupied_beds || 0);
        return {
          ...r,
          available_beds: Math.max(0, totalBeds - occupied),
          occupancy_rate: totalBeds > 0 ? Number(((occupied / totalBeds) * 100).toFixed(1)) : 0,
        };
      });

      res.json({ blocks: rows });
    } catch (err) {
      sendDbError(res, err, 'Failed to load blocks.');
    }
  });

  app.get('/api/blocks/:id', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const blockId = Number(req.params.id);
      if (!canAccessBlock(req.user!, blockId)) {
        res.status(403).json({ error: 'Access denied: you are not assigned to this dormitory block.' });
        return;
      }

      const block = queryOne(
        `SELECT b.*, bt.template_code, bt.name AS template_name, bt.dorms_per_floor,
                bt.toilets_per_floor, bt.fridges_per_floor, bt.showers_per_floor,
                bt.beds_per_dorm, bt.lockers_per_dorm, bt.sockets_per_dorm, bt.tables_per_dorm
         FROM blocks b
         JOIN block_templates bt ON bt.id = b.template_id
         WHERE b.id = ?`,
        [blockId]
      );
      if (!block) {
        res.status(404).json({ error: 'Block not found.' });
        return;
      }

      const floors = queryAll(`SELECT * FROM floors WHERE block_id = ? ORDER BY floor_number ASC`, [blockId]);
      const floorDetails = floors.map((f) => {
        const fid = Number(f.id);
        const rooms = queryAll(
          `SELECT r.id, r.room_number, r.capacity,
                  COUNT(DISTINCT CASE WHEN s.status = 'Active' THEN s.id END) AS occupied,
                  (SELECT SUM(ri.damaged_quantity + ri.missing_quantity) FROM room_inventory ri WHERE ri.room_id = r.id) AS property_issues
           FROM rooms r
           LEFT JOIN students s ON s.room_id = r.id
           WHERE r.floor_id = ? AND r.room_type = 'dorm'
           GROUP BY r.id
           ORDER BY CAST(SUBSTR(r.room_number, 6) AS INTEGER) ASC, r.room_number ASC`,
          [fid]
        );
        const facilities = queryAll(
          `SELECT * FROM facilities WHERE block_id = ? AND floor_id = ? ORDER BY facility_type ASC`,
          [blockId, fid]
        );
        const issueCount = queryOne<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM facility_issues WHERE block_id = ? AND floor_id = ? AND status IN ('Open', 'In Progress')`,
          [blockId, fid]
        )?.cnt || 0;
        return { ...f, rooms, facilities, issue_count: issueCount };
      });

      const specialRooms = queryAll(
        `SELECT r.id, r.room_number, r.room_type, f.working_count, f.damaged_count, f.notes
         FROM rooms r
         LEFT JOIN facilities f ON f.block_id = r.block_id AND f.facility_type = (CASE WHEN r.room_type = 'store' THEN 'store_room' ELSE 'proctor_office' END)
         WHERE r.block_id = ? AND r.room_type IN ('store', 'proctor_office')`,
        [blockId]
      );

      const assignedProctors = queryAll(
        `SELECT p.id, p.staff_code, u.full_name, u.email, u.phone, u.last_login_at, bpa.assigned_at
         FROM block_proctor_assignments bpa
         JOIN proctors p ON p.id = bpa.proctor_id
         JOIN users u ON u.id = p.user_id
         WHERE bpa.block_id = ? AND bpa.is_active = 1
         ORDER BY p.staff_code ASC`,
        [blockId]
      );

      const occupiedBeds = queryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM students WHERE block_id = ? AND status = 'Active' AND bed_id IS NOT NULL`,
        [blockId]
      )?.cnt || 0;

      res.json({
        block: {
          ...block,
          occupied_beds: occupiedBeds,
          available_beds: Math.max(0, Number(block.total_beds) - occupiedBeds),
          occupancy_rate: Number(((occupiedBeds / Number(block.total_beds)) * 100).toFixed(1)),
        },
        floors: floorDetails,
        specialRooms,
        assignedProctors,
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to load block details.');
    }
  });

  app.get('/api/blocks/:id/available-beds', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const blockId = Number(req.params.id);
      if (!canAccessBlock(req.user!, blockId)) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      const beds = queryAll(
        `SELECT bd.id AS bed_id, bd.bed_number, r.id AS room_id, r.room_number, f.id AS floor_id, f.floor_number
         FROM beds bd
         JOIN rooms r ON r.id = bd.room_id
         JOIN floors f ON f.id = r.floor_id
         LEFT JOIN students s ON s.bed_id = bd.id AND s.status = 'Active'
         WHERE r.block_id = ? AND r.room_type = 'dorm' AND s.id IS NULL AND bd.status = 'available'
         ORDER BY f.floor_number ASC, CAST(SUBSTR(r.room_number, 6) AS INTEGER) ASC, bd.bed_number ASC
         LIMIT 250`,
        [blockId]
      );
      res.json({ beds });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // STUDENT MANAGEMENT & SEARCH
  // =========================================================
  app.get('/api/students', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const gender = typeof req.query.gender === 'string' ? req.query.gender : '';
      const college = typeof req.query.college === 'string' ? req.query.college : '';
      const department = typeof req.query.department === 'string' ? req.query.department : '';
      const admission = typeof req.query.admission_status === 'string' ? req.query.admission_status : '';
      const entryYear = req.query.entry_year ? Number(req.query.entry_year) : null;
      const blockId = req.query.block_id ? Number(req.query.block_id) : null;
      const warningOnly = req.query.warning_status === 'Warning';

      const where: string[] = [];
      const params: Array<string | number> = [];

      const scoped = getScopeBlockIds(req.user, blockId);
      if (scoped !== null) {
        if (scoped.length === 0) {
          res.json({ students: [], filters: { colleges: [], departments: [], batches: [] } });
          return;
        }
        where.push(`s.block_id IN (${placeholders(scoped.length)})`);
        params.push(...scoped);
      }

      if (search) {
        where.push(`(LOWER(s.student_id) LIKE ? OR LOWER(s.normalized_student_id) LIKE ? OR LOWER(s.full_name) LIKE ?)`);
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
      }
      if (gender === 'Female' || gender === 'Male') {
        where.push(`s.gender = ?`);
        params.push(gender);
      }
      if (college) {
        where.push(`s.college = ?`);
        params.push(college);
      }
      if (department) {
        where.push(`s.department = ?`);
        params.push(department);
      }
      if (admission) {
        where.push(`s.admission_status = ?`);
        params.push(admission);
      }
      if (entryYear && Number.isInteger(entryYear)) {
        where.push(`s.entry_year = ?`);
        params.push(entryYear);
      }
      if (warningOnly) {
        where.push(`EXISTS (SELECT 1 FROM student_warnings sw WHERE sw.student_id = s.id AND sw.status IN ('Active', 'Notice Issued'))`);
      }

      const students = queryAll(
        `SELECT
          s.id, s.student_id, s.normalized_student_id, s.entry_year, s.full_name, s.gender, s.college, s.department, s.program,
          s.admission_status, s.status, s.registered_at, s.block_id, s.floor_id, s.room_id, s.bed_id,
          b.block_code, f.floor_number, r.room_number, bd.bed_number,
          u.is_activated, u.activated_at,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.student_id = s.id AND ar.status = 'Absent') AS total_absent,
          (SELECT COUNT(*) FROM attendance_records ar WHERE ar.student_id = s.id AND ar.status = 'Present') AS total_present,
          (SELECT sw.status FROM student_warnings sw WHERE sw.student_id = s.id AND sw.status IN ('Active', 'Notice Issued') ORDER BY sw.id DESC LIMIT 1) AS warning_status,
          (SELECT COUNT(*) FROM student_service_access ssa WHERE ssa.student_id = s.id AND ssa.service_status = 'ACTIVE') AS service_active_count,
          (SELECT COUNT(*) FROM student_service_access ssa WHERE ssa.student_id = s.id AND ssa.service_status IN ('RESTRICTED', 'REVOKED')) AS service_restricted_count,
          (SELECT COUNT(*) FROM student_service_access ssa WHERE ssa.student_id = s.id) AS service_total_count
         FROM students s
         LEFT JOIN users u ON u.id = s.user_id
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN floors f ON f.id = s.floor_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN beds bd ON bd.id = s.bed_id
         ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY s.entry_year DESC, s.normalized_student_id ASC
         LIMIT 500`,
        params
      );

      const colleges = queryAll<{ college: string }>(`SELECT DISTINCT college FROM students ORDER BY college ASC`).map((c) => c.college);
      const departments = queryAll<{ department: string }>(`SELECT DISTINCT department FROM students ORDER BY department ASC`).map((d) => d.department);
      const batches = queryAll<{ entry_year: number }>(`SELECT DISTINCT entry_year FROM students ORDER BY entry_year DESC`).map((b) => Number(b.entry_year));

      res.json({ students, filters: { colleges, departments, batches } });
    } catch (err) {
      sendDbError(res, err, 'Failed to fetch students.');
    }
  });

  app.get('/api/students/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const student = queryOne<Record<string, unknown>>(
        `SELECT s.*, u.email, u.phone, b.block_code, b.name AS block_name, f.floor_number, r.room_number, bd.bed_number
         FROM students s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN floors f ON f.id = s.floor_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN beds bd ON bd.id = s.bed_id
         WHERE s.id = ?`,
        [id]
      );
      if (!student) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }
      if (req.user!.role === 'student' && req.user!.student_db_id !== id) {
        res.status(403).json({ error: 'Students may only access their own record.' });
        return;
      }
      if (req.user!.role === 'proctor' && (!student.block_id || !canAccessBlock(req.user!, Number(student.block_id)))) {
        res.status(403).json({ error: 'Access denied to student outside assigned blocks.' });
        return;
      }

      const attendance = queryAll(
        `SELECT attendance_date, session, status, remark, recorded_at FROM attendance_records WHERE student_id = ? ORDER BY attendance_date DESC`,
        [id]
      );
      const roomHistory = queryAll(
        `SELECT h.id, h.reason, h.changed_at,
                fb.block_code AS from_block, fr.room_number AS from_room, fbd.bed_number AS from_bed,
                tb.block_code AS to_block, tr.room_number AS to_room, tbd.bed_number AS to_bed,
                u.login_id AS changed_by_id
         FROM student_room_history h
         LEFT JOIN blocks fb ON fb.id = h.from_block_id
         LEFT JOIN rooms fr ON fr.id = h.from_room_id
         LEFT JOIN beds fbd ON fbd.id = h.from_bed_id
         LEFT JOIN blocks tb ON tb.id = h.to_block_id
         LEFT JOIN rooms tr ON tr.id = h.to_room_id
         LEFT JOIN beds tbd ON tbd.id = h.to_bed_id
         LEFT JOIN users u ON u.id = h.changed_by
         WHERE h.student_id = ?
         ORDER BY h.id DESC`,
        [id]
      );
      const warnings = queryAll(`SELECT * FROM student_warnings WHERE student_id = ? ORDER BY id DESC`, [id]);
      const services = getStudentServices(id);
      const serviceSummary = getStudentServiceSummary(id);

      res.json({ student, metrics: computeAbsenceMetrics(id), attendance, roomHistory, warnings, services, serviceSummary });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.post('/api/students', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const {
        student_id,
        full_name,
        gender,
        college,
        department,
        program = 'BSc/BA Degree',
        admission_status = 'Regular',
        block_id,
        bed_id,
        password,
      } = req.body || {};

      if (!student_id || !full_name || !gender || !college || !department) {
        res.status(400).json({ error: 'Student ID, Full Name, Gender, College, and Department are required.' });
        return;
      }
      if (gender !== 'Female' && gender !== 'Male') {
        res.status(400).json({ error: 'Gender must be Female or Male.' });
        return;
      }

      const idCheck = validateActiveBatchStudentId(String(student_id));
      if (!idCheck.ok) {
        res.status(400).json({ error: idCheck.message, code: idCheck.code });
        return;
      }
      const parsedId = idCheck.data;

      const existing = queryOne(`SELECT id FROM students WHERE normalized_student_id = ? OR UPPER(student_id) = ?`, [
        parsedId.normalizedId,
        parsedId.displayId,
      ]);
      if (existing) {
        res.status(409).json({
          error: 'This Student ID is already registered in the system.',
        });
        return;
      }

      let resolvedBlockId: number | null = null;
      let resolvedFloorId: number | null = null;
      let resolvedRoomId: number | null = null;
      let resolvedBedId: number | null = null;

      if (block_id) {
        const blk = queryOne<{ id: number; block_number: number; block_code: string }>(
          `SELECT id, block_number, block_code FROM blocks WHERE id = ?`,
          [Number(block_id)]
        );
        if (!blk) {
          res.status(400).json({ error: 'Selected block not found.' });
          return;
        }
        const gErr = validateGenderBlock(gender, blk.block_number);
        if (gErr) {
          res.status(400).json({ error: gErr });
          return;
        }
        resolvedBlockId = blk.id;
      }

      if (bed_id) {
        const bedInfo = queryOne<{ id: number; room_id: number; floor_id: number; block_id: number; block_number: number; status: string }>(
          `SELECT bd.id, r.id AS room_id, r.floor_id, r.block_id, b.block_number, bd.status
           FROM beds bd
           JOIN rooms r ON r.id = bd.room_id
           JOIN blocks b ON b.id = r.block_id
           WHERE bd.id = ? AND r.room_type = 'dorm'`,
          [Number(bed_id)]
        );
        if (!bedInfo) {
          res.status(400).json({ error: 'Selected bed not found.' });
          return;
        }
        const gErr = validateGenderBlock(gender, bedInfo.block_number);
        if (gErr) {
          res.status(400).json({ error: gErr });
          return;
        }
        const occupant = queryOne(`SELECT id FROM students WHERE bed_id = ? AND status = 'Active'`, [bedInfo.id]);
        if (occupant) {
          res.status(409).json({ error: 'Selected bed is already occupied by another active student.' });
          return;
        }
        const roomCount = queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM students WHERE room_id = ? AND status = 'Active'`, [bedInfo.room_id])?.cnt || 0;
        if (roomCount >= 6) {
          res.status(409).json({ error: 'Selected dorm room has reached maximum capacity (6 students).' });
          return;
        }
        resolvedBlockId = bedInfo.block_id;
        resolvedFloorId = bedInfo.floor_id;
        resolvedRoomId = bedInfo.room_id;
        resolvedBedId = bedInfo.id;
      }

      const now = new Date().toISOString();
      const hasManualPwd = typeof password === 'string' && password.length >= 8;
      const pwdHash = hasManualPwd ? hashPassword(password) : hashPassword(crypto.randomBytes(24).toString('hex'));

      const newId = withTransaction(() => {
        const uRes = execute(
          `INSERT INTO users (login_id, password_hash, role_id, full_name, email, status, is_registered, is_active, is_activated, approval_status, must_change_password, created_at, updated_at)
           VALUES (?, ?, 3, ?, ?, 'Active', ?, 1, ?, ?, ?, ?, ?)`,
          [
            parsedId.displayId,
            pwdHash,
            String(full_name).trim(),
            `${parsedId.normalizedId.toLowerCase()}@student.su.edu.et`,
            hasManualPwd ? 1 : 0,
            hasManualPwd ? 1 : 0,
            hasManualPwd ? 'APPROVED' : 'PENDING',
            hasManualPwd ? 1 : 0,
            now,
            now,
          ]
        );
        const sRes = execute(
          `INSERT INTO students (user_id, student_id, normalized_student_id, entry_year, full_name, gender, college, department, program, admission_status, block_id, floor_id, room_id, bed_id, status, registered_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?)`,
          [
            uRes.lastInsertRowid,
            parsedId.displayId,
            parsedId.normalizedId,
            parsedId.entryYear,
            String(full_name).trim(),
            gender,
            String(college).trim(),
            String(department).trim(),
            String(program).trim(),
            String(admission_status).trim(),
            resolvedBlockId,
            resolvedFloorId,
            resolvedRoomId,
            resolvedBedId,
            getTodayDate(),
            now,
          ]
        );
        if (resolvedBedId) {
          const blkRow = queryOne<{ block_code: string }>(`SELECT block_code FROM blocks WHERE id = ?`, [resolvedBlockId]);
          const rmRow = queryOne<{ room_number: string }>(`SELECT room_number FROM rooms WHERE id = ?`, [resolvedRoomId]);
          const bdRow = queryOne<{ bed_number: number }>(`SELECT bed_number FROM beds WHERE id = ?`, [resolvedBedId]);
          const bedKey = blkRow && rmRow && bdRow ? `${blkRow.block_code}:${rmRow.room_number}:${bdRow.bed_number}` : null;
          execute(`UPDATE beds SET status = 'occupied' WHERE id = ?`, [resolvedBedId]);
          execute(
            `INSERT INTO bed_assignments
               (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number, assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
            [sRes.lastInsertRowid, resolvedBlockId, resolvedFloorId, resolvedRoomId, rmRow?.room_number || '', resolvedBedId, bdRow?.bed_number || 1, req.user!.id, now, bedKey, sRes.lastInsertRowid]
          );
          execute(
            `INSERT INTO student_room_history (student_id, to_block_id, to_room_id, to_bed_id, changed_by, reason, changed_at)
             VALUES (?, ?, ?, ?, ?, 'Initial registration', ?)`,
            [sRes.lastInsertRowid, resolvedBlockId, resolvedRoomId, resolvedBedId, req.user!.id, now]
          );
        }
        upsertStudentRegistry({
          student_id: parsedId.displayId,
          normalized_student_id: parsedId.normalizedId,
          entry_year: parsedId.entryYear,
          full_name: String(full_name).trim(),
          gender,
          college: String(college).trim(),
          department: String(department).trim(),
          program: String(program).trim(),
          admission_status: String(admission_status).trim(),
          source: 'ADMIN_REGISTRATION',
          adminUserId: req.user!.id,
        });
        ensureDefaultStudentServices(sRes.lastInsertRowid, req.user!.id, {
          status: 'ACTIVE',
          reason: 'Provisioned automatically on Admin student registration.',
          logAction: 'SERVICE_PROVISIONED_ADMIN_REG',
        });
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_CREATED',
          entityType: 'student',
          entityId: parsedId.normalizedId,
          ipAddress: getClientIp(req),
          description: `Registered student ${parsedId.displayId} (Normalized: ${parsedId.normalizedId}, Entry Year: ${parsedId.entryYear} E.C., ${full_name}, ${gender}).`,
        });
        return sRes.lastInsertRowid;
      });

      res.status(201).json({
        id: newId,
        student_id: parsedId.displayId,
        normalized_student_id: parsedId.normalizedId,
        entry_year: parsedId.entryYear,
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to register student.');
    }
  });

  app.post('/api/students/:id/reset-password', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const stu = queryOne<{ id: number; user_id: number; student_id: string; normalized_student_id: string }>(
        `SELECT id, user_id, student_id, normalized_student_id FROM students WHERE id = ?`,
        [id]
      );
      if (!stu) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }
      const newPassword =
        typeof req.body?.new_password === 'string' && req.body.new_password.length >= 8
          ? req.body.new_password
          : process.env.DAPMS_DEFAULT_PASSWORD || 'Samara@2026';
      if (req.body?.new_password && (typeof req.body.new_password !== 'string' || req.body.new_password.length < 8)) {
        res.status(400).json({ error: 'Password must be at least 8 characters long.' });
        return;
      }
      const now = new Date().toISOString();
      execute(
        `UPDATE users
         SET password_hash = ?, is_registered = 1, is_active = 1, is_activated = 1,
             approval_status = 'APPROVED', approved_by = ?, approved_at = ?,
             must_change_password = 1, updated_at = ?
         WHERE id = ?`,
        [hashPassword(newPassword), req.user!.id, now, now, stu.user_id]
      );
      revokeAllUserSessions(stu.user_id);
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'STUDENT_PASSWORD_RESET',
        entityType: 'student',
        entityId: stu.normalized_student_id,
        ipAddress: getClientIp(req),
        description: `Admin reset password for student ${stu.student_id} (forced change required on next login).`,
      });
      res.json({ ok: true, student_id: stu.student_id });
    } catch (err) {
      sendDbError(res, err, 'Failed to reset student password.');
    }
  });

  app.put('/api/students/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const current = queryOne<{
        id: number;
        user_id: number;
        student_id: string;
        gender: string;
        block_id: number | null;
        floor_id: number | null;
        room_id: number | null;
        bed_id: number | null;
      }>(`SELECT * FROM students WHERE id = ?`, [id]);
      if (!current) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }

      const { full_name, college, department, program, admission_status, status, bed_id, transfer_reason } = req.body || {};
      const now = new Date().toISOString();

      withTransaction(() => {
        let newBlockId = current.block_id;
        let newFloorId = current.floor_id;
        let newRoomId = current.room_id;
        let newBedId = current.bed_id;

        if (bed_id !== undefined && Number(bed_id) !== current.bed_id) {
          if (bed_id === null || bed_id === '') {
            if (current.bed_id) {
              execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [current.bed_id]);
              execute(
                `UPDATE bed_assignments SET assignment_status = 'RELEASED', released_at = ?, active_bed_key = NULL, active_student_key = NULL WHERE student_id = ? AND assignment_status = 'ACTIVE'`,
                [now, id]
              );
            }
            newBedId = null;
            newRoomId = null;
            newFloorId = null;
            newBlockId = null;
          } else {
            const bedInfo = queryOne<{ id: number; bed_number: number; room_id: number; room_number: string; floor_id: number; block_id: number; block_code: string; block_number: number }>(
              `SELECT bd.id, bd.bed_number, r.id AS room_id, r.room_number, r.floor_id, r.block_id, b.block_code, b.block_number
               FROM beds bd
               JOIN rooms r ON r.id = bd.room_id
               JOIN blocks b ON b.id = r.block_id
               WHERE bd.id = ? AND r.room_type = 'dorm'`,
              [Number(bed_id)]
            );
            if (!bedInfo) throw new Error('BAD_BED:Target bed not found.');
            const gErr = validateGenderBlock(current.gender, bedInfo.block_number);
            if (gErr) throw new Error(`BAD_GENDER:${gErr}`);
            const occupant = queryOne(`SELECT id FROM students WHERE bed_id = ? AND status = 'Active' AND id != ?`, [bedInfo.id, id]);
            if (occupant) throw new Error('BAD_BED:Target bed is already assigned to another active student.');
            const roomCount = queryOne<{ cnt: number }>(
              `SELECT COUNT(*) AS cnt FROM students WHERE room_id = ? AND status = 'Active' AND id != ?`,
              [bedInfo.room_id, id]
            )?.cnt || 0;
            if (roomCount >= 6) throw new Error('BAD_BED:Target dorm room has reached maximum capacity of 6 students.');

            if (current.bed_id) {
              execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [current.bed_id]);
              execute(
                `UPDATE bed_assignments SET assignment_status = 'TRANSFERRED', released_at = ?, active_bed_key = NULL, active_student_key = NULL WHERE student_id = ? AND assignment_status = 'ACTIVE'`,
                [now, id]
              );
            }
            execute(`UPDATE beds SET status = 'occupied' WHERE id = ?`, [bedInfo.id]);
            const bedKey = `${bedInfo.block_code}:${bedInfo.room_number}:${bedInfo.bed_number}`;
            execute(
              `INSERT INTO bed_assignments
                 (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number, assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
              [id, bedInfo.block_id, bedInfo.floor_id, bedInfo.room_id, bedInfo.room_number, bedInfo.id, bedInfo.bed_number, req.user!.id, now, bedKey, id]
            );
            newBlockId = bedInfo.block_id;
            newFloorId = bedInfo.floor_id;
            newRoomId = bedInfo.room_id;
            newBedId = bedInfo.id;

            execute(
              `INSERT INTO student_room_history (student_id, from_block_id, from_room_id, from_bed_id, to_block_id, to_room_id, to_bed_id, changed_by, reason, changed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [id, current.block_id, current.room_id, current.bed_id, newBlockId, newRoomId, newBedId, req.user!.id, transfer_reason || 'Administrative room transfer', now]
            );
          }
        }
        // Release active bed, restrict services & revoke sessions when deactivating a student via legacy PUT
        if (status && status !== 'Active') {
          if (newBedId) {
            execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [newBedId]);
            execute(
              `UPDATE bed_assignments SET assignment_status = 'RELEASED', released_at = ?, active_bed_key = NULL, active_student_key = NULL WHERE student_id = ? AND assignment_status = 'ACTIVE'`,
              [now, id]
            );
            newBedId = null;
            newRoomId = null;
            newFloorId = null;
            newBlockId = null;
          }
          restrictAllServicesForStudent(id, req.user!.id, `Student status changed to ${status}.`);
          revokeAllUserSessions(current.user_id);
        }

        execute(
          `UPDATE students
           SET full_name = COALESCE(?, full_name),
               college = COALESCE(?, college),
               department = COALESCE(?, department),
               program = COALESCE(?, program),
               admission_status = COALESCE(?, admission_status),
               status = COALESCE(?, status),
               block_id = ?, floor_id = ?, room_id = ?, bed_id = ?
           WHERE id = ?`,
          [full_name || null, college || null, department || null, program || null, admission_status || null, status || null, newBlockId, newFloorId, newRoomId, newBedId, id]
        );
        if (full_name || status) {
          execute(
            `UPDATE users SET full_name = COALESCE(?, full_name), status = COALESCE(?, status), updated_at = ? WHERE id = ?`,
            [full_name || null, status || null, now, current.user_id]
          );
        }
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: newBedId !== current.bed_id ? 'STUDENT_TRANSFERRED' : 'STUDENT_UPDATED',
          entityType: 'student',
          entityId: current.student_id,
          ipAddress: getClientIp(req),
          description: newBedId !== current.bed_id
            ? `Transferred ${current.student_id}: ${transfer_reason || 'Administrative transfer'}.`
            : `Updated student record ${current.student_id}.`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      const m = err instanceof Error ? err.message : '';
      if (m.startsWith('BAD_GENDER:') || m.startsWith('BAD_BED:')) {
        res.status(400).json({ error: m.slice(m.indexOf(':') + 1) });
        return;
      }
      sendDbError(res, err, 'Failed to update student.');
    }
  });

  // =========================================================
  // CSV BULK STUDENT IMPORT (PREVIEW + ATOMIC COMMIT)
  // =========================================================
  function validateImportRows(csvText: string) {
    const matrix = parseCsv(csvText);
    if (matrix.length < 2) {
      return { error: 'CSV must include a header row and at least one student row.', rows: [] };
    }
    const headers = matrix[0].map((h) => h.toLowerCase().replace(/\s+/g, '_'));
    const required = ['student_id', 'full_name', 'gender', 'college', 'department', 'block_code', 'room_number', 'bed_number'];
    const missing = required.filter((col) => !headers.includes(col));
    if (missing.length > 0) {
      return { error: `Missing required CSV column(s): ${missing.join(', ')}`, rows: [] };
    }

    const idx = (col: string) => headers.indexOf(col);
    const seenStudentIds = new Set<string>();
    const seenBedKeys = new Set<string>();
    const preview: Array<{
      rowNumber: number;
      student_id: string;
      normalized_student_id: string;
      entry_year: number | null;
      full_name: string;
      gender: string;
      college: string;
      department: string;
      admission_status: string;
      block_code: string;
      room_number: string;
      bed_number: number;
      valid: boolean;
      errors: string[];
    }> = [];

    for (let i = 1; i < matrix.length; i++) {
      const line = matrix[i];
      const errors: string[] = [];
      const rawStudentId = (line[idx('student_id')] || '').trim();
      const parsedId = rawStudentId ? parseStudentId(rawStudentId) : null;
      const student_id = parsedId ? parsedId.displayId : rawStudentId;
      const normalized_student_id = parsedId ? parsedId.normalizedId : '';
      const entry_year = parsedId ? parsedId.entryYear : null;
      const full_name = (line[idx('full_name')] || '').trim();
      const genderRaw = (line[idx('gender')] || '').trim();
      const gender = genderRaw.toLowerCase() === 'female' ? 'Female' : genderRaw.toLowerCase() === 'male' ? 'Male' : genderRaw;
      const college = (line[idx('college')] || '').trim();
      const department = (line[idx('department')] || '').trim();
      const admission_status = headers.includes('admission_status') ? (line[idx('admission_status')] || 'Regular').trim() : 'Regular';
      const block_code = (line[idx('block_code')] || '').trim().toUpperCase();
      const rawRoom = (line[idx('room_number')] || '').trim();
      const room_number = /^\d+$/.test(rawRoom)
        ? `Dorm ${Number(rawRoom)}`
        : /^dorm\s+\d+$/i.test(rawRoom)
          ? `Dorm ${Number(rawRoom.replace(/\D+/g, ''))}`
          : rawRoom;
      const bed_number = Number(line[idx('bed_number')] || 0);

      if (!rawStudentId) {
        errors.push('Student ID is required.');
      } else {
        const idCheck = validateActiveBatchStudentId(rawStudentId);
        if (!idCheck.ok) errors.push(idCheck.message);
      }
      if (!full_name) errors.push('Full name is required.');
      if (gender !== 'Female' && gender !== 'Male') errors.push('Gender must be Female or Male.');
      if (!college) errors.push('College is required.');
      if (!department) errors.push('Department is required.');

      if (parsedId) {
        if (seenStudentIds.has(parsedId.normalizedId)) {
          errors.push(`Duplicate normalized Student ID in file: ${rawStudentId} (${parsedId.normalizedId})`);
        }
        seenStudentIds.add(parsedId.normalizedId);
        const dup = queryOne(`SELECT id FROM students WHERE normalized_student_id = ?`, [parsedId.normalizedId]);
        if (dup) errors.push(`Student ID already exists in database: ${rawStudentId} (matches ${parsedId.normalizedId})`);
      }

      const blk = block_code
        ? queryOne<{ id: number; block_number: number }>(`SELECT id, block_number FROM blocks WHERE UPPER(block_code) = ?`, [block_code])
        : null;
      if (!blk) {
        errors.push(`Invalid block code: ${block_code || '(empty)'}`);
      } else {
        if (gender === 'Female' || gender === 'Male') {
          const gErr = validateGenderBlock(gender, blk.block_number);
          if (gErr) errors.push(gErr);
        }
        const rm = queryOne<{ id: number; floor_id: number }>(
          `SELECT id, floor_id FROM rooms WHERE block_id = ? AND room_number = ? AND room_type = 'dorm'`,
          [blk.id, room_number]
        );
        if (!rm) {
          errors.push(`Dorm room ${room_number} does not exist in ${block_code}.`);
        } else {
          if (!Number.isInteger(bed_number) || bed_number < 1 || bed_number > 6) {
            errors.push(`Bed number must be between 1 and 6.`);
          } else {
            const bedKey = `${block_code}-${room_number}-${bed_number}`;
            if (seenBedKeys.has(bedKey)) errors.push(`Duplicate bed assignment in CSV: ${bedKey}`);
            seenBedKeys.add(bedKey);
            const bd = queryOne<{ id: number }>(`SELECT id FROM beds WHERE room_id = ? AND bed_number = ?`, [rm.id, bed_number]);
            if (!bd) {
              errors.push(`Bed ${bed_number} not found in ${block_code} Room ${room_number}.`);
            } else {
              const occ = queryOne(`SELECT id FROM students WHERE bed_id = ? AND status = 'Active'`, [bd.id]);
              if (occ) errors.push(`Bed ${bed_number} in ${block_code} Room ${room_number} is already occupied.`);
            }
          }
        }
      }

      preview.push({
        rowNumber: i + 1,
        student_id,
        normalized_student_id,
        entry_year,
        full_name,
        gender,
        college,
        department,
        admission_status,
        block_code,
        room_number,
        bed_number,
        valid: errors.length === 0,
        errors,
      });
    }

    return { error: null, rows: preview };
  }

  app.post('/api/students/import/preview', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const csvText = typeof req.body?.csv === 'string' ? req.body.csv : '';
      const result = validateImportRows(csvText);
      if (result.error) {
        res.status(400).json({ error: result.error });
        return;
      }
      const validCount = result.rows.filter((r) => r.valid).length;
      res.json({
        totalRows: result.rows.length,
        validCount,
        errorCount: result.rows.length - validCount,
        rows: result.rows,
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to parse CSV import.');
    }
  });

  app.post('/api/students/import/commit', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const csvText = typeof req.body?.csv === 'string' ? req.body.csv : '';
      const result = validateImportRows(csvText);
      if (result.error) {
        res.status(400).json({ error: result.error });
        return;
      }
      const validRows = result.rows.filter((r) => r.valid);
      if (validRows.length === 0) {
        res.status(400).json({ error: 'No valid rows available to import.' });
        return;
      }

      const now = new Date().toISOString();

      withTransaction(() => {
        for (const r of validRows) {
          const blk = queryOne<{ id: number }>(`SELECT id FROM blocks WHERE UPPER(block_code) = ?`, [r.block_code])!;
          const rm = queryOne<{ id: number; floor_id: number }>(`SELECT id, floor_id FROM rooms WHERE block_id = ? AND room_number = ?`, [blk.id, r.room_number])!;
          const bd = queryOne<{ id: number }>(`SELECT id FROM beds WHERE room_id = ? AND bed_number = ?`, [rm.id, r.bed_number])!;

          // Imported roster students start unregistered until they submit activation request & Admin approves
          const unusableHash = hashPassword(crypto.randomBytes(24).toString('hex'));
          const uRes = execute(
            `INSERT INTO users (login_id, password_hash, role_id, full_name, email, status, is_registered, is_active, is_activated, approval_status, must_change_password, created_at, updated_at)
             VALUES (?, ?, 3, ?, ?, 'Active', 0, 1, 0, 'PENDING', 0, ?, ?)`,
            [r.student_id, unusableHash, r.full_name, `${r.normalized_student_id.toLowerCase()}@student.su.edu.et`, now, now]
          );
          const sRes = execute(
            `INSERT INTO students (user_id, student_id, normalized_student_id, entry_year, full_name, gender, college, department, program, admission_status, block_id, floor_id, room_id, bed_id, status, registered_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'BSc/BA Degree', ?, ?, ?, ?, ?, 'Active', ?, ?)`,
            [uRes.lastInsertRowid, r.student_id, r.normalized_student_id, r.entry_year, r.full_name, r.gender, r.college, r.department, r.admission_status, blk.id, rm.floor_id, rm.id, bd.id, getTodayDate(), now]
          );
          execute(`UPDATE beds SET status = 'occupied' WHERE id = ?`, [bd.id]);
          execute(
            `INSERT INTO student_room_history (student_id, to_block_id, to_room_id, to_bed_id, changed_by, reason, changed_at)
             VALUES (?, ?, ?, ?, ?, 'Bulk CSV Import', ?)`,
            [sRes.lastInsertRowid, blk.id, rm.id, bd.id, req.user!.id, now]
          );
          upsertStudentRegistry({
            student_id: r.student_id,
            normalized_student_id: r.normalized_student_id,
            entry_year: r.entry_year!,
            full_name: r.full_name,
            gender: r.gender as 'Female' | 'Male',
            college: r.college,
            department: r.department,
            program: 'BSc/BA Degree',
            admission_status: r.admission_status,
            source: 'BULK_IMPORT',
            adminUserId: req.user!.id,
          });
          ensureDefaultStudentServices(sRes.lastInsertRowid, req.user!.id, {
            status: 'ACTIVE',
            reason: 'Provisioned automatically via bulk CSV import.',
            logAction: 'SERVICE_PROVISIONED_BULK_IMPORT',
          });
        }
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_IMPORT',
          entityType: 'student',
          entityId: `${validRows.length}-rows`,
          ipAddress: getClientIp(req),
          description: `Imported ${validRows.length} student(s) via CSV (${result.rows.length - validRows.length} skipped due to validation errors).`,
        });
      });

      res.json({
        imported: validRows.length,
        skipped: result.rows.length - validRows.length,
        totalRows: result.rows.length,
      });
    } catch (err) {
      sendDbError(res, err, 'CSV import failed and was rolled back.');
    }
  });

  // =========================================================
  // NIGHTLY ATTENDANCE (ONCE PER STUDENT PER CALENDAR DAY)
  // =========================================================
  app.get('/api/attendance', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : getTodayDate();
      const blockId = req.query.block_id ? Number(req.query.block_id) : null;
      const floorId = req.query.floor_id ? Number(req.query.floor_id) : null;
      const roomNumber = typeof req.query.room_number === 'string' ? req.query.room_number.trim() : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const entryYear = req.query.entry_year ? Number(req.query.entry_year) : null;

      const scoped = getScopeBlockIds(req.user, blockId);
      if (scoped !== null && scoped.length === 0) {
        res.status(403).json({ error: 'Access denied to this block.' });
        return;
      }

      // Sync confirmed EXITED Mawcha passes into uncovered nightly attendance rows as Permission
      syncMawchaAttendanceForDate(date, scoped);

      const where: string[] = [`s.status = 'Active'`];
      const params: Array<string | number> = [date];
      if (scoped !== null) {
        where.push(`s.block_id IN (${placeholders(scoped.length)})`);
        params.push(...scoped);
      }
      if (floorId) {
        where.push(`s.floor_id = ?`);
        params.push(floorId);
      }
      if (roomNumber) {
        where.push(`r.room_number = ?`);
        params.push(roomNumber);
      }
      if (entryYear && Number.isInteger(entryYear)) {
        where.push(`s.entry_year = ?`);
        params.push(entryYear);
      }
      if (search) {
        where.push(`(LOWER(s.student_id) LIKE ? OR LOWER(s.normalized_student_id) LIKE ? OR LOWER(s.full_name) LIKE ?)`);
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
      }

      const rows = queryAll(
        `SELECT
          s.id AS student_db_id, s.student_id, s.normalized_student_id, s.entry_year, s.full_name, s.department, s.block_id,
          b.block_code, f.floor_number, r.room_number, bd.bed_number,
          ar.id AS attendance_id, ar.status AS attendance_status, ar.remark, ar.recorded_at, ar.modified_at,
          (SELECT COUNT(*) FROM attendance_records ax WHERE ax.student_id = s.id AND ax.status = 'Absent') AS total_absent,
          (SELECT sw.status FROM student_warnings sw WHERE sw.student_id = s.id AND sw.status IN ('Active', 'Notice Issued') LIMIT 1) AS warning_status
         FROM students s
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN floors f ON f.id = s.floor_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN beds bd ON bd.id = s.bed_id
         LEFT JOIN attendance_records ar ON ar.student_id = s.id AND ar.attendance_date = ?
         WHERE ${where.join(' AND ')}
         ORDER BY b.block_number ASC, r.room_number ASC, bd.bed_number ASC`,
        params
      );

      const submission = blockId
        ? queryOne(
            `SELECT sub.*, u.login_id AS submitted_by_id, u.full_name AS submitted_by_name
             FROM attendance_submissions sub
             JOIN users u ON u.id = sub.submitted_by
             WHERE sub.block_id = ? AND sub.attendance_date = ?`,
            [blockId, date]
          )
        : null;

      res.json({ date, session: 'Nightly', rows, submission });
    } catch (err) {
      sendDbError(res, err, 'Failed to load attendance sheet.');
    }
  });

  app.post('/api/attendance/submit', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const blockId = Number(req.body?.block_id);
      const date = typeof req.body?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date)
        ? req.body.date
        : getTodayDate();
      const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];

      if (!blockId || entries.length === 0) {
        res.status(400).json({ error: 'Block and at least one attendance entry are required.' });
        return;
      }
      if (!canAccessBlock(req.user!, blockId)) {
        res.status(403).json({ error: 'Forbidden: you cannot record attendance for an unassigned block.' });
        return;
      }

      const now = new Date().toISOString();
      let inserted = 0;
      let modified = 0;
      const warningsTriggered: number[] = [];
      let savedGpsStatus = 'unavailable';
      let savedGpsDistanceM: number | null = null;

      withTransaction(() => {
        for (const item of entries) {
          const stuDbId = Number(item.student_db_id);
          const status = String(item.status || '').trim();
          const remark = typeof item.remark === 'string' ? item.remark.trim().slice(0, 300) : '';
          if (!stuDbId || !VALID_ATTENDANCE.has(status)) {
            throw new Error(`INVALID_STATUS:Invalid attendance status "${status}".`);
          }
          const stu = queryOne<{ id: number; block_id: number }>(`SELECT id, block_id FROM students WHERE id = ?`, [stuDbId]);
          if (!stu || stu.block_id !== blockId) {
            throw new Error('INVALID_STUDENT:Student does not belong to the selected block.');
          }

          const existing = queryOne<{ id: number; status: string; remark: string }>(
            `SELECT id, status, remark FROM attendance_records WHERE student_id = ? AND attendance_date = ?`,
            [stuDbId, date]
          );

          if (existing) {
            if (existing.status !== status || existing.remark !== remark) {
              execute(
                `UPDATE attendance_records
                 SET status = ?, remark = ?, modified_by = ?, modified_at = ?
                 WHERE id = ?`,
                [status, remark, req.user!.id, now, existing.id]
              );
              modified++;
            }
          } else {
            execute(
              `INSERT INTO attendance_records (student_id, block_id, attendance_date, session, status, remark, recorded_by, recorded_at)
               VALUES (?, ?, ?, 'Nightly', ?, ?, ?, ?)`,
              [stuDbId, blockId, date, status, remark, req.user!.id, now]
            );
            inserted++;
          }

          const wResult = evaluateStudentWarning(stuDbId);
          if (wResult.flagged && wResult.warningId) {
            warningsTriggered.push(wResult.warningId);
          }
        }

        const totalStudents = queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM students WHERE block_id = ? AND status = 'Active'`, [blockId])?.cnt || 0;
        const blkInfo = queryOne<{ block_code: string; latitude: number | null; longitude: number | null }>(
          `SELECT block_code, latitude, longitude FROM blocks WHERE id = ?`,
          [blockId]
        );
        const blkCode = blkInfo?.block_code || String(blockId);

        // Optional GPS capture & geofence check (never silently discards attendance if unavailable)
        const gpsBody = req.body?.gps;
        let gpsLat: number | null = null;
        let gpsLng: number | null = null;
        let gpsAcc: number | null = null;
        let gpsDist: number | null = null;
        let gpsStatus = 'unavailable';

        if (
          gpsBody &&
          typeof gpsBody.latitude === 'number' &&
          Number.isFinite(gpsBody.latitude) &&
          gpsBody.latitude >= -90 &&
          gpsBody.latitude <= 90 &&
          typeof gpsBody.longitude === 'number' &&
          Number.isFinite(gpsBody.longitude) &&
          gpsBody.longitude >= -180 &&
          gpsBody.longitude <= 180
        ) {
          gpsLat = Number(gpsBody.latitude.toFixed(7));
          gpsLng = Number(gpsBody.longitude.toFixed(7));
          gpsAcc = typeof gpsBody.accuracy === 'number' && Number.isFinite(gpsBody.accuracy) && gpsBody.accuracy >= 0
            ? Number(gpsBody.accuracy.toFixed(1))
            : null;

          const campusCfg = queryOne<{ campus_lat: number; campus_lng: number; geofence_radius_m: number; gps_verification_enabled: number }>(
            `SELECT campus_lat, campus_lng, geofence_radius_m, gps_verification_enabled FROM campus_settings WHERE id = 1`
          );
          const refLat = blkInfo?.latitude ?? campusCfg?.campus_lat ?? null;
          const refLng = blkInfo?.longitude ?? campusCfg?.campus_lng ?? null;
          const radiusM = campusCfg?.geofence_radius_m ?? 500;

          if (refLat !== null && refLng !== null) {
            const R = 6371000;
            const dLat = ((gpsLat - refLat) * Math.PI) / 180;
            const dLng = ((gpsLng - refLng) * Math.PI) / 180;
            const a =
              Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos((refLat * Math.PI) / 180) * Math.cos((gpsLat * Math.PI) / 180) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
            gpsDist = Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));

            if (gpsAcc !== null && gpsAcc > Math.max(radiusM, 250)) {
              gpsStatus = 'inaccurate';
            } else if (gpsDist <= radiusM) {
              gpsStatus = 'verified';
            } else {
              gpsStatus = 'outside_geofence';
            }
          } else {
            gpsStatus = 'captured';
          }
        }
        savedGpsStatus = gpsStatus;
        savedGpsDistanceM = gpsDist;

        const sub = queryOne<{ id: number }>(`SELECT id FROM attendance_submissions WHERE block_id = ? AND attendance_date = ?`, [blockId, date]);
        if (sub) {
          execute(
            `UPDATE attendance_submissions
             SET updated_by = ?, updated_at = ?, total_students = ?,
                 gps_lat = COALESCE(?, gps_lat), gps_lng = COALESCE(?, gps_lng),
                 gps_accuracy = COALESCE(?, gps_accuracy),
                 gps_status = CASE WHEN ? IS NOT NULL THEN ? ELSE gps_status END,
                 gps_distance_m = COALESCE(?, gps_distance_m)
             WHERE id = ?`,
            [req.user!.id, now, totalStudents, gpsLat, gpsLng, gpsAcc, gpsLat, gpsStatus, gpsDist, sub.id]
          );
        } else {
          execute(
            `INSERT INTO attendance_submissions (block_id, attendance_date, submitted_by, submitted_at, updated_at, total_students, gps_lat, gps_lng, gps_accuracy, gps_status, gps_distance_m)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [blockId, date, req.user!.id, now, now, totalStudents, gpsLat, gpsLng, gpsAcc, gpsStatus, gpsDist]
          );
        }

        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: modified > 0 && inserted === 0 ? 'ATTENDANCE_MODIFIED' : 'ATTENDANCE_SUBMITTED',
          entityType: 'attendance',
          entityId: `${blkCode}:${date}`,
          ipAddress: getClientIp(req),
          description: `Nightly attendance saved for ${blkCode} (${date}): ${inserted} recorded, ${modified} updated. GPS status: ${gpsStatus}${gpsDist !== null ? ` (${gpsDist}m)` : ''}.`,
        });
      });

      res.json({
        ok: true,
        inserted,
        modified,
        date,
        warningsActiveCount: new Set(warningsTriggered).size,
        gpsStatus: savedGpsStatus,
        gpsDistanceM: savedGpsDistanceM,
      });
    } catch (err) {
      const m = err instanceof Error ? err.message : '';
      if (m.startsWith('INVALID_STATUS:') || m.startsWith('INVALID_STUDENT:')) {
        res.status(400).json({ error: m.slice(m.indexOf(':') + 1) });
        return;
      }
      sendDbError(res, err, 'Failed to submit nightly attendance.');
    }
  });

  // Admin-only audited attendance correction (preserves original value + mandatory reason)
  app.post('/api/attendance/correct', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const recordId = Number(req.body?.attendance_id);
      const newStatus = typeof req.body?.new_status === 'string' ? req.body.new_status : '';
      const newRemark = typeof req.body?.new_remark === 'string' ? req.body.new_remark.trim().slice(0, 300) : '';
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

      if (!recordId || !VALID_ATTENDANCE.has(newStatus)) {
        res.status(400).json({ error: 'Valid attendance record ID and status are required.' });
        return;
      }
      if (reason.length < 5) {
        res.status(400).json({ error: 'A correction reason (at least 5 characters) is required for the audit trail.' });
        return;
      }

      const rec = queryOne<{
        id: number;
        student_id: number;
        block_id: number;
        attendance_date: string;
        status: string;
        remark: string;
        stu_code: string;
      }>(
        `SELECT ar.id, ar.student_id, ar.block_id, ar.attendance_date, ar.status, ar.remark, s.student_id AS stu_code
         FROM attendance_records ar
         JOIN students s ON s.id = ar.student_id
         WHERE ar.id = ?`,
        [recordId]
      );
      if (!rec) {
        res.status(404).json({ error: 'Attendance record not found.' });
        return;
      }

      const now = new Date().toISOString();
      withTransaction(() => {
        execute(
          `INSERT INTO attendance_corrections
            (attendance_record_id, student_id, block_id, attendance_date, original_status, original_remark, corrected_status, corrected_remark, reason, corrected_by, corrected_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [rec.id, rec.student_id, rec.block_id, rec.attendance_date, rec.status, rec.remark || '', newStatus, newRemark, reason, req.user!.id, now]
        );
        execute(
          `UPDATE attendance_records SET status = ?, remark = ?, modified_by = ?, modified_at = ? WHERE id = ?`,
          [newStatus, newRemark, req.user!.id, now, rec.id]
        );
        evaluateStudentWarning(rec.student_id);
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'ATTENDANCE_CORRECTED',
          entityType: 'attendance',
          entityId: `${rec.stu_code}:${rec.attendance_date}`,
          ipAddress: getClientIp(req),
          description: `Corrected ${rec.stu_code} (${rec.attendance_date}): ${rec.status} → ${newStatus}. Reason: ${reason}`,
        });
      });

      res.json({ ok: true, original_status: rec.status, corrected_status: newStatus });
    } catch (err) {
      sendDbError(res, err, 'Failed to correct attendance record.');
    }
  });

  app.get('/api/attendance/corrections', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
    try {
      const corrections = queryAll(
        `SELECT ac.id, ac.attendance_date, ac.original_status, ac.original_remark, ac.corrected_status, ac.corrected_remark,
                ac.reason, ac.corrected_at, s.student_id, s.full_name, b.block_code, u.login_id AS corrected_by_id, u.full_name AS corrected_by_name
         FROM attendance_corrections ac
         JOIN students s ON s.id = ac.student_id
         JOIN blocks b ON b.id = ac.block_id
         JOIN users u ON u.id = ac.corrected_by
         ORDER BY ac.id DESC
         LIMIT 200`
      );
      res.json({ corrections });
    } catch (err) {
      sendDbError(res, err, 'Failed to load attendance corrections.');
    }
  });

  app.get('/api/attendance/history', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const scoped = getScopeBlockIds(req.user, req.query.block_id ? Number(req.query.block_id) : null);
      if (scoped !== null && scoped.length === 0) {
        res.json({ submissions: [] });
        return;
      }
      const where = scoped !== null ? `WHERE sub.block_id IN (${placeholders(scoped.length)})` : '';
      const rows = queryAll(
        `SELECT sub.id, sub.attendance_date, sub.submitted_at, sub.updated_at, sub.total_students,
                sub.gps_lat, sub.gps_lng, sub.gps_accuracy, sub.gps_status, sub.gps_distance_m,
                b.block_code, b.name AS block_name, u.login_id AS submitted_by_id, u.full_name AS submitted_by_name,
                (SELECT COUNT(*) FROM attendance_records ar WHERE ar.block_id = sub.block_id AND ar.attendance_date = sub.attendance_date AND ar.status = 'Present') AS present_count,
                (SELECT COUNT(*) FROM attendance_records ar WHERE ar.block_id = sub.block_id AND ar.attendance_date = sub.attendance_date AND ar.status = 'Absent') AS absent_count,
                (SELECT COUNT(*) FROM attendance_records ar WHERE ar.block_id = sub.block_id AND ar.attendance_date = sub.attendance_date AND ar.status = 'Permission') AS permission_count,
                (SELECT COUNT(*) FROM attendance_records ar WHERE ar.block_id = sub.block_id AND ar.attendance_date = sub.attendance_date AND ar.status = 'Sick') AS sick_count,
                (SELECT COUNT(*) FROM attendance_records ar WHERE ar.block_id = sub.block_id AND ar.attendance_date = sub.attendance_date AND ar.status = 'Late') AS late_count
         FROM attendance_submissions sub
         JOIN blocks b ON b.id = sub.block_id
         JOIN users u ON u.id = sub.submitted_by
         ${where}
         ORDER BY sub.attendance_date DESC, b.block_number ASC
         LIMIT 100`,
        scoped || []
      );
      res.json({ submissions: rows });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // PROCTOR MANAGEMENT (ADMIN ONLY)
  // =========================================================
  app.get('/api/proctors', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
    try {
      const proctors = queryAll(
        `SELECT p.id, p.staff_code, p.office_room, p.hire_date, p.notes,
                u.id AS user_id, u.login_id, u.full_name, u.email, u.phone, u.status, u.is_activated, u.activated_at, u.last_login_at,
                (SELECT COUNT(*) FROM attendance_submissions sub WHERE sub.submitted_by = u.id) AS submission_count
         FROM proctors p
         JOIN users u ON u.id = p.user_id
         ORDER BY p.staff_code ASC`
      );

      const assignments = queryAll<{ proctor_id: number; block_id: number; block_code: string; gender: string }>(
        `SELECT bpa.proctor_id, b.id AS block_id, b.block_code, b.gender
         FROM block_proctor_assignments bpa
         JOIN blocks b ON b.id = bpa.block_id
         WHERE bpa.is_active = 1
         ORDER BY b.block_number ASC`
      );
      const map = new Map<number, Array<{ id: number; block_code: string; gender: string }>>();
      for (const a of assignments) {
        if (!map.has(a.proctor_id)) map.set(a.proctor_id, []);
        map.get(a.proctor_id)!.push({ id: a.block_id, block_code: a.block_code, gender: a.gender });
      }

      const blocks = queryAll(`SELECT id, block_code, gender FROM blocks ORDER BY block_number ASC`);

      res.json({
        proctors: proctors.map((p) => ({
          ...p,
          assigned_blocks: map.get(Number(p.id)) || [],
        })),
        blocks,
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to load proctors.');
    }
  });

  // Pre-approved Proctor ID Registry (PRC-001..PRC-068) — Admin only
  app.get('/api/proctors/registry', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
    try {
      const registry = queryAll(
        `SELECT pr.id, pr.staff_code, pr.full_name, pr.email, pr.phone, pr.office_room, pr.status, pr.created_at, pr.updated_at,
                u.approval_status, u.is_activated, u.last_login_at
         FROM proctor_registry pr
         LEFT JOIN users u ON UPPER(u.login_id) = UPPER(pr.staff_code)
         ORDER BY pr.staff_code ASC`
      );
      res.json({ registry });
    } catch (err) {
      sendDbError(res, err, 'Failed to load proctor ID registry.');
    }
  });

  app.put('/api/proctors/registry/:staffCode', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const staffCode = String(req.params.staffCode || '').trim().toUpperCase();
      const row = queryOne<{ id: number; status: string }>(
        `SELECT id, status FROM proctor_registry WHERE UPPER(staff_code) = ?`,
        [staffCode]
      );
      if (!row) {
        res.status(404).json({ error: 'Proctor ID not found in pre-approved registry.' });
        return;
      }
      const allowedStatus = new Set(['Pre-Approved', 'Requested', 'Active', 'Inactive']);
      const nextStatus = typeof req.body?.status === 'string' && allowedStatus.has(req.body.status) ? req.body.status : row.status;
      const fullName = typeof req.body?.full_name === 'string' ? req.body.full_name.trim() : undefined;
      const email = typeof req.body?.email === 'string' ? req.body.email.trim() : undefined;
      const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : undefined;
      const officeRoom = typeof req.body?.office_room === 'string' ? req.body.office_room.trim() : undefined;
      const now = new Date().toISOString();

      execute(
        `UPDATE proctor_registry
         SET status = ?,
             full_name = COALESCE(?, full_name),
             email = COALESCE(?, email),
             phone = COALESCE(?, phone),
             office_room = COALESCE(?, office_room),
             updated_at = ?
         WHERE id = ?`,
        [nextStatus, fullName ?? null, email ?? null, phone ?? null, officeRoom ?? null, now, row.id]
      );

      if (nextStatus === 'Inactive') {
        const u = queryOne<{ id: number }>(`SELECT id FROM users WHERE UPPER(login_id) = ?`, [staffCode]);
        if (u) {
          execute(`UPDATE users SET status = 'Inactive', is_active = 0, updated_at = ? WHERE id = ?`, [now, u.id]);
          revokeAllUserSessions(u.id);
        }
      }

      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'PROCTOR_REGISTRY_UPDATED',
        entityType: 'proctor_registry',
        entityId: staffCode,
        ipAddress: getClientIp(req),
        description: `Updated pre-approved proctor registry entry ${staffCode} (status=${nextStatus}).`,
      });
      res.json({ ok: true, staff_code: staffCode, status: nextStatus });
    } catch (err) {
      sendDbError(res, err, 'Failed to update proctor registry entry.');
    }
  });

  // Admin: create single authorized Proctor ID (unactivated until Proctor requests & Admin approves)
  app.post('/api/proctors', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const staffCode = typeof req.body?.staff_code === 'string' ? req.body.staff_code.trim().toUpperCase() : '';
      const fullName = typeof req.body?.full_name === 'string' ? req.body.full_name.trim() : '';
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
      const officeRoom = typeof req.body?.office_room === 'string' ? req.body.office_room.trim() : '';
      const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';
      if (!staffCode || !fullName) {
        res.status(400).json({ error: 'Proctor ID and Full Name are required.' });
        return;
      }
      if (!/^PRC-\d{3}$/.test(staffCode)) {
        res.status(400).json({ error: 'Proctor ID must follow the format PRC-001 through PRC-068.' });
        return;
      }
      const existing = queryOne(`SELECT id FROM users WHERE UPPER(login_id) = ?`, [staffCode]);
      if (existing) {
        res.status(409).json({ error: `Proctor ID ${staffCode} already exists.` });
        return;
      }
      const now = new Date().toISOString();
      const unusableHash = hashPassword(crypto.randomBytes(24).toString('hex'));
      const prcId = withTransaction(() => {
        const uRes = execute(
          `INSERT INTO users (login_id, password_hash, role_id, full_name, email, phone, status, is_registered, is_active, is_activated, approval_status, must_change_password, created_at, updated_at)
           VALUES (?, ?, 2, ?, ?, ?, 'Active', 0, 1, 0, 'PENDING', 0, ?, ?)`,
          [staffCode, unusableHash, fullName, email || `${staffCode.toLowerCase()}@su.edu.et`, phone, now, now]
        );
        const pRes = execute(
          `INSERT INTO proctors (user_id, staff_code, office_room, hire_date, notes) VALUES (?, ?, ?, ?, ?)`,
          [uRes.lastInsertRowid, staffCode, officeRoom, getTodayDate(), notes]
        );
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'PROCTOR_CREATED',
          entityType: 'proctor',
          entityId: staffCode,
          ipAddress: getClientIp(req),
          description: `Admin added authorized proctor ${staffCode} (${fullName}) pending activation.`,
        });
        return pRes.lastInsertRowid;
      });
      res.status(201).json({ ok: true, id: prcId, staff_code: staffCode });
    } catch (err) {
      sendDbError(res, err, 'Failed to create proctor record.');
    }
  });

  // Admin: bulk import authorized Proctor IDs (CSV rows: staff_code,full_name,email,phone,office_room)
  app.post('/api/proctors/import', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const csvText = typeof req.body?.csv === 'string' ? req.body.csv : '';
      const lines = csvText.split(/\r?\n/).map((l: string) => l.trim()).filter(Boolean);
      if (lines.length === 0) {
        res.status(400).json({ error: 'CSV content is empty.' });
        return;
      }
      const startIdx = lines[0].toLowerCase().includes('staff_code') ? 1 : 0;
      let created = 0;
      let skipped = 0;
      const errors: string[] = [];
      const now = new Date().toISOString();

      withTransaction(() => {
        for (let i = startIdx; i < lines.length; i++) {
          const cols = lines[i].split(',').map((c: string) => c.trim());
          const staffCode = (cols[0] || '').toUpperCase();
          const fullName = cols[1] || '';
          const email = (cols[2] || '').toLowerCase();
          const phone = cols[3] || '';
          const officeRoom = cols[4] || '';
          if (!/^PRC-\d{3}$/.test(staffCode) || !fullName) {
            errors.push(`Row ${i + 1}: Invalid Proctor ID "${staffCode}" or missing full name.`);
            continue;
          }
          if (queryOne(`SELECT id FROM users WHERE UPPER(login_id) = ?`, [staffCode])) {
            skipped++;
            continue;
          }
          const uRes = execute(
            `INSERT INTO users (login_id, password_hash, role_id, full_name, email, phone, status, is_registered, is_active, is_activated, approval_status, must_change_password, created_at, updated_at)
             VALUES (?, ?, 2, ?, ?, ?, 'Active', 0, 1, 0, 'PENDING', 0, ?, ?)`,
            [staffCode, hashPassword(crypto.randomBytes(24).toString('hex')), fullName, email || `${staffCode.toLowerCase()}@su.edu.et`, phone, now, now]
          );
          execute(
            `INSERT INTO proctors (user_id, staff_code, office_room, hire_date, notes) VALUES (?, ?, ?, ?, 'Authorized proctor registry import')`,
            [uRes.lastInsertRowid, staffCode, officeRoom, getTodayDate()]
          );
          created++;
        }
        if (created > 0) {
          logAudit({
            userId: req.user!.id,
            loginId: req.user!.login_id,
            action: 'PROCTOR_BULK_IMPORT',
            entityType: 'proctor',
            entityId: `${created}-proctors`,
            ipAddress: getClientIp(req),
            description: `Admin imported ${created} authorized proctor record(s) (${skipped} skipped, ${errors.length} errors).`,
          });
        }
      });
      res.json({ ok: true, created, skipped, errors });
    } catch (err) {
      sendDbError(res, err, 'Failed to import proctors.');
    }
  });

  // Admin: Student & Proctor Account Approval Requests management
  app.get('/api/admin/approvals', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const roleFilter = typeof req.query.role === 'string' ? req.query.role.trim().toLowerCase() : '';
      const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
      const deptFilter = typeof req.query.department === 'string' ? req.query.department.trim().toLowerCase() : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

      const where: string[] = [];
      const params: string[] = [];
      if (roleFilter === 'student' || roleFilter === 'proctor') {
        where.push(`ar.role = ?`);
        params.push(roleFilter);
      }
      if (statusFilter === 'PENDING' || statusFilter === 'APPROVED' || statusFilter === 'REJECTED') {
        where.push(`ar.status = ?`);
        params.push(statusFilter);
      }
      if (deptFilter) {
        where.push(`LOWER(ar.department) LIKE ?`);
        params.push(`%${deptFilter}%`);
      }
      if (search) {
        where.push(`(LOWER(ar.display_identifier) LIKE ? OR LOWER(ar.identifier) LIKE ? OR LOWER(ar.full_name) LIKE ? OR LOWER(ar.department) LIKE ?)`);
        params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
      }

      const rawRequests = queryAll<Record<string, unknown>>(
        `SELECT ar.id, ar.user_id, ar.role, ar.identifier, ar.display_identifier, ar.full_name,
                ar.college, ar.department, ar.program, ar.gender, ar.admission_status, ar.email, ar.status, ar.rejection_reason,
                ar.mismatch_detected, ar.mismatched_fields, ar.submitted_snapshot_json, ar.official_snapshot_json,
                ar.override_used, ar.override_reason, ar.approved_snapshot_json,
                ar.requested_at, ar.reviewed_at, u2.login_id AS reviewed_by_id, u2.full_name AS reviewed_by_name
         FROM account_activation_requests ar
         LEFT JOIN users u2 ON u2.id = ar.reviewed_by
         ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY CASE ar.status WHEN 'PENDING' THEN 0 WHEN 'REJECTED' THEN 1 ELSE 2 END, ar.id DESC
         LIMIT 300`,
        params
      );

      const safeParse = (val: unknown) => {
        if (typeof val !== 'string' || !val.trim()) return null;
        try {
          return JSON.parse(val);
        } catch {
          return null;
        }
      };

      const requests = rawRequests.map((r) => ({
        ...r,
        submitted_snapshot: safeParse(r.submitted_snapshot_json),
        official_snapshot: safeParse(r.official_snapshot_json),
        approved_snapshot: safeParse(r.approved_snapshot_json),
        mismatched_field_list: typeof r.mismatched_fields === 'string' && r.mismatched_fields.trim()
          ? r.mismatched_fields.split(',').filter(Boolean)
          : [],
      }));

      const history = queryAll(
        `SELECT ah.id, ah.request_id, ah.role, ah.identifier, ah.action, ah.reason, ah.acted_at,
                u.login_id AS acted_by_id, u.full_name AS acted_by_name
         FROM approval_history ah
         LEFT JOIN users u ON u.id = ah.acted_by
         ORDER BY ah.id DESC
         LIMIT 200`
      );

      const counts = {
        pendingStudents: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM account_activation_requests WHERE role = 'student' AND status = 'PENDING'`)?.c || 0,
        approvedStudents: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'student' AND u.is_registered = 1 AND u.approval_status = 'APPROVED'`)?.c || 0,
        rejectedRequests: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM account_activation_requests WHERE status = 'REJECTED'`)?.c || 0,
        pendingProctors: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM account_activation_requests WHERE role = 'proctor' AND status = 'PENDING'`)?.c || 0,
        activeProctors: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id WHERE r.name = 'proctor' AND u.is_registered = 1 AND u.status = 'Active'`)?.c || 0,
        inactiveAccounts: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM users WHERE status = 'Inactive' OR is_active = 0`)?.c || 0,
      };

      res.json({ counts, requests, history });
    } catch (err) {
      sendDbError(res, err, 'Failed to load approval requests.');
    }
  });

  app.post('/api/admin/approvals/:id/approve', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const ar = queryOne<{
        id: number;
        user_id: number;
        role: string;
        identifier: string;
        display_identifier: string;
        full_name: string;
        college: string;
        department: string;
        program: string;
        gender: string;
        admission_status: string;
        password_hash: string;
        status: string;
        mismatch_detected: number;
        mismatched_fields: string;
        submitted_snapshot_json: string;
        official_snapshot_json: string;
      }>(`SELECT * FROM account_activation_requests WHERE id = ?`, [id]);
      if (!ar) {
        res.status(404).json({ error: 'Activation request not found.' });
        return;
      }
      if (ar.status !== 'PENDING') {
        res.status(409).json({ error: `This request has already been ${ar.status.toLowerCase()}.` });
        return;
      }

      const overrideConfirmed = req.body?.overrideConfirmed === true;
      const overrideReason = typeof req.body?.overrideReason === 'string' ? req.body.overrideReason.trim().slice(0, 400) : '';
      const hasMismatch = ar.role === 'student' && ar.mismatch_detected === 1;

      if (hasMismatch) {
        if (!overrideConfirmed) {
          res.status(400).json({
            error: 'This request has a flagged roster mismatch. Please confirm the override checkbox before approving.',
          });
          return;
        }
        if (overrideReason.length < 5) {
          res.status(400).json({
            error: 'A clear override reason (at least 5 characters) is mandatory when approving a roster mismatch.',
          });
          return;
        }
      }

      // Override NEVER bypasses Student ID format or active batch (2014–2019 E.C.) rules
      let studentRecord: { id: number; entry_year: number; gender: string; full_name: string; college: string; department: string; program: string; admission_status: string; status: string } | null = null;
      if (ar.role === 'student') {
        const batchCheck = validateActiveBatchStudentId(ar.identifier);
        if (!batchCheck.ok) {
          res.status(400).json({ error: batchCheck.message, code: batchCheck.code });
          return;
        }
        studentRecord = queryOne(
          `SELECT id, entry_year, gender, full_name, college, department, program, admission_status, status
           FROM students WHERE normalized_student_id = ?`,
          [batchCheck.data.normalizedId]
        );
        if (!studentRecord) {
          res.status(404).json({ error: 'Associated student record not found.' });
          return;
        }
        if (studentRecord.status !== 'Active') {
          res.status(400).json({ error: 'Cannot approve activation for an inactive student record.' });
          return;
        }
      }

      const editedFullName = typeof req.body?.edited_full_name === 'string' && req.body.edited_full_name.trim()
        ? req.body.edited_full_name.trim().slice(0, 120)
        : null;
      const editedCollege = typeof req.body?.edited_college === 'string' && req.body.edited_college.trim()
        ? req.body.edited_college.trim().slice(0, 160)
        : null;
      const editedDept = typeof req.body?.edited_department === 'string' && req.body.edited_department.trim()
        ? req.body.edited_department.trim().slice(0, 160)
        : null;
      const editedProgram = typeof req.body?.edited_program === 'string' && req.body.edited_program.trim()
        ? req.body.edited_program.trim().slice(0, 160)
        : null;
      const editedAdmission = typeof req.body?.edited_admission_status === 'string' && req.body.edited_admission_status.trim()
        ? req.body.edited_admission_status.trim().slice(0, 100)
        : null;

      const now = new Date().toISOString();
      let provisionedServices: unknown[] = [];

      withTransaction(() => {
        const finalFullName = studentRecord ? (editedFullName || (hasMismatch ? ar.full_name : studentRecord.full_name)) : ar.full_name;
        const finalCollege = studentRecord ? (editedCollege || (hasMismatch ? ar.college : studentRecord.college)) : ar.college;
        const finalDept = studentRecord ? (editedDept || (hasMismatch ? ar.department : studentRecord.department)) : ar.department;
        const finalProgram = studentRecord ? (editedProgram || (hasMismatch ? ar.program : studentRecord.program)) : ar.program;
        const finalAdmission = studentRecord ? (editedAdmission || (ar.admission_status || studentRecord.admission_status)) : ar.admission_status;

        const approvedSnapshot = studentRecord
          ? {
              student_id: ar.identifier,
              full_name: finalFullName,
              college: finalCollege,
              department: finalDept,
              program: finalProgram,
              gender: studentRecord.gender,
              admission_status: finalAdmission,
              override_used: hasMismatch,
              override_reason: hasMismatch ? overrideReason : '',
            }
          : null;

        execute(
          `UPDATE users
           SET password_hash = ?, full_name = ?, status = 'Active', is_registered = 1, is_active = 1, is_activated = 1,
               approval_status = 'APPROVED', approved_by = ?, approved_at = ?, activated_at = ?,
               must_change_password = 0, updated_at = ?
           WHERE id = ?`,
          [ar.password_hash, finalFullName, req.user!.id, now, now, now, ar.user_id]
        );
        execute(
          `UPDATE account_activation_requests
           SET status = 'APPROVED', rejection_reason = '',
               override_used = ?, override_reason = ?, approved_snapshot_json = ?,
               reviewed_by = ?, reviewed_at = ?, updated_at = ?
           WHERE id = ?`,
          [
            hasMismatch ? 1 : 0,
            hasMismatch ? overrideReason : '',
            approvedSnapshot ? JSON.stringify(approvedSnapshot) : '',
            req.user!.id,
            now,
            now,
            id,
          ]
        );

        if (studentRecord) {
          if (hasMismatch || editedFullName || editedCollege || editedDept || editedProgram || editedAdmission) {
            execute(
              `UPDATE students
               SET full_name = ?, college = ?, department = ?, program = ?, admission_status = ?, updated_at = ?
               WHERE id = ?`,
              [finalFullName, finalCollege, finalDept, finalProgram, finalAdmission, now, studentRecord.id]
            );
            upsertStudentRegistry({
              student_id: ar.display_identifier,
              normalized_student_id: ar.identifier,
              entry_year: studentRecord.entry_year,
              full_name: finalFullName,
              gender: (studentRecord.gender === 'Female' ? 'Female' : 'Male'),
              college: finalCollege,
              department: finalDept,
              program: finalProgram,
              admission_status: finalAdmission,
              source: 'ADMIN_OVERRIDE',
              adminUserId: req.user!.id,
            });
          }

          provisionedServices = ensureDefaultStudentServices(studentRecord.id, req.user!.id, {
            status: 'ACTIVE',
            reason: hasMismatch
              ? `Activated after Admin roster mismatch override. Reason: ${overrideReason}`
              : 'Activated automatically upon Admin approval.',
            logAction: hasMismatch ? 'SERVICE_PROVISIONED_OVERRIDE_APPROVAL' : 'SERVICE_PROVISIONED_SELF_REG_APPROVED',
          });
        }

        if (ar.role === 'proctor') {
          execute(
            `UPDATE proctor_registry SET status = 'Active', updated_at = ? WHERE UPPER(staff_code) = UPPER(?)`,
            [now, ar.identifier]
          );
        }
        execute(
          `INSERT INTO approval_history (request_id, role, identifier, action, reason, acted_by, acted_at)
           VALUES (?, ?, ?, 'APPROVED', ?, ?, ?)`,
          [
            id,
            ar.role,
            ar.identifier,
            hasMismatch ? `Approved with roster mismatch override: ${overrideReason}` : 'Approved by Admin',
            req.user!.id,
            now,
          ]
        );
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: hasMismatch
            ? 'STUDENT_ROSTER_MISMATCH_OVERRIDDEN'
            : ar.role === 'student'
              ? 'STUDENT_APPROVAL_GRANTED'
              : 'PROCTOR_APPROVAL_GRANTED',
          entityType: 'activation_request',
          entityId: ar.display_identifier,
          ipAddress: getClientIp(req),
          description: hasMismatch
            ? `Admin overrode roster mismatch [${ar.mismatched_fields}] for ${ar.display_identifier}. Reason: ${overrideReason}. Original submitted: ${ar.submitted_snapshot_json}. Official: ${ar.official_snapshot_json}. Approved: ${JSON.stringify(approvedSnapshot)}.`
            : `Admin approved ${ar.role} account activation for ${ar.display_identifier}.`,
        });
      });

      res.json({
        ok: true,
        status: 'APPROVED',
        identifier: ar.display_identifier,
        overrideUsed: hasMismatch,
        services: provisionedServices,
      });
    } catch (err) {
      sendDbError(res, err, 'Failed to approve activation request.');
    }
  });

  app.post('/api/admin/approvals/:id/reject', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      if (reason.length < 3) {
        res.status(400).json({ error: 'Please provide a rejection reason (at least 3 characters).' });
        return;
      }
      const ar = queryOne<{ id: number; user_id: number; role: string; identifier: string; display_identifier: string; status: string }>(
        `SELECT id, user_id, role, identifier, display_identifier, status FROM account_activation_requests WHERE id = ?`,
        [id]
      );
      if (!ar) {
        res.status(404).json({ error: 'Activation request not found.' });
        return;
      }
      if (ar.status !== 'PENDING') {
        res.status(409).json({ error: `This request has already been ${ar.status.toLowerCase()}.` });
        return;
      }

      const now = new Date().toISOString();
      withTransaction(() => {
        execute(
          `UPDATE account_activation_requests SET status = 'REJECTED', rejection_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?`,
          [reason.slice(0, 400), req.user!.id, now, now, id]
        );
        execute(
          `UPDATE users SET is_registered = 0, is_activated = 0, approval_status = 'REJECTED', updated_at = ? WHERE id = ?`,
          [now, ar.user_id]
        );
        revokeAllUserSessions(ar.user_id);
        execute(
          `INSERT INTO approval_history (request_id, role, identifier, action, reason, acted_by, acted_at)
           VALUES (?, ?, ?, 'REJECTED', ?, ?, ?)`,
          [id, ar.role, ar.identifier, reason.slice(0, 400), req.user!.id, now]
        );
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: ar.role === 'student' ? 'STUDENT_APPROVAL_REJECTED' : 'PROCTOR_APPROVAL_REJECTED',
          entityType: 'activation_request',
          entityId: ar.display_identifier,
          ipAddress: getClientIp(req),
          description: `Admin rejected ${ar.role} activation request for ${ar.display_identifier}. Reason: ${reason}`,
        });
      });

      res.json({ ok: true, status: 'REJECTED', identifier: ar.display_identifier });
    } catch (err) {
      sendDbError(res, err, 'Failed to reject activation request.');
    }
  });

  app.put('/api/proctors/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const proctorId = Number(req.params.id);
      const prc = queryOne<{ id: number; user_id: number; staff_code: string }>(`SELECT * FROM proctors WHERE id = ?`, [proctorId]);
      if (!prc) {
        res.status(404).json({ error: 'Proctor not found.' });
        return;
      }
      const { full_name, email, phone, status, office_room, notes, new_password } = req.body || {};
      const now = new Date().toISOString();

      withTransaction(() => {
        const isActiveNum = status === 'Inactive' ? 0 : status === 'Active' ? 1 : null;
        execute(
          `UPDATE users SET full_name = COALESCE(?, full_name), email = COALESCE(?, email), phone = COALESCE(?, phone),
                  status = COALESCE(?, status), is_active = COALESCE(?, is_active), updated_at = ? WHERE id = ?`,
          [full_name || null, email ?? null, phone ?? null, status || null, isActiveNum, now, prc.user_id]
        );
        execute(
          `UPDATE proctors SET office_room = COALESCE(?, office_room), notes = COALESCE(?, notes) WHERE id = ?`,
          [office_room ?? null, notes ?? null, proctorId]
        );
        if (typeof new_password === 'string' && new_password.length >= 8) {
          execute(
            `UPDATE users SET password_hash = ?, is_registered = 1, is_activated = 1, approval_status = 'APPROVED', approved_by = ?, approved_at = ?, must_change_password = 1, updated_at = ? WHERE id = ?`,
            [hashPassword(new_password), req.user!.id, now, now, prc.user_id]
          );
          revokeAllUserSessions(prc.user_id);
          logAudit({
            userId: req.user!.id,
            loginId: req.user!.login_id,
            action: 'PROCTOR_PASSWORD_RESET',
            entityType: 'proctor',
            entityId: prc.staff_code,
            ipAddress: getClientIp(req),
            description: `Admin reset password for ${prc.staff_code} (forced change required on next login).`,
          });
        }
        if (status === 'Inactive') revokeAllUserSessions(prc.user_id);
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'PROCTOR_UPDATED',
          entityType: 'proctor',
          entityId: prc.staff_code,
          ipAddress: getClientIp(req),
          description: `Updated proctor profile/status for ${prc.staff_code}.`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.post('/api/proctors/:id/blocks', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const proctorId = Number(req.params.id);
      const prc = queryOne<{ id: number; staff_code: string }>(`SELECT id, staff_code FROM proctors WHERE id = ?`, [proctorId]);
      if (!prc) {
        res.status(404).json({ error: 'Proctor not found.' });
        return;
      }
      const blockIds: number[] = Array.isArray(req.body?.block_ids)
        ? req.body.block_ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n) && n > 0)
        : [];
      const now = new Date().toISOString();

      withTransaction(() => {
        // Deactivate removed assignments (preserving history)
        execute(
          `UPDATE block_proctor_assignments SET is_active = 0, unassigned_at = ? WHERE proctor_id = ? AND is_active = 1`,
          [now, proctorId]
        );
        for (const bid of new Set(blockIds)) {
          execute(
            `INSERT INTO block_proctor_assignments (block_id, proctor_id, assigned_by, is_active, assigned_at)
             VALUES (?, ?, ?, 1, ?)`,
            [bid, proctorId, req.user!.id, now]
          );
        }
        const codes = blockIds.length
          ? queryAll<{ block_code: string }>(`SELECT block_code FROM blocks WHERE id IN (${placeholders(blockIds.length)})`, blockIds).map((b) => b.block_code).join(', ')
          : 'None';
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'PROCTOR_ASSIGNMENT_UPDATED',
          entityType: 'proctor',
          entityId: prc.staff_code,
          ipAddress: getClientIp(req),
          description: `Updated block assignments for ${prc.staff_code} → ${codes}.`,
        });
      });

      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // INVENTORY & FACILITY MAINTENANCE
  // =========================================================
  app.get('/api/inventory', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const blockId = req.query.block_id ? Number(req.query.block_id) : null;
      const damagedOnly = req.query.damaged_only === 'true';
      const roomSearch = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

      const scoped = getScopeBlockIds(req.user, blockId);
      if (scoped !== null && scoped.length === 0) {
        res.json({ summary: [], items: [] });
        return;
      }

      const where: string[] = [];
      const params: Array<string | number> = [];
      if (scoped !== null) {
        where.push(`r.block_id IN (${placeholders(scoped.length)})`);
        params.push(...scoped);
      }
      if (damagedOnly) {
        where.push(`(ri.damaged_quantity > 0 OR ri.missing_quantity > 0)`);
      }
      if (roomSearch) {
        where.push(`(LOWER(b.block_code) LIKE ? OR LOWER(r.room_number) LIKE ?)`);
        params.push(`%${roomSearch}%`, `%${roomSearch}%`);
      }

      const summaryWhere = scoped !== null ? `WHERE r.block_id IN (${placeholders(scoped.length)})` : '';
      const summary = queryAll(
        `SELECT ii.id, ii.code, ii.name,
                SUM(ri.total_quantity) AS total_quantity,
                SUM(ri.good_quantity) AS good_quantity,
                SUM(ri.damaged_quantity) AS damaged_quantity,
                SUM(ri.missing_quantity) AS missing_quantity
         FROM room_inventory ri
         JOIN inventory_items ii ON ii.id = ri.item_id
         JOIN rooms r ON r.id = ri.room_id
         ${summaryWhere}
         GROUP BY ii.id
         ORDER BY ii.id ASC`,
        scoped || []
      );

      const items = queryAll(
        `SELECT ri.id, ri.total_quantity, ri.good_quantity, ri.damaged_quantity, ri.missing_quantity,
                ri.last_inspected_at, ri.remarks,
                ii.code AS item_code, ii.name AS item_name,
                r.room_number, f.floor_number, b.id AS block_id, b.block_code
         FROM room_inventory ri
         JOIN inventory_items ii ON ii.id = ri.item_id
         JOIN rooms r ON r.id = ri.room_id
         JOIN floors f ON f.id = r.floor_id
         JOIN blocks b ON b.id = r.block_id
         ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY (ri.damaged_quantity + ri.missing_quantity) DESC, b.block_number ASC, r.room_number ASC
         LIMIT 250`,
        params
      );

      res.json({ summary, items });
    } catch (err) {
      sendDbError(res, err, 'Failed to load inventory.');
    }
  });

  app.put('/api/inventory/:id', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const row = queryOne<{
        id: number;
        room_id: number;
        item_id: number;
        block_id: number;
        block_code: string;
        room_number: string;
        total_quantity: number;
        good_quantity: number;
        damaged_quantity: number;
        missing_quantity: number;
        item_name: string;
      }>(
        `SELECT ri.id, ri.room_id, ri.item_id, ri.total_quantity, ri.good_quantity, ri.damaged_quantity, ri.missing_quantity,
                r.block_id, b.block_code, r.room_number, ii.name AS item_name
         FROM room_inventory ri
         JOIN rooms r ON r.id = ri.room_id
         JOIN blocks b ON b.id = r.block_id
         JOIN inventory_items ii ON ii.id = ri.item_id
         WHERE ri.id = ?`,
        [id]
      );
      if (!row) {
        res.status(404).json({ error: 'Inventory record not found.' });
        return;
      }
      if (!canAccessBlock(req.user!, row.block_id)) {
        res.status(403).json({ error: 'Access denied: cannot modify inventory in an unassigned block.' });
        return;
      }

      const damaged = Number(req.body?.damaged_quantity ?? 0);
      const missing = Number(req.body?.missing_quantity ?? 0);
      const remarks = typeof req.body?.remarks === 'string' ? req.body.remarks.trim().slice(0, 300) : '';

      if (!Number.isInteger(damaged) || !Number.isInteger(missing) || damaged < 0 || missing < 0) {
        res.status(400).json({ error: 'Damaged and missing quantities must be non-negative integers.' });
        return;
      }
      if (damaged + missing > row.total_quantity) {
        res.status(400).json({
          error: `Validation error: damaged (${damaged}) + missing (${missing}) cannot exceed total quantity (${row.total_quantity}).`,
        });
        return;
      }
      const good = row.total_quantity - damaged - missing;
      const now = new Date().toISOString();

      withTransaction(() => {
        execute(
          `INSERT INTO inventory_history
            (room_inventory_id, room_id, item_id, prev_good, prev_damaged, prev_missing, new_good, new_damaged, new_missing, remark, updated_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, row.room_id, row.item_id, row.good_quantity, row.damaged_quantity, row.missing_quantity, good, damaged, missing, remarks, req.user!.id, now]
        );
        execute(
          `UPDATE room_inventory
           SET good_quantity = ?, damaged_quantity = ?, missing_quantity = ?,
               last_inspected_at = ?, recorded_by = ?, remarks = ?
           WHERE id = ?`,
          [good, damaged, missing, getTodayDate(), req.user!.id, remarks, id]
        );
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'INVENTORY_UPDATED',
          entityType: 'room_inventory',
          entityId: `${row.block_code}-${row.room_number}`,
          ipAddress: getClientIp(req),
          description: `${row.item_name} in ${row.block_code} Room ${row.room_number}: Good=${good}, Damaged=${damaged}, Missing=${missing}.`,
        });
      });

      res.json({ ok: true, good_quantity: good, damaged_quantity: damaged, missing_quantity: missing });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.get('/api/inventory/:id/history', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const inv = queryOne<{ block_id: number }>(
        `SELECT r.block_id FROM room_inventory ri JOIN rooms r ON r.id = ri.room_id WHERE ri.id = ?`,
        [id]
      );
      if (!inv) {
        res.status(404).json({ error: 'Inventory record not found.' });
        return;
      }
      if (!canAccessBlock(req.user!, inv.block_id)) {
        res.status(403).json({ error: 'Access denied: unassigned block inventory history.' });
        return;
      }
      const history = queryAll(
        `SELECT ih.id, ih.prev_good, ih.prev_damaged, ih.prev_missing, ih.new_good, ih.new_damaged, ih.new_missing,
                ih.remark, ih.created_at, u.login_id AS updated_by_id, u.full_name AS updated_by_name
         FROM inventory_history ih
         JOIN users u ON u.id = ih.updated_by
         WHERE ih.room_inventory_id = ?
         ORDER BY ih.id DESC
         LIMIT 50`,
        [id]
      );
      res.json({ history });
    } catch (err) {
      sendDbError(res, err, 'Failed to load inventory history.');
    }
  });

  app.get('/api/facilities/issues', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const blockId = req.query.block_id ? Number(req.query.block_id) : null;
      const status = typeof req.query.status === 'string' ? req.query.status : '';
      const category = typeof req.query.category === 'string' ? req.query.category : '';

      const scoped = getScopeBlockIds(req.user, blockId);
      if (scoped !== null && scoped.length === 0) {
        res.json({ issues: [] });
        return;
      }

      const where: string[] = [];
      const params: Array<string | number> = [];
      if (scoped !== null) {
        where.push(`fi.block_id IN (${placeholders(scoped.length)})`);
        params.push(...scoped);
      }
      if (VALID_ISSUE_STATUS.has(status)) {
        where.push(`fi.status = ?`);
        params.push(status);
      }
      if (category) {
        where.push(`fi.category = ?`);
        params.push(category);
      }

      const issues = queryAll(
        `SELECT fi.*, b.block_code, f.floor_number, u.login_id AS reported_by_id, u.full_name AS reported_by_name
         FROM facility_issues fi
         JOIN blocks b ON b.id = fi.block_id
         LEFT JOIN floors f ON f.id = fi.floor_id
         JOIN users u ON u.id = fi.reported_by
         ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY CASE fi.status WHEN 'Open' THEN 1 WHEN 'In Progress' THEN 2 ELSE 3 END, fi.id DESC`,
        params
      );

      res.json({ issues });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.post('/api/facilities/issues', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const blockId = Number(req.body?.block_id);
      const floorNumber = req.body?.floor_number ? Number(req.body.floor_number) : null;
      const category = String(req.body?.category || '').trim();
      const locationDetail = String(req.body?.location_detail || '').trim();
      const description = String(req.body?.description || '').trim();
      const assignedResponsibility = String(req.body?.assigned_responsibility || 'Maintenance Office').trim().slice(0, 120);
      const priority = VALID_PRIORITIES.has(req.body?.priority) ? req.body.priority : 'Medium';

      if (!blockId || !category || !locationDetail || !description) {
        res.status(400).json({ error: 'Block, category, location, and description are required.' });
        return;
      }
      if (!canAccessBlock(req.user!, blockId)) {
        res.status(403).json({ error: 'Access denied: cannot report issues for an unassigned block.' });
        return;
      }

      const floorRow = floorNumber
        ? queryOne<{ id: number }>(`SELECT id FROM floors WHERE block_id = ? AND floor_number = ?`, [blockId, floorNumber])
        : null;
      const now = new Date().toISOString();
      const result = execute(
        `INSERT INTO facility_issues (category, block_id, floor_id, location_detail, description, assigned_responsibility, priority, status, reported_by, report_date, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Open', ?, ?, ?)`,
        [category, blockId, floorRow?.id || null, locationDetail, description, assignedResponsibility, priority, req.user!.id, getTodayDate(), now]
      );
      const blkCode = queryOne<{ block_code: string }>(`SELECT block_code FROM blocks WHERE id = ?`, [blockId])?.block_code || String(blockId);
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'ISSUE_REPORTED',
        entityType: 'facility_issue',
        entityId: result.lastInsertRowid,
        ipAddress: getClientIp(req),
        description: `Reported ${priority} ${category} issue in ${blkCode} (${locationDetail}) assigned to ${assignedResponsibility}.`,
      });
      res.status(201).json({ id: result.lastInsertRowid });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.patch('/api/facilities/issues/:id', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const status = String(req.body?.status || '').trim();
      if (!VALID_ISSUE_STATUS.has(status)) {
        res.status(400).json({ error: 'Invalid status. Must be Open, In Progress, or Resolved.' });
        return;
      }
      const existing = queryOne<{ id: number; block_id: number }>(`SELECT id, block_id FROM facility_issues WHERE id = ?`, [id]);
      if (!existing) {
        res.status(404).json({ error: 'Issue not found.' });
        return;
      }
      if (!canAccessBlock(req.user!, existing.block_id)) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      const now = new Date().toISOString();
      const assignedResponsibility = typeof req.body?.assigned_responsibility === 'string' && req.body.assigned_responsibility.trim()
        ? req.body.assigned_responsibility.trim().slice(0, 120)
        : null;
      const workflowStatusMap: Record<string, string> = {
        Open: 'Under Review',
        'In Progress': 'In Progress',
        Resolved: 'Resolved',
      };
      const allowedWorkflow = new Set(['Submitted', 'Under Review', 'In Progress', 'Resolved', 'Rejected']);
      const workflowStatus = typeof req.body?.workflow_status === 'string' && allowedWorkflow.has(req.body.workflow_status)
        ? req.body.workflow_status
        : workflowStatusMap[status] || status;
      const reviewNote = typeof req.body?.review_note === 'string' ? req.body.review_note.trim().slice(0, 400) : null;
      execute(
        `UPDATE facility_issues
         SET status = ?,
             workflow_status = ?,
             review_note = COALESCE(?, review_note),
             assigned_responsibility = COALESCE(?, assigned_responsibility),
             resolved_by = CASE WHEN ? = 'Resolved' THEN ? ELSE resolved_by END,
             resolved_at = CASE WHEN ? = 'Resolved' THEN ? ELSE resolved_at END,
             updated_at = ?
         WHERE id = ?`,
        [status, workflowStatus, reviewNote, assignedResponsibility, status, req.user!.id, status, getTodayDate(), now, id]
      );
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'ISSUE_STATUS_UPDATED',
        entityType: 'facility_issue',
        entityId: id,
        ipAddress: getClientIp(req),
        description: `Changed issue #${id} status to ${status}${assignedResponsibility ? ` (assigned: ${assignedResponsibility})` : ''}.`,
      });
      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // WARNING MANAGEMENT & OFFICIAL NOTICES
  // =========================================================
  app.get('/api/warnings', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const blockId = req.query.block_id ? Number(req.query.block_id) : null;
      const entryYear = req.query.entry_year ? Number(req.query.entry_year) : null;

      const scoped = getScopeBlockIds(req.user, blockId);
      if (scoped !== null && scoped.length === 0) {
        res.json({ warnings: [], settings: getWarningSettings() });
        return;
      }

      const where: string[] = [];
      const params: Array<string | number> = [];
      if (scoped !== null) {
        where.push(`s.block_id IN (${placeholders(scoped.length)})`);
        params.push(...scoped);
      }
      if (status) {
        where.push(`sw.status = ?`);
        params.push(status);
      }
      if (entryYear && Number.isInteger(entryYear)) {
        where.push(`s.entry_year = ?`);
        params.push(entryYear);
      }
      if (search) {
        where.push(`(LOWER(s.student_id) LIKE ? OR LOWER(s.normalized_student_id) LIKE ? OR LOWER(s.full_name) LIKE ? OR LOWER(sw.notice_ref) LIKE ?)`);
        params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
      }

      const warnings = queryAll(
        `SELECT sw.*, s.student_id, s.normalized_student_id, s.entry_year, s.full_name, s.gender, s.college, s.department,
                b.block_code, f.floor_number, r.room_number, bd.bed_number,
                u.full_name AS issued_by_name
         FROM student_warnings sw
         JOIN students s ON s.id = sw.student_id
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN floors f ON f.id = s.floor_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN beds bd ON bd.id = s.bed_id
         LEFT JOIN users u ON u.id = sw.issued_by
         ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY CASE sw.status WHEN 'Active' THEN 1 WHEN 'Notice Issued' THEN 2 ELSE 3 END, sw.absence_count DESC`,
        params
      );

      res.json({ warnings, settings: getWarningSettings() });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.post('/api/warnings/:id/issue-notice', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const w = queryOne<{ id: number; notice_ref: string; status: string }>(`SELECT id, notice_ref, status FROM student_warnings WHERE id = ?`, [id]);
      if (!w) {
        res.status(404).json({ error: 'Warning not found.' });
        return;
      }
      const now = getTodayDate();
      execute(
        `UPDATE student_warnings SET status = 'Notice Issued', notice_issued_at = ?, issued_by = ? WHERE id = ?`,
        [now, req.user!.id, id]
      );
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'WARNING_NOTICE_ISSUED',
        entityType: 'warning',
        entityId: w.notice_ref,
        ipAddress: getClientIp(req),
        description: `Issued official warning notice ${w.notice_ref}.`,
      });
      res.json({ ok: true, notice_issued_at: now });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.patch('/api/warnings/:id/resolve', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const w = queryOne<{ id: number; notice_ref: string }>(`SELECT id, notice_ref FROM student_warnings WHERE id = ?`, [id]);
      if (!w) {
        res.status(404).json({ error: 'Warning not found.' });
        return;
      }
      execute(`UPDATE student_warnings SET status = 'Resolved' WHERE id = ?`, [id]);
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'WARNING_RESOLVED',
        entityType: 'warning',
        entityId: w.notice_ref,
        ipAddress: getClientIp(req),
        description: `Marked warning ${w.notice_ref} as Resolved.`,
      });
      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.get('/api/warnings/:id/notice', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const notice = queryOne<Record<string, unknown>>(
        `SELECT sw.*, s.id AS student_db_id, s.student_id, s.normalized_student_id, s.entry_year, s.full_name, s.gender, s.college, s.department, s.admission_status,
                s.block_id, b.block_code, f.floor_number, r.room_number, bd.bed_number,
                u.full_name AS issued_by_name, u.login_id AS issued_by_id
         FROM student_warnings sw
         JOIN students s ON s.id = sw.student_id
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN floors f ON f.id = s.floor_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN beds bd ON bd.id = s.bed_id
         LEFT JOIN users u ON u.id = sw.issued_by
         WHERE sw.id = ?`,
        [id]
      );
      if (!notice) {
        res.status(404).json({ error: 'Warning notice not found.' });
        return;
      }
      if (req.user!.role === 'student' && req.user!.student_db_id !== Number(notice.student_db_id)) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, Number(notice.block_id))) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      const absentDates = queryAll<{ attendance_date: string; remark: string }>(
        `SELECT attendance_date, remark FROM attendance_records WHERE student_id = ? AND status = 'Absent' ORDER BY attendance_date ASC`,
        [Number(notice.student_db_id)]
      );
      res.json({ notice, absentDates, settings: getWarningSettings() });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // PERMISSION & SICK LEAVE REQUESTS (NO EXTRA ROLES)
  // =========================================================
  app.get('/api/requests', requireAuth, (req: AuthedRequest, res: Response) => {
    try {
      const u = req.user!;
      if (u.role === 'student') {
        const rows = queryAll(
          `SELECT pr.*, u.full_name AS reviewer_name FROM permission_requests pr
           LEFT JOIN users u ON u.id = pr.reviewed_by
           WHERE pr.student_id = ? ORDER BY pr.id DESC`,
          [u.student_db_id || -1]
        );
        res.json({ requests: rows });
        return;
      }

      const scoped = getScopeBlockIds(u);
      if (scoped !== null && scoped.length === 0) {
        res.json({ requests: [] });
        return;
      }
      const where = scoped !== null ? `WHERE pr.block_id IN (${placeholders(scoped.length)})` : '';
      const rows = queryAll(
        `SELECT pr.*, s.student_id, s.full_name, s.department, b.block_code, r.room_number, u.full_name AS reviewer_name
         FROM permission_requests pr
         JOIN students s ON s.id = pr.student_id
         LEFT JOIN blocks b ON b.id = pr.block_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN users u ON u.id = pr.reviewed_by
         ${where}
         ORDER BY CASE pr.status WHEN 'Pending' THEN 1 ELSE 2 END, pr.id DESC`,
        scoped || []
      );
      res.json({ requests: rows });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.post('/api/requests', requireAuth, requireRole('student'), requireStudentService('PERMISSION_SICK_REQUEST'), (req: AuthedRequest, res: Response) => {
    try {
      const requestType = req.body?.request_type === 'Sick' ? 'Sick' : 'Permission';
      const startDate = String(req.body?.start_date || '').trim();
      const endDate = String(req.body?.end_date || '').trim();
      const reason = String(req.body?.reason || '').trim().slice(0, 500);
      if (!startDate || !endDate || !reason) {
        res.status(400).json({ error: 'Start date, end date, and reason are required.' });
        return;
      }
      const stu = queryOne<{ id: number; block_id: number | null }>(`SELECT id, block_id FROM students WHERE id = ?`, [req.user!.student_db_id!]);
      if (!stu) {
        res.status(404).json({ error: 'Student record not found.' });
        return;
      }
      const result = execute(
        `INSERT INTO permission_requests (student_id, block_id, request_type, start_date, end_date, reason, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?)`,
        [stu.id, stu.block_id, requestType, startDate, endDate, reason, new Date().toISOString()]
      );
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'REQUEST_SUBMITTED',
        entityType: 'permission_request',
        entityId: result.lastInsertRowid,
        ipAddress: getClientIp(req),
        description: `Student ${req.user!.login_id} submitted ${requestType} request (${startDate} to ${endDate}).`,
      });
      res.status(201).json({ id: result.lastInsertRowid });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.patch('/api/requests/:id', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const status = req.body?.status === 'Approved' ? 'Approved' : req.body?.status === 'Rejected' ? 'Rejected' : '';
      const reviewNote = typeof req.body?.review_note === 'string' ? req.body.review_note.trim().slice(0, 300) : '';
      if (!status) {
        res.status(400).json({ error: 'Status must be Approved or Rejected.' });
        return;
      }
      const pr = queryOne<{ id: number; block_id: number }>(`SELECT id, block_id FROM permission_requests WHERE id = ?`, [id]);
      if (!pr) {
        res.status(404).json({ error: 'Request not found.' });
        return;
      }
      if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, pr.block_id)) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      execute(
        `UPDATE permission_requests SET status = ?, reviewed_by = ?, review_note = ?, reviewed_at = ? WHERE id = ?`,
        [status, req.user!.id, reviewNote, new Date().toISOString(), id]
      );
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: `REQUEST_${status.toUpperCase()}`,
        entityType: 'permission_request',
        entityId: id,
        ipAddress: getClientIp(req),
        description: `${status} permission/sick request #${id}.`,
      });
      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // STORE ROOM & PROCTOR OFFICE NOTES
  // =========================================================
  app.get('/api/notes', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const scoped = getScopeBlockIds(req.user, req.query.block_id ? Number(req.query.block_id) : null);
      if (scoped !== null && scoped.length === 0) {
        res.json({ notes: [] });
        return;
      }
      const where = scoped !== null ? `WHERE n.block_id IN (${placeholders(scoped.length)})` : '';
      const notes = queryAll(
        `SELECT n.*, b.block_code, u.login_id AS author_login_id, u.full_name AS author_name
         FROM store_office_notes n
         JOIN blocks b ON b.id = n.block_id
         JOIN users u ON u.id = n.author_id
         ${where}
         ORDER BY n.id DESC`,
        scoped || []
      );
      res.json({ notes });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  app.post('/api/notes', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const blockId = Number(req.body?.block_id);
      const noteType = req.body?.note_type === 'Store Room' ? 'Store Room' : 'Proctor Office';
      const title = String(req.body?.title || '').trim().slice(0, 120);
      const content = String(req.body?.content || '').trim().slice(0, 1000);
      if (!blockId || !title || !content) {
        res.status(400).json({ error: 'Block, title, and note content are required.' });
        return;
      }
      if (!canAccessBlock(req.user!, blockId)) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }
      const result = execute(
        `INSERT INTO store_office_notes (block_id, note_type, title, content, author_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [blockId, noteType, title, content, req.user!.id, new Date().toISOString()]
      );
      res.status(201).json({ id: result.lastInsertRowid });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // AUDIT LOGS & SYSTEM SETTINGS (ADMIN ONLY)
  // =========================================================
  app.get('/api/audit-logs', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const action = typeof req.query.action === 'string' ? req.query.action.trim() : '';
      const where: string[] = [];
      const params: string[] = [];
      if (search) {
        where.push(`(LOWER(al.login_id) LIKE ? OR LOWER(al.description) LIKE ? OR LOWER(al.entity_id) LIKE ?)`);
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
      }
      if (action) {
        where.push(`al.action = ?`);
        params.push(action);
      }
      const logs = queryAll(
        `SELECT al.*, COALESCE(r.name, 'system') AS user_role
         FROM audit_logs al
         LEFT JOIN users u ON u.id = al.user_id
         LEFT JOIN roles r ON r.id = u.role_id
         ${where.length > 0 ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY al.id DESC LIMIT 200`,
        params
      );
      const actions = queryAll<{ action: string }>(`SELECT DISTINCT action FROM audit_logs ORDER BY action ASC`).map((a) => a.action);
      res.json({ logs, actions });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // ACADEMIC CATALOG (COLLEGES -> DEPARTMENTS -> PROGRAMS)
  // =========================================================
  function buildCatalogTree(onlyActive: boolean) {
    const cWhere = onlyActive ? `WHERE is_active = 1` : '';
    const colleges = queryAll<{ id: number; code: string; name: string; is_active: number }>(
      `SELECT id, code, name, is_active FROM colleges ${cWhere} ORDER BY name ASC`
    );
    const depts = queryAll<{ id: number; college_id: number; code: string; name: string; is_active: number }>(
      `SELECT id, college_id, code, name, is_active FROM departments ${cWhere} ORDER BY name ASC`
    );
    const progs = queryAll<{ id: number; department_id: number; name: string; degree_level: string; is_active: number }>(
      `SELECT id, department_id, name, degree_level, is_active FROM programs ${cWhere} ORDER BY name ASC`
    );
    return colleges.map((c) => ({
      ...c,
      departments: depts
        .filter((d) => d.college_id === c.id)
        .map((d) => ({
          ...d,
          programs: progs.filter((p) => p.department_id === d.id),
        })),
    }));
  }

  // Public non-PII academic catalog for cascading dropdowns on registration form
  app.get('/api/public/catalog', (_req: Request, res: Response) => {
    try {
      const admission_statuses = queryAll(
        `SELECT id, code, name, description, is_active, sort_order FROM admission_statuses WHERE is_active = 1 ORDER BY sort_order ASC, id ASC`
      );
      res.json({ colleges: buildCatalogTree(true), admission_statuses });
    } catch (err) {
      sendDbError(res, err, 'Failed to load academic catalog.');
    }
  });

  app.get('/api/admin/catalog', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
    try {
      const admission_statuses = queryAll(
        `SELECT id, code, name, description, is_active, sort_order FROM admission_statuses ORDER BY sort_order ASC, id ASC`
      );
      res.json({ colleges: buildCatalogTree(false), admission_statuses });
    } catch (err) {
      sendDbError(res, err, 'Failed to load academic catalog.');
    }
  });

  // Register v6 Admin Registration, v7 Service Access, & v8 Student Self-Registration routes
  registerAdminRegistrationRoutes(app);
  registerServiceAccessRoutes(app);
  registerSelfRegistrationRoutes(app);
  registerMawchaAndSuDataRoutes(app);

  app.post('/api/admin/catalog/colleges', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!code || !name) {
        res.status(400).json({ error: 'College code and name are required.' });
        return;
      }
      const r = execute(
        `INSERT INTO colleges (code, name, is_active, created_at) VALUES (?, ?, 1, ?)`,
        [code, name, new Date().toISOString()]
      );
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'CATALOG_COLLEGE_ADDED',
        entityType: 'college',
        entityId: code,
        ipAddress: getClientIp(req),
        description: `Added college "${name}" (${code}).`,
      });
      res.status(201).json({ ok: true, id: r.lastInsertRowid });
    } catch (err) {
      sendDbError(res, err, 'Failed to add college (code or name may already exist).');
    }
  });

  app.delete('/api/admin/catalog/colleges/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      execute(`DELETE FROM colleges WHERE id = ?`, [Number(req.params.id)]);
      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err, 'Failed to delete college.');
    }
  });

  app.post('/api/admin/catalog/departments', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const collegeId = Number(req.body?.college_id);
      const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!collegeId || !name) {
        res.status(400).json({ error: 'College and department name are required.' });
        return;
      }
      const r = execute(
        `INSERT INTO departments (college_id, code, name, is_active, created_at) VALUES (?, ?, ?, 1, ?)`,
        [collegeId, code, name, new Date().toISOString()]
      );
      res.status(201).json({ ok: true, id: r.lastInsertRowid });
    } catch (err) {
      sendDbError(res, err, 'Failed to add department.');
    }
  });

  app.delete('/api/admin/catalog/departments/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      execute(`DELETE FROM departments WHERE id = ?`, [Number(req.params.id)]);
      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err, 'Failed to delete department.');
    }
  });

  app.post('/api/admin/catalog/programs', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const departmentId = Number(req.body?.department_id);
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const degreeLevel = typeof req.body?.degree_level === 'string' ? req.body.degree_level.trim() : 'Undergraduate';
      if (!departmentId || !name) {
        res.status(400).json({ error: 'Department and program name are required.' });
        return;
      }
      const r = execute(
        `INSERT INTO programs (department_id, name, degree_level, is_active, created_at) VALUES (?, ?, ?, 1, ?)`,
        [departmentId, name, degreeLevel, new Date().toISOString()]
      );
      res.status(201).json({ ok: true, id: r.lastInsertRowid });
    } catch (err) {
      sendDbError(res, err, 'Failed to add program.');
    }
  });

  app.delete('/api/admin/catalog/programs/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      execute(`DELETE FROM programs WHERE id = ?`, [Number(req.params.id)]);
      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err, 'Failed to delete program.');
    }
  });

  // =========================================================
  // CAMPUS GPS MAP & BLOCK GEOLOCATION
  // =========================================================
  app.get('/api/map/overview', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const campus = queryOne(`SELECT * FROM campus_settings WHERE id = 1`);
      const scoped = getScopeBlockIds(req.user);
      const where = scoped !== null ? (scoped.length > 0 ? `WHERE b.id IN (${placeholders(scoped.length)})` : 'WHERE 1=0') : '';
      const blocks = queryAll(
        `SELECT b.id, b.block_code, b.block_number, b.name, b.gender, bt.template_code,
                b.total_dorms, b.total_beds, b.latitude, b.longitude, b.location_verified, b.location_updated_at,
                (SELECT COUNT(*) FROM students s WHERE s.block_id = b.id AND s.status = 'Active') AS occupied_beds
         FROM blocks b
         JOIN block_templates bt ON bt.id = b.template_id
         ${where}
         ORDER BY b.block_number ASC`,
        scoped || []
      );
      res.json({ campus, blocks });
    } catch (err) {
      sendDbError(res, err, 'Failed to load campus map data.');
    }
  });

  app.put('/api/map/campus', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const lat = Number(req.body?.campus_lat);
      const lng = Number(req.body?.campus_lng);
      const radius = Number(req.body?.geofence_radius_m);
      const verified = req.body?.campus_location_verified ? 1 : 0;
      const enabled = req.body?.gps_verification_enabled ? 1 : 0;

      if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
        res.status(400).json({ error: 'Valid latitude (-90..90) and longitude (-180..180) are required.' });
        return;
      }
      if (!Number.isInteger(radius) || radius < 25 || radius > 10000) {
        res.status(400).json({ error: 'Geofence radius must be between 25 and 10,000 meters.' });
        return;
      }
      const now = new Date().toISOString();
      execute(
        `UPDATE campus_settings
         SET campus_lat = ?, campus_lng = ?, campus_location_verified = ?, geofence_radius_m = ?,
             gps_verification_enabled = ?, updated_by = ?, updated_at = ?
         WHERE id = 1`,
        [Number(lat.toFixed(7)), Number(lng.toFixed(7)), verified, radius, enabled, req.user!.id, now]
      );
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'CAMPUS_GPS_UPDATED',
        entityType: 'campus_settings',
        entityId: '1',
        ipAddress: getClientIp(req),
        description: `Updated campus center (${lat.toFixed(5)}, ${lng.toFixed(5)}), geofence=${radius}m, GPS verify=${enabled ? 'ON' : 'OFF'}, verified=${verified ? 'YES' : 'NO'}.`,
      });
      res.json({ ok: true, campus: queryOne(`SELECT * FROM campus_settings WHERE id = 1`) });
    } catch (err) {
      sendDbError(res, err, 'Failed to update campus GPS settings.');
    }
  });

  app.put('/api/map/blocks/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const blockId = Number(req.params.id);
      const lat = req.body?.latitude === null ? null : Number(req.body?.latitude);
      const lng = req.body?.longitude === null ? null : Number(req.body?.longitude);
      const verified = req.body?.location_verified ? 1 : 0;

      const blk = queryOne<{ id: number; block_code: string }>(`SELECT id, block_code FROM blocks WHERE id = ?`, [blockId]);
      if (!blk) {
        res.status(404).json({ error: 'Block not found.' });
        return;
      }
      if (lat !== null || lng !== null) {
        if (lat === null || lng === null || !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
          res.status(400).json({ error: 'Both valid latitude and longitude are required.' });
          return;
        }
      }
      const now = new Date().toISOString();
      execute(
        `UPDATE blocks
         SET latitude = ?, longitude = ?, location_verified = ?, location_updated_at = ?, location_updated_by = ?
         WHERE id = ?`,
        [lat === null ? null : Number(lat.toFixed(7)), lng === null ? null : Number(lng.toFixed(7)), verified, now, req.user!.id, blockId]
      );
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'BLOCK_GPS_UPDATED',
        entityType: 'block',
        entityId: blk.block_code,
        ipAddress: getClientIp(req),
        description: lat !== null
          ? `Set GPS coordinates for ${blk.block_code}: (${lat.toFixed(5)}, ${lng!.toFixed(5)}), verified=${verified ? 'YES' : 'NO'}.`
          : `Cleared GPS coordinates for ${blk.block_code}.`,
      });
      res.json({ ok: true });
    } catch (err) {
      sendDbError(res, err, 'Failed to update block GPS coordinates.');
    }
  });

  app.get('/api/settings', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
    res.json({ settings: getWarningSettings() });
  });

  app.put('/api/settings', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const mode = req.body?.mode === 'consecutive' ? 'consecutive' : 'total';
      const threshold = Number(req.body?.threshold);
      const academicYear = String(req.body?.academic_year || '2025/2026').trim();
      const semester = String(req.body?.semester || 'Semester II').trim();
      const universityName = String(req.body?.university_name || 'Samara University').trim();
      const officeName = String(req.body?.office_name || 'Office of Student Dormitory & Residence Affairs').trim();

      if (!Number.isInteger(threshold) || threshold < 1 || threshold > 30) {
        res.status(400).json({ error: 'Warning threshold must be an integer between 1 and 30.' });
        return;
      }
      execute(
        `UPDATE warning_settings
         SET mode = ?, threshold = ?, academic_year = ?, semester = ?, university_name = ?, office_name = ?, updated_by = ?, updated_at = ?
         WHERE id = 1`,
        [mode, threshold, academicYear, semester, universityName, officeName, req.user!.id, new Date().toISOString()]
      );
      const evalResult = evaluateAllStudentWarnings();
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'SETTINGS_UPDATED',
        entityType: 'warning_settings',
        entityId: '1',
        ipAddress: getClientIp(req),
        description: `Updated warning rule: mode=${mode}, threshold=${threshold} days (${evalResult.newlyFlagged} new warning(s) generated).`,
      });
      res.json({ ok: true, settings: getWarningSettings(), newlyFlagged: evalResult.newlyFlagged });
    } catch (err) {
      sendDbError(res, err);
    }
  });

  // =========================================================
  // REPORTS & EXPORTS (CSV / EXCEL XML)
  // =========================================================
  app.get('/api/export/:type', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      const exportType = String(req.params.type);
      const rawFmt = String(req.query.format || 'csv').toLowerCase();
      const format = rawFmt === 'xlsx' ? 'xlsx' : rawFmt === 'xls' ? 'xls' : 'csv';
      const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date)
        ? req.query.date
        : getTodayDate();
      const scoped = getScopeBlockIds(req.user, req.query.block_id ? Number(req.query.block_id) : null);

      if (scoped !== null && scoped.length === 0) {
        res.status(403).json({ error: 'No accessible blocks for export.' });
        return;
      }

      const entryYear = req.query.entry_year ? Number(req.query.entry_year) : null;
      const validYear = entryYear && Number.isInteger(entryYear) ? entryYear : null;
      let headers: string[] = [];
      let rows: Array<Array<unknown>> = [];
      let filename = `dapms_${exportType}_${date}`;
      let sheetName = exportType;

      if (exportType === 'students') {
        const conds: string[] = [];
        const p: Array<string | number> = [];
        if (scoped !== null) { conds.push(`s.block_id IN (${placeholders(scoped.length)})`); p.push(...scoped); }
        if (validYear) { conds.push(`s.entry_year = ?`); p.push(validYear); }
        const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
        const data = queryAll<Record<string, unknown>>(
          `SELECT s.student_id, s.normalized_student_id, s.entry_year, s.full_name, s.gender, s.college, s.department, s.admission_status,
                  b.block_code, f.floor_number, r.room_number, bd.bed_number, s.status, s.registered_at
           FROM students s
           LEFT JOIN blocks b ON b.id = s.block_id
           LEFT JOIN floors f ON f.id = s.floor_id
           LEFT JOIN rooms r ON r.id = s.room_id
           LEFT JOIN beds bd ON bd.id = s.bed_id
           ${where}
           ORDER BY s.entry_year DESC, s.normalized_student_id ASC`,
          p
        );
        headers = ['Student ID', 'Normalized ID', 'Entry Year (E.C.)', 'Full Name', 'Gender', 'College', 'Department', 'Admission Status', 'Block', 'Floor', 'Dorm', 'Bed', 'Status', 'Registered'];
        rows = data.map((d) => [d.student_id, d.normalized_student_id, d.entry_year, d.full_name, d.gender, d.college, d.department, d.admission_status, d.block_code, d.floor_number, d.room_number, d.bed_number, d.status, d.registered_at]);
        sheetName = 'Students';
      } else if (exportType === 'attendance_nightly') {
        const conds: string[] = ['ar.attendance_date = ?'];
        const p: Array<string | number> = [date];
        if (scoped !== null) { conds.push(`ar.block_id IN (${placeholders(scoped.length)})`); p.push(...scoped); }
        if (validYear) { conds.push(`s.entry_year = ?`); p.push(validYear); }
        const data = queryAll<Record<string, unknown>>(
          `SELECT ar.attendance_date, ar.session, b.block_code, r.room_number, bd.bed_number,
                  s.student_id, s.entry_year, s.full_name, ar.status, ar.remark, u.login_id AS recorded_by
           FROM attendance_records ar
           JOIN students s ON s.id = ar.student_id
           JOIN blocks b ON b.id = ar.block_id
           LEFT JOIN rooms r ON r.id = s.room_id
           LEFT JOIN beds bd ON bd.id = s.bed_id
           JOIN users u ON u.id = ar.recorded_by
           WHERE ${conds.join(' AND ')}
           ORDER BY b.block_number ASC, r.room_number ASC, bd.bed_number ASC`,
          p
        );
        headers = ['Date', 'Session', 'Block', 'Dorm', 'Bed', 'Student ID', 'Entry Year (E.C.)', 'Full Name', 'Status', 'Remark', 'Recorded By'];
        rows = data.map((d) => [d.attendance_date, d.session, d.block_code, d.room_number, d.bed_number, d.student_id, d.entry_year, d.full_name, d.status, d.remark, d.recorded_by]);
        sheetName = 'Nightly Attendance';
      } else if (exportType === 'attendance_monthly') {
        const month = date.slice(0, 7);
        const conds: string[] = ['ar.attendance_date LIKE ?'];
        const p: Array<string | number> = [`${month}%`];
        if (scoped !== null) { conds.push(`ar.block_id IN (${placeholders(scoped.length)})`); p.push(...scoped); }
        if (validYear) { conds.push(`s.entry_year = ?`); p.push(validYear); }
        const data = queryAll<Record<string, unknown>>(
          `SELECT s.student_id, s.entry_year, s.full_name, b.block_code, r.room_number,
                  SUM(CASE WHEN ar.status = 'Present' THEN 1 ELSE 0 END) AS present,
                  SUM(CASE WHEN ar.status = 'Absent' THEN 1 ELSE 0 END) AS absent,
                  SUM(CASE WHEN ar.status = 'Permission' THEN 1 ELSE 0 END) AS permission,
                  SUM(CASE WHEN ar.status = 'Sick' THEN 1 ELSE 0 END) AS sick,
                  SUM(CASE WHEN ar.status = 'Late' THEN 1 ELSE 0 END) AS late
           FROM attendance_records ar
           JOIN students s ON s.id = ar.student_id
           JOIN blocks b ON b.id = ar.block_id
           LEFT JOIN rooms r ON r.id = s.room_id
           WHERE ${conds.join(' AND ')}
           GROUP BY s.id
           ORDER BY b.block_number ASC, s.normalized_student_id ASC`,
          p
        );
        headers = ['Student ID', 'Entry Year (E.C.)', 'Full Name', 'Block', 'Dorm', 'Present', 'Absent', 'Permission', 'Sick', 'Late'];
        rows = data.map((d) => [d.student_id, d.entry_year, d.full_name, d.block_code, d.room_number, Number(d.present), Number(d.absent), Number(d.permission), Number(d.sick), Number(d.late)]);
        filename = `dapms_attendance_monthly_${month}`;
        sheetName = 'Monthly Summary';
      } else if (exportType === 'batches') {
        const conds: string[] = [];
        const p: Array<string | number> = [];
        if (scoped !== null) { conds.push(`s.block_id IN (${placeholders(scoped.length)})`); p.push(...scoped); }
        if (validYear) { conds.push(`s.entry_year = ?`); p.push(validYear); }
        const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
        const data = queryAll<Record<string, unknown>>(
          `SELECT s.entry_year,
                  COUNT(DISTINCT s.id) AS total_students,
                  SUM(CASE WHEN s.gender = 'Female' THEN 1 ELSE 0 END) AS female_count,
                  SUM(CASE WHEN s.gender = 'Male' THEN 1 ELSE 0 END) AS male_count,
                  (SELECT COUNT(*) FROM attendance_records ar JOIN students sx ON sx.id = ar.student_id WHERE sx.entry_year = s.entry_year AND ar.status = 'Present' ${scoped !== null ? `AND ar.block_id IN (${placeholders(scoped.length)})` : ''}) AS present_records,
                  (SELECT COUNT(*) FROM attendance_records ar JOIN students sx ON sx.id = ar.student_id WHERE sx.entry_year = s.entry_year AND ar.status = 'Absent' ${scoped !== null ? `AND ar.block_id IN (${placeholders(scoped.length)})` : ''}) AS absent_records,
                  (SELECT COUNT(*) FROM student_warnings sw JOIN students sx ON sx.id = sw.student_id WHERE sx.entry_year = s.entry_year AND sw.status IN ('Active', 'Notice Issued') ${scoped !== null ? `AND sx.block_id IN (${placeholders(scoped.length)})` : ''}) AS active_warnings
           FROM students s
           ${where}
           GROUP BY s.entry_year
           ORDER BY s.entry_year DESC`,
          [...(scoped || []), ...(scoped || []), ...(scoped || []), ...p]
        );
        headers = ['Entry Year (E.C.)', 'Total Students', 'Female', 'Male', 'Present Records', 'Absent Records', 'Active Warnings'];
        rows = data.map((d) => [d.entry_year, Number(d.total_students), Number(d.female_count), Number(d.male_count), Number(d.present_records), Number(d.absent_records), Number(d.active_warnings)]);
        filename = `dapms_batch_summary_${date}`;
        sheetName = 'Batch Summary';
      } else if (exportType === 'occupancy') {
        const where = scoped !== null ? `WHERE b.id IN (${placeholders(scoped.length)})` : '';
        const data = queryAll<Record<string, unknown>>(
          `SELECT b.block_code, b.gender, bt.template_code, b.total_dorms, b.total_beds,
                  COUNT(DISTINCT CASE WHEN s.status = 'Active' THEN s.id END) AS occupied
           FROM blocks b
           JOIN block_templates bt ON bt.id = b.template_id
           LEFT JOIN students s ON s.block_id = b.id
           ${where}
           GROUP BY b.id ORDER BY b.block_number ASC`,
          scoped || []
        );
        headers = ['Block', 'Gender', 'Type', 'Total Dorms', 'Total Beds', 'Occupied Beds', 'Available Beds', 'Occupancy %'];
        rows = data.map((d) => {
          const cap = Number(d.total_beds);
          const occ = Number(d.occupied);
          return [d.block_code, d.gender, d.template_code, Number(d.total_dorms), cap, occ, Math.max(0, cap - occ), cap > 0 ? Number(((occ / cap) * 100).toFixed(1)) : 0];
        });
        sheetName = 'Block Occupancy';
      } else if (exportType === 'warnings') {
        const conds: string[] = [];
        const p: Array<string | number> = [];
        if (scoped !== null) { conds.push(`s.block_id IN (${placeholders(scoped.length)})`); p.push(...scoped); }
        if (validYear) { conds.push(`s.entry_year = ?`); p.push(validYear); }
        const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
        const data = queryAll<Record<string, unknown>>(
          `SELECT sw.notice_ref, s.student_id, s.entry_year, s.full_name, s.department, b.block_code, r.room_number,
                  sw.absence_count, sw.threshold_used, sw.status, sw.notice_issued_at
           FROM student_warnings sw
           JOIN students s ON s.id = sw.student_id
           LEFT JOIN blocks b ON b.id = s.block_id
           LEFT JOIN rooms r ON r.id = s.room_id
           ${where}
           ORDER BY sw.absence_count DESC`,
          p
        );
        headers = ['Notice Ref', 'Student ID', 'Entry Year (E.C.)', 'Full Name', 'Department', 'Block', 'Dorm', 'Absences', 'Threshold', 'Status', 'Notice Issued Date'];
        rows = data.map((d) => [d.notice_ref, d.student_id, d.entry_year, d.full_name, d.department, d.block_code, d.room_number, Number(d.absence_count), Number(d.threshold_used), d.status, d.notice_issued_at || '']);
        sheetName = 'Warnings';
      } else if (exportType === 'inventory') {
        const where = scoped !== null ? `WHERE r.block_id IN (${placeholders(scoped.length)})` : '';
        const data = queryAll<Record<string, unknown>>(
          `SELECT b.block_code, r.room_number, ii.name AS item, ri.total_quantity, ri.good_quantity,
                  ri.damaged_quantity, ri.missing_quantity, ri.last_inspected_at, ri.remarks
           FROM room_inventory ri
           JOIN inventory_items ii ON ii.id = ri.item_id
           JOIN rooms r ON r.id = ri.room_id
           JOIN blocks b ON b.id = r.block_id
           ${where}
           ORDER BY (ri.damaged_quantity + ri.missing_quantity) DESC, b.block_number ASC, r.room_number ASC
           LIMIT 2000`,
          scoped || []
        );
        headers = ['Block', 'Dorm', 'Property Item', 'Total', 'Good', 'Damaged', 'Missing', 'Last Inspected', 'Remarks'];
        rows = data.map((d) => [d.block_code, d.room_number, d.item, Number(d.total_quantity), Number(d.good_quantity), Number(d.damaged_quantity), Number(d.missing_quantity), d.last_inspected_at || '', d.remarks || '']);
        sheetName = 'Inventory';
      } else if (exportType === 'issues') {
        const where = scoped !== null ? `WHERE fi.block_id IN (${placeholders(scoped.length)})` : '';
        const data = queryAll<Record<string, unknown>>(
          `SELECT fi.id, b.block_code, fi.category, fi.location_detail, fi.assigned_responsibility, fi.priority, fi.status, fi.report_date, fi.description, u.login_id
           FROM facility_issues fi
           JOIN blocks b ON b.id = fi.block_id
           JOIN users u ON u.id = fi.reported_by
           ${where}
           ORDER BY fi.id DESC`,
          scoped || []
        );
        headers = ['ID', 'Block', 'Category', 'Location', 'Assigned Responsibility', 'Priority', 'Status', 'Report Date', 'Description', 'Reported By'];
        rows = data.map((d) => [d.id, d.block_code, d.category, d.location_detail, d.assigned_responsibility || '', d.priority, d.status, d.report_date, d.description, d.login_id]);
        sheetName = 'Facility Issues';
      } else if (exportType === 'proctors') {
        if (req.user!.role !== 'admin') {
          res.status(403).json({ error: 'Admin access required.' });
          return;
        }
        const data = queryAll<Record<string, unknown>>(
          `SELECT p.staff_code, u.full_name, u.email, u.phone, u.status, u.last_login_at,
                  (SELECT GROUP_CONCAT(b.block_code, ', ') FROM block_proctor_assignments bpa JOIN blocks b ON b.id = bpa.block_id WHERE bpa.proctor_id = p.id AND bpa.is_active = 1) AS blocks,
                  (SELECT COUNT(*) FROM attendance_submissions sub WHERE sub.submitted_by = u.id) AS submissions
           FROM proctors p JOIN users u ON u.id = p.user_id ORDER BY p.staff_code ASC`
        );
        headers = ['Staff ID', 'Full Name', 'Email', 'Phone', 'Status', 'Assigned Blocks', 'Submissions', 'Last Login'];
        rows = data.map((d) => [d.staff_code, d.full_name, d.email, d.phone, d.status, d.blocks || 'Unassigned', Number(d.submissions), d.last_login_at || '']);
        sheetName = 'Proctors';
      } else if (exportType === 'gps_summary') {
        const where = scoped !== null ? `WHERE sub.block_id IN (${placeholders(scoped.length)})` : '';
        const data = queryAll<Record<string, unknown>>(
          `SELECT sub.attendance_date, b.block_code, u.login_id, u.full_name,
                  sub.gps_status, sub.gps_distance_m, sub.gps_accuracy, sub.gps_lat, sub.gps_lng, sub.submitted_at
           FROM attendance_submissions sub
           JOIN blocks b ON b.id = sub.block_id
           JOIN users u ON u.id = sub.submitted_by
           ${where}
           ORDER BY sub.attendance_date DESC, b.block_number ASC`,
          scoped || []
        );
        headers = ['Date', 'Block', 'Proctor ID', 'Proctor Name', 'GPS Status', 'Distance (m)', 'Accuracy (m)', 'Latitude', 'Longitude', 'Submitted At'];
        rows = data.map((d) => [
          d.attendance_date, d.block_code, d.login_id, d.full_name,
          d.gps_status || 'unavailable',
          d.gps_distance_m ?? '',
          d.gps_accuracy ?? '',
          d.gps_lat ?? '',
          d.gps_lng ?? '',
          d.submitted_at,
        ]);
        sheetName = 'GPS Verification Summary';
      } else {
        res.status(400).json({ error: 'Unknown export type.' });
        return;
      }

      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'REPORT_EXPORTED',
        entityType: 'export',
        entityId: `${exportType}.${format}`,
        ipAddress: getClientIp(req),
        description: `Exported ${exportType} (${rows.length} rows) as ${format.toUpperCase()}.`,
      });

      if (format === 'xlsx') {
        const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}.xlsx"`);
        res.send(buf);
      } else if (format === 'xls') {
        res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}.xls"`);
        res.send(toExcelXml(sheetName, headers, rows));
      } else {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}.csv"`);
        res.send(toCsv(headers, rows));
      }
    } catch (err) {
      sendDbError(res, err, 'Failed to generate export.');
    }
  });

  // Download standalone MySQL 8.0 schema/seed/migration deliverables
  app.get('/api/download/sql/:file', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const fileMap: Record<string, string> = {
      schema: 'schema.sql',
      seed: 'seed.sql',
      seed_dev: 'seed_dev.sql',
      migration: path.join('migrations', '001_v5_upgrade.sql'),
      migration_v6: path.join('migrations', '002_v6_admin_registration.sql'),
      migration_v7: path.join('migrations', '003_v7_roster_and_services.sql'),
      migration_v8: path.join('migrations', '004_v8_self_registration_workflow.sql'),
      migration_v9: path.join('migrations', '005_v9_su_data_and_mawcha.sql'),
      migration_v10: path.join('migrations', '006_v10_three_roles_and_mawcha.sql'),
      migration_floor_ranges: path.join('migrations', 'update_block_floor_ranges.sql'),
    };
    const rel = fileMap[String(req.params.file)];
    if (!rel) {
      res.status(404).json({ error: 'SQL file not found.' });
      return;
    }
    const baseDir = path.resolve(process.cwd(), 'database');
    const resolved = path.resolve(baseDir, rel);
    if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'SQL file not available.' });
      return;
    }
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="dapms_${path.basename(rel)}"`);
    res.sendFile(resolved);
  });

  // Catch-all for unknown /api routes
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // =========================================================
  // FRONTEND (VITE DEV MIDDLEWARE OR PRODUCTION STATIC)
  // =========================================================
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath, { maxAge: '1h', index: false }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Samara University DAPMS server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start DAPMS server:', err);
  process.exit(1);
});
