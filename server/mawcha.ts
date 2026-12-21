import crypto from 'crypto';
import QRCode from 'qrcode';
import * as XLSX from 'xlsx';
import type { Express, Request, Response } from 'express';
import { queryAll, queryOne, execute, withTransaction } from './db.ts';
import {
  requireAuth,
  requireRole,
  hashPassword,
  hashToken,
  getClientIp,
  logAudit,
  canAccessBlock,
  type AuthedRequest,
} from './auth.ts';
import { toCsv } from './csv.ts';
import { SU_DATA } from '../shared/suData.ts';
import { newRequestId, logStructured, isMemoryError } from './logger.ts';

const verifyRateBuckets = new Map<string, number[]>();
const VERIFY_WINDOW_MS = 60_000;
const VERIFY_MAX_PER_WINDOW = 60;
const PASS_CODE_FORMAT = /^[A-Z0-9-]{4,40}$/;

function isVerifyRateLimited(key: string): boolean {
  const now = Date.now();
  const prev = verifyRateBuckets.get(key) || [];
  const active = prev.filter((ts) => now - ts < VERIFY_WINDOW_MS);
  if (active.length >= VERIFY_MAX_PER_WINDOW) {
    verifyRateBuckets.set(key, active);
    return true;
  }
  active.push(now);
  verifyRateBuckets.set(key, active);
  if (verifyRateBuckets.size > 500) {
    for (const [k, list] of verifyRateBuckets.entries()) {
      if (list.every((ts) => now - ts >= VERIFY_WINDOW_MS)) verifyRateBuckets.delete(k);
    }
  }
  return false;
}

type SqlValue = string | number | null;

// Derived server secret for stateless QR token derivation (only SHA-256 hash stored in DB)
const MAWCHA_SECRET =
  process.env.MAWCHA_TOKEN_SECRET ||
  process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update(`SU_DAPMS_MAWCHA_${process.cwd()}`).digest('hex');

const VALID_CLEARANCE_ITEMS = ['Bed', 'Locker', 'Key', 'Switch', 'Table'] as const;
const VALID_CLEARANCE_STATUSES = ['CLEARED', 'DAMAGED', 'MISSING', 'NOT_APPLICABLE'] as const;

function deriveVerificationToken(passCode: string, nonce: string): string {
  return crypto
    .createHmac('sha256', MAWCHA_SECRET)
    .update(`${passCode}:${nonce}`)
    .digest('base64url')
    .slice(0, 32);
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getMawchaSettings(): {
  id: number;
  default_validity_hours: number;
  max_pass_days: number;
  university_timezone: string;
  attendance_cutoff_hour: number;
  updated_at: string;
} {
  const row = queryOne<{
    id: number;
    default_validity_hours: number;
    max_pass_days: number;
    university_timezone: string;
    attendance_cutoff_hour: number;
    updated_at: string;
  }>(`SELECT * FROM mawcha_settings WHERE id = 1`);
  return (
    row || {
      id: 1,
      default_validity_hours: 72,
      max_pass_days: 30,
      university_timezone: SU_DATA.universityTimezone,
      attendance_cutoff_hour: 21,
      updated_at: new Date().toISOString(),
    }
  );
}

/** Current YYYY-MM-DD in university timezone (never trusts browser clock) */
export function getUniversityDateString(dateObj: Date = new Date(), tz: string = SU_DATA.universityTimezone): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(dateObj);
  } catch {
    return dateObj.toISOString().slice(0, 10);
  }
}

/** Approximate Ethiopian Calendar year for pass code display (e.g. MW-2019-00001) */
function getEthiopianYear(): number {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  return m >= 9 ? y - 7 : y - 8;
}

function generateNextPassCode(): string {
  const etYear = getEthiopianYear();
  const countRow = queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM mawcha_passes`);
  const nextSeq = (countRow?.c || 0) + 1;
  for (let offset = 0; offset < 50; offset++) {
    const candidate = `MW-${etYear}-${String(nextSeq + offset).padStart(5, '0')}`;
    const exists = queryOne<{ id: number }>(`SELECT id FROM mawcha_passes WHERE pass_code = ?`, [candidate]);
    if (!exists) return candidate;
  }
  return `MW-${etYear}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function createInAppNotification(params: {
  userId: number | null;
  roleTarget: 'user' | 'admin';
  type: string;
  title: string;
  message: string;
}): void {
  try {
    execute(
      `INSERT INTO in_app_notifications (user_id, role_target, type, title, message, application_id, is_read, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, 0, ?)`,
      [params.userId, params.roleTarget, params.type, params.title, params.message, new Date().toISOString()]
    );
  } catch {
    // non-fatal
  }
}

function logVerificationEvent(params: {
  passId: number | null;
  passCodeAttempted: string;
  result: string;
  gateUserId: number | null;
  gateLabel: string;
  ipAddress: string;
  note: string;
}): void {
  execute(
    `INSERT INTO mawcha_verification_events
       (pass_id, pass_code_attempted, result, gate_user_id, gate_label, ip_address, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.passId,
      params.passCodeAttempted.slice(0, 64),
      params.result,
      params.gateUserId,
      params.gateLabel.slice(0, 120),
      params.ipAddress.slice(0, 64),
      params.note.slice(0, 400),
      new Date().toISOString(),
    ]
  );
}

/** Auto-expire any ISSUED passes whose expiry timestamp has passed (never alters EXITED/RETURNED/CANCELLED) */
export function expireStaleMawchaPasses(): void {
  const nowIso = new Date().toISOString();
  execute(
    `UPDATE mawcha_passes
     SET status = 'EXPIRED', updated_at = ?
     WHERE status = 'ISSUED' AND expires_at < ?`,
    [nowIso, nowIso]
  );
}

/**
 * Nightly Attendance Integration:
 * Automatically records `Permission` with remark `Mawcha Pass: MW-...` for students
 * who have a CONFIRMED gate exit (`status = 'EXITED'`) active for the given university
 * attendance date.
 *
 * Strictly guarantees:
 *  - `ISSUED` passes alone NEVER trigger Permission.
 *  - Already-submitted or manually recorded attendance rows for that student/date are NEVER overwritten.
 *  - Duplicate student/date rows are NEVER created (UNIQUE constraint respected).
 *  - Returned students (`status = 'RETURNED'`) stop receiving automatic Permission immediately.
 */
export function syncMawchaAttendanceForDate(dateStr: string, scopedBlockIds: number[] | null = null): number {
  const settings = getMawchaSettings();
  const tz = settings.university_timezone || SU_DATA.universityTimezone;
  const todayStr = getUniversityDateString(new Date(), tz);
  if (dateStr > todayStr) return 0; // never pre-fill future dates

  // Build cutoff timestamp in UTC approximating attendance_cutoff_hour in EAT (UTC+3)
  const cutoffHour = Math.min(23, Math.max(0, Number(settings.attendance_cutoff_hour) || 21));
  const [yy, mm, dd] = dateStr.split('-').map(Number);
  if (!yy || !mm || !dd) return 0;
  // Africa/Addis_Ababa is permanently UTC+3 (no DST)
  const cutoffUtcMs = Date.UTC(yy, mm - 1, dd, cutoffHour - 3, 59, 59);
  const cutoffIso = new Date(cutoffUtcMs).toISOString();

  const where: string[] = [
    `mp.status = 'EXITED'`,
    `mp.gate_exited_at IS NOT NULL`,
    `mp.gate_exited_at <= ?`,
    `s.status = 'Active'`,
  ];
  const params: SqlValue[] = [cutoffIso];
  if (scopedBlockIds !== null) {
    if (scopedBlockIds.length === 0) return 0;
    where.push(`mp.block_id IN (${scopedBlockIds.map(() => '?').join(',')})`);
    params.push(...scopedBlockIds);
  }

  const activeExits = queryAll<{
    pass_id: number;
    pass_code: string;
    student_id: number;
    block_id: number;
    room_id: number;
    issued_by_user_id: number;
    gate_exited_at: string;
  }>(
    `SELECT mp.id AS pass_id, mp.pass_code, mp.student_id, mp.block_id, mp.room_id, mp.issued_by_user_id, mp.gate_exited_at
     FROM mawcha_passes mp
     JOIN students s ON s.id = mp.student_id
     WHERE ${where.join(' AND ')}`,
    params
  );

  let created = 0;
  const nowIso = new Date().toISOString();

  for (const ex of activeExits) {
    // Do not retroactively modify a block-date whose nightly attendance sheet was ALREADY submitted
    const sub = queryOne<{ id: number }>(
      `SELECT id FROM attendance_submissions WHERE block_id = ? AND attendance_date = ?`,
      [ex.block_id, dateStr]
    );
    if (sub) continue;

    // Never overwrite an existing manual or prior attendance record for that student/date
    const existing = queryOne<{ id: number }>(
      `SELECT id FROM attendance_records WHERE student_id = ? AND attendance_date = ?`,
      [ex.student_id, dateStr]
    );
    if (existing) continue;

    execute(
      `INSERT INTO attendance_records
         (student_id, block_id, attendance_date, session, status, remark, recorded_by, recorded_at)
       VALUES (?, ?, ?, 'Nightly', 'Permission', ?, ?, ?)`,
      [
        ex.student_id,
        ex.block_id,
        dateStr,
        `Mawcha Pass: ${ex.pass_code}`,
        ex.issued_by_user_id,
        nowIso,
      ]
    );
    created++;
  }
  return created;
}

function hydratePass(row: Record<string, unknown>, includeToken = false, baseUrl = '') {
  const passCode = String(row.pass_code || '');
  const nonce = String(row.token_nonce || '');
  const token = includeToken && passCode && nonce ? deriveVerificationToken(passCode, nonce) : undefined;
  const verifyPath = token
    ? `/admin/verify-mawcha?code=${encodeURIComponent(passCode)}&t=${encodeURIComponent(token)}`
    : `/admin/verify-mawcha?code=${encodeURIComponent(passCode)}`;
  const safe = { ...row };
  delete safe.verification_token_hash;
  delete safe.token_nonce;
  return {
    ...safe,
    ...(token ? { verification_token: token, verify_url: baseUrl ? `${baseUrl}${verifyPath}` : verifyPath } : {}),
  };
}

function getBaseUrl(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto.split(',')[0].trim()}://${host.split(',')[0].trim()}`;
}

export function getMawchaDashboardCounts(scopedBlockIds: number[] | null = null): {
  totalRequests: number;
  pendingRequests: number;
  issuedPasses: number;
  outsideCampus: number;
  returnedStudents: number;
  rejectedRequests: number;
  cancelledPasses: number;
  expiredPasses: number;
  expiredOrCancelled: number;
} {
  expireStaleMawchaPasses();
  const blockFilter =
    scopedBlockIds === null
      ? { sql: '', params: [] as SqlValue[] }
      : scopedBlockIds.length === 0
        ? { sql: ' AND 1 = 0', params: [] as SqlValue[] }
        : {
            sql: ` AND block_id IN (${scopedBlockIds.map(() => '?').join(',')})`,
            params: [...scopedBlockIds] as SqlValue[],
          };

  const totalRequests =
    queryOne<{ c: number }>(
      `SELECT COUNT(*) AS c FROM mawcha_requests WHERE 1=1${blockFilter.sql}`,
      blockFilter.params
    )?.c || 0;
  const pendingRequests =
    queryOne<{ c: number }>(
      `SELECT COUNT(*) AS c FROM mawcha_requests WHERE status = 'PENDING_PROCTOR_APPROVAL'${blockFilter.sql}`,
      blockFilter.params
    )?.c || 0;
  const rejectedRequests =
    queryOne<{ c: number }>(
      `SELECT COUNT(*) AS c FROM mawcha_requests WHERE status = 'REJECTED'${blockFilter.sql}`,
      blockFilter.params
    )?.c || 0;
  const issuedPasses =
    queryOne<{ c: number }>(
      `SELECT COUNT(*) AS c FROM mawcha_passes WHERE status = 'ISSUED'${blockFilter.sql}`,
      blockFilter.params
    )?.c || 0;
  const outsideCampus =
    queryOne<{ c: number }>(
      `SELECT COUNT(*) AS c FROM mawcha_passes WHERE status = 'EXITED'${blockFilter.sql}`,
      blockFilter.params
    )?.c || 0;
  const returnedStudents =
    queryOne<{ c: number }>(
      `SELECT COUNT(*) AS c FROM mawcha_passes WHERE status = 'RETURNED'${blockFilter.sql}`,
      blockFilter.params
    )?.c || 0;
  const cancelledPasses =
    queryOne<{ c: number }>(
      `SELECT COUNT(*) AS c FROM mawcha_passes WHERE status = 'CANCELLED'${blockFilter.sql}`,
      blockFilter.params
    )?.c || 0;
  const expiredPasses =
    queryOne<{ c: number }>(
      `SELECT COUNT(*) AS c FROM mawcha_passes WHERE status = 'EXPIRED'${blockFilter.sql}`,
      blockFilter.params
    )?.c || 0;

  return {
    totalRequests,
    pendingRequests,
    issuedPasses,
    outsideCampus,
    returnedStudents,
    rejectedRequests,
    cancelledPasses,
    expiredPasses,
    expiredOrCancelled: cancelledPasses + expiredPasses,
  };
}

export function registerMawchaAndSuDataRoutes(app: Express): void {
  // =========================================================
  // SHARED SU_DATA ENDPOINT (Single Source of Truth)
  // =========================================================
  app.get('/api/public/su-data', (_req: Request, res: Response) => {
    const dbColleges = queryAll<{ id: number; code: string; name: string; is_active: number }>(
      `SELECT id, code, name, is_active FROM colleges WHERE is_active = 1 ORDER BY id ASC`
    );
    const dbDepts = queryAll<{ id: number; college_id: number; code: string; name: string; is_active: number }>(
      `SELECT id, college_id, code, name, is_active FROM departments WHERE is_active = 1 ORDER BY name ASC`
    );
    const dbStatuses = queryAll<{ id: number; code: string; name: string; description: string; sort_order: number }>(
      `SELECT id, code, name, description, sort_order FROM admission_statuses WHERE is_active = 1 ORDER BY sort_order ASC, id ASC`
    );

    const colleges = dbColleges.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      departments: dbDepts
        .filter((d) => d.college_id === c.id)
        .map((d) => ({ id: d.id, college_id: d.college_id, code: d.code, name: d.name })),
    }));

    res.json({
      SU_DATA: {
        ...SU_DATA,
        colleges,
        admissionStatuses: dbStatuses,
      },
    });
  });

  // =========================================================
  // STUDENT: MAWCHA REQUESTS & ISSUED PASSES
  // =========================================================
  app.get('/api/student/mawcha', requireAuth, requireRole('student'), (req: AuthedRequest, res: Response) => {
    expireStaleMawchaPasses();
    const stuId = req.user!.student_db_id;
    if (!stuId) {
      res.status(403).json({ error: 'Your student account is not yet active.' });
      return;
    }

    const baseUrl = getBaseUrl(req);
    const requests = queryAll(
      `SELECT mr.*, b.block_code, r.room_number,
              u.login_id AS reviewed_by_login_id, u.full_name AS reviewed_by_name
       FROM mawcha_requests mr
       JOIN blocks b ON b.id = mr.block_id
       JOIN rooms r ON r.id = mr.room_id
       LEFT JOIN users u ON u.id = mr.reviewed_by_user_id
       WHERE mr.student_id = ?
       ORDER BY mr.id DESC`,
      [stuId]
    );

    const rawPasses = queryAll<Record<string, unknown>>(
      `SELECT mp.*,
              s.full_name AS student_name, s.student_id AS display_student_id, s.normalized_student_id,
              s.entry_year, s.gender, s.college, s.department, s.program, s.admission_status,
              b.block_code, b.name AS block_name, r.room_number, bd.bed_number,
              iu.login_id AS issued_by_login_id, iu.full_name AS issued_by_name,
              ru.login_id AS returned_by_login_id,
              pcr.overall_status AS clearance_status, pcr.override_used AS clearance_override_used,
              pcr.inspected_at AS clearance_inspected_at
       FROM mawcha_passes mp
       JOIN students s ON s.id = mp.student_id
       JOIN blocks b ON b.id = mp.block_id
       JOIN rooms r ON r.id = mp.room_id
       LEFT JOIN beds bd ON bd.id = mp.bed_id
       JOIN users iu ON iu.id = mp.issued_by_user_id
       LEFT JOIN users ru ON ru.id = mp.returned_by_user_id
       JOIN property_clearance_records pcr ON pcr.id = mp.clearance_id
       WHERE mp.student_id = ?
       ORDER BY mp.id DESC`,
      [stuId]
    );

    const passes = rawPasses.map((p) => {
      const canShowQr = p.status === 'ISSUED' || p.status === 'EXITED';
      return hydratePass(p, canShowQr, baseUrl);
    });

    const settings = getMawchaSettings();
    res.json({
      reasons: SU_DATA.mawchaReasons,
      university_timezone: settings.university_timezone,
      today: getUniversityDateString(new Date(), settings.university_timezone),
      requests,
      passes,
    });
  });

  app.post('/api/student/mawcha/requests', requireAuth, requireRole('student'), (req: AuthedRequest, res: Response) => {
    const stuId = req.user!.student_db_id;
    if (!stuId) {
      res.status(403).json({ error: 'Only approved active students can request Mawcha.' });
      return;
    }
    const student = queryOne<{ id: number; student_id: string; status: string; block_id: number | null; room_id: number | null }>(
      `SELECT id, student_id, status, block_id, room_id FROM students WHERE id = ?`,
      [stuId]
    );
    if (!student || student.status !== 'Active') {
      res.status(403).json({ error: 'Your student account must be Active to request Mawcha.' });
      return;
    }
    if (!student.block_id || !student.room_id) {
      res.status(400).json({ error: 'You do not have an assigned dormitory block/room yet.' });
      return;
    }

    const exitDate = typeof req.body?.exit_date === 'string' ? req.body.exit_date.trim() : '';
    const expectedReturnDate = typeof req.body?.expected_return_date === 'string' ? req.body.expected_return_date.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    const explanation = typeof req.body?.explanation === 'string' ? req.body.explanation.trim().slice(0, 600) : '';
    const emergencyContact = typeof req.body?.emergency_contact === 'string' ? req.body.emergency_contact.trim().slice(0, 40) : '';

    if (!/^\d{4}-\d{2}-\d{2}$/.test(exitDate)) {
      res.status(400).json({ error: 'Please select a valid exit date (YYYY-MM-DD).' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedReturnDate)) {
      res.status(400).json({ error: 'Please select a valid expected return date (YYYY-MM-DD).' });
      return;
    }
    const settings = getMawchaSettings();
    const todayStr = getUniversityDateString(new Date(), settings.university_timezone);
    if (exitDate < todayStr) {
      res.status(400).json({ error: `Exit date cannot be in the past (today in ${settings.university_timezone} is ${todayStr}).` });
      return;
    }
    if (expectedReturnDate <= exitDate) {
      res.status(400).json({ error: 'Expected return date must be later than the exit date.' });
      return;
    }
    if (emergencyContact && !/^[+0-9()\-\s]{7,20}$/.test(emergencyContact)) {
      res.status(400).json({ error: 'Please enter a valid parent/emergency phone number (7–20 digits).' });
      return;
    }
    if (!(SU_DATA.mawchaReasons as readonly string[]).includes(reason)) {
      res.status(400).json({ error: 'Please select a valid Mawcha reason.' });
      return;
    }

    // Prevent overlapping pending requests or active passes
    const existingPending = queryOne<{ id: number }>(
      `SELECT id FROM mawcha_requests WHERE student_id = ? AND status = 'PENDING_PROCTOR_APPROVAL'`,
      [stuId]
    );
    if (existingPending) {
      res.status(409).json({ error: 'You already have a pending Mawcha request awaiting Proctor approval.' });
      return;
    }
    expireStaleMawchaPasses();
    const existingActivePass = queryOne<{ pass_code: string; status: string }>(
      `SELECT pass_code, status FROM mawcha_passes WHERE student_id = ? AND status IN ('ISSUED', 'EXITED')`,
      [stuId]
    );
    if (existingActivePass) {
      res.status(409).json({
        error: `You already have an active Mawcha pass (${existingActivePass.pass_code}, status: ${existingActivePass.status}).`,
      });
      return;
    }

    const now = new Date().toISOString();
    const seq = (queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM mawcha_requests`)?.c || 0) + 1;
    const requestRef = `MWR-${getEthiopianYear()}-${String(seq).padStart(5, '0')}`;

    const ins = execute(
      `INSERT INTO mawcha_requests
         (request_ref, student_id, block_id, room_id, exit_date, expected_return_date, reason, explanation, emergency_contact, status, submitted_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PROCTOR_APPROVAL', ?, ?)`,
      [requestRef, stuId, student.block_id, student.room_id, exitDate, expectedReturnDate, reason, explanation, emergencyContact, now, now]
    );

    // Notify assigned proctor(s) & Admin
    const proctorUsers = queryAll<{ user_id: number }>(
      `SELECT p.user_id FROM block_proctor_assignments bpa JOIN proctors p ON p.id = bpa.proctor_id WHERE bpa.block_id = ? AND bpa.is_active = 1 AND p.user_id IS NOT NULL`,
      [student.block_id]
    );
    for (const pu of proctorUsers) {
      createInAppNotification({
        userId: pu.user_id,
        roleTarget: 'user',
        type: 'MAWCHA_REQUEST_SUBMITTED',
        title: 'New Mawcha Request',
        message: `${student.student_id} requested a Mawcha exit pass (${requestRef}) from ${exitDate} to ${expectedReturnDate} — ${reason}.`,
      });
    }
    createInAppNotification({
      userId: null,
      roleTarget: 'admin',
      type: 'MAWCHA_REQUEST_SUBMITTED',
      title: 'New Mawcha Request',
      message: `${student.student_id} submitted Mawcha request ${requestRef} (${reason}).`,
    });

    logAudit({
      userId: req.user!.id,
      loginId: req.user!.login_id,
      action: 'MAWCHA_REQUEST_SUBMITTED',
      entityType: 'mawcha_request',
      entityId: requestRef,
      ipAddress: getClientIp(req),
      description: `Student ${student.student_id} requested Mawcha ${requestRef} (${exitDate} to ${expectedReturnDate}, ${reason}).`,
    });

    res.status(201).json({
      ok: true,
      id: ins.lastInsertRowid,
      request_ref: requestRef,
      status: 'PENDING_PROCTOR_APPROVAL',
      expected_return_date: expectedReturnDate,
      message: "Your Mawcha request has been submitted successfully. Please wait for your Proctor's approval.",
    });
  });

  // Server-generated high-contrast QR code data URL (works offline, print-sharp)
  app.get('/api/mawcha/passes/:passCode/qr', requireAuth, requireRole('student', 'proctor', 'admin'), async (req: AuthedRequest, res: Response) => {
    try {
      const passCode = String(req.params.passCode || '').trim().toUpperCase();
      const pass = queryOne<{
        id: number;
        pass_code: string;
        token_nonce: string;
        student_id: number;
        block_id: number;
        status: string;
      }>(`SELECT id, pass_code, token_nonce, student_id, block_id, status FROM mawcha_passes WHERE UPPER(pass_code) = ?`, [passCode]);
      if (!pass) {
        res.status(404).json({ error: 'Mawcha pass not found.' });
        return;
      }
      if (req.user!.role === 'student' && pass.student_id !== req.user!.student_db_id) {
        res.status(403).json({ error: 'You may only access your own Mawcha QR code.' });
        return;
      }
      if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, pass.block_id)) {
        res.status(403).json({ error: 'You may only access Mawcha passes in your assigned blocks.' });
        return;
      }

      const token = deriveVerificationToken(pass.pass_code, pass.token_nonce);
      const url = `${getBaseUrl(req)}/admin/verify-mawcha?code=${encodeURIComponent(pass.pass_code)}&t=${encodeURIComponent(token)}`;
      const qrDataUrl = await QRCode.toDataURL(url, {
        errorCorrectionLevel: 'M',
        width: 280,
        margin: 2,
        color: { dark: '#0f2140', light: '#ffffff' },
      });

      res.json({ pass_code: pass.pass_code, status: pass.status, verify_url: url, qr_data_url: qrDataUrl });
    } catch (err) {
      console.error('[mawcha:qr]', err);
      res.status(500).json({ error: 'Failed to generate QR code.' });
    }
  });

  // =========================================================
  // PROCTOR & ADMIN: OVERVIEW, SEARCH, CLEARANCE, ISSUE, RETURN, CANCEL
  // =========================================================
  app.get('/api/mawcha/overview', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    expireStaleMawchaPasses();
    const isAdmin = req.user!.role === 'admin';
    const scoped = isAdmin ? null : req.user!.assigned_block_ids;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const blockFilter = req.query.block_id ? Number(req.query.block_id) : null;
    const exitDateFilter = typeof req.query.exit_date === 'string' ? req.query.exit_date.trim() : '';
    const expectedReturnFilter = typeof req.query.expected_return_date === 'string' ? req.query.expected_return_date.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    if (blockFilter && !isAdmin && !canAccessBlock(req.user!, blockFilter)) {
      res.status(403).json({ error: 'You are not assigned to this block.' });
      return;
    }

    const counts = getMawchaDashboardCounts(scoped);
    const baseUrl = getBaseUrl(req);

    // Filter builder helper
    const buildWhere = (tableAlias: string, isPass: boolean) => {
      const clauses: string[] = ['1=1'];
      const params: SqlValue[] = [];
      if (scoped !== null) {
        if (scoped.length === 0) clauses.push('1=0');
        else {
          clauses.push(`${tableAlias}.block_id IN (${scoped.map(() => '?').join(',')})`);
          params.push(...scoped);
        }
      }
      if (blockFilter) {
        clauses.push(`${tableAlias}.block_id = ?`);
        params.push(blockFilter);
      }
      if (statusFilter) {
        clauses.push(`${tableAlias}.status = ?`);
        params.push(statusFilter);
      }
      if (exitDateFilter && /^\d{4}-\d{2}-\d{2}$/.test(exitDateFilter)) {
        clauses.push(`${tableAlias}.exit_date = ?`);
        params.push(exitDateFilter);
      }
      if (expectedReturnFilter && /^\d{4}-\d{2}-\d{2}$/.test(expectedReturnFilter)) {
        clauses.push(`${tableAlias}.expected_return_date = ?`);
        params.push(expectedReturnFilter);
      }
      if (search) {
        clauses.push(`(LOWER(s.student_id) LIKE ? OR LOWER(s.full_name) LIKE ? OR LOWER(${isPass ? `${tableAlias}.pass_code` : `${tableAlias}.request_ref`}) LIKE ? OR LOWER(r.room_number) LIKE ?)`);
        params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
      }
      return { sql: clauses.join(' AND '), params };
    };

    const reqW = buildWhere('mr', false);
    const requests = queryAll(
      `SELECT mr.*, s.student_id AS display_student_id, s.normalized_student_id, s.full_name AS student_name,
              s.entry_year, s.gender, s.college, s.department, s.program,
              b.block_code, r.room_number, bd.bed_number,
              ru.login_id AS reviewed_by_login_id
       FROM mawcha_requests mr
       JOIN students s ON s.id = mr.student_id
       JOIN blocks b ON b.id = mr.block_id
       JOIN rooms r ON r.id = mr.room_id
       LEFT JOIN beds bd ON bd.id = s.bed_id
       LEFT JOIN users ru ON ru.id = mr.reviewed_by_user_id
       WHERE ${reqW.sql}
       ORDER BY CASE WHEN mr.status = 'PENDING_PROCTOR_APPROVAL' THEN 0 ELSE 1 END, mr.id DESC
       LIMIT 150`,
      reqW.params
    );

    const passW = buildWhere('mp', true);
    const rawPasses = queryAll<Record<string, unknown>>(
      `SELECT mp.*,
              s.student_id AS display_student_id, s.normalized_student_id, s.full_name AS student_name,
              s.entry_year, s.gender, s.college, s.department, s.program, s.admission_status,
              b.block_code, b.name AS block_name, r.room_number, bd.bed_number,
              iu.login_id AS issued_by_login_id, iu.full_name AS issued_by_name,
              ru.login_id AS returned_by_login_id,
              gu.login_id AS gate_verified_by_login_id,
              cu.login_id AS cancelled_by_login_id,
              pcr.overall_status AS clearance_status, pcr.override_used AS clearance_override_used,
              pcr.override_reason AS clearance_override_reason, pcr.inspected_at AS clearance_inspected_at
       FROM mawcha_passes mp
       JOIN students s ON s.id = mp.student_id
       JOIN blocks b ON b.id = mp.block_id
       JOIN rooms r ON r.id = mp.room_id
       LEFT JOIN beds bd ON bd.id = mp.bed_id
       JOIN users iu ON iu.id = mp.issued_by_user_id
       LEFT JOIN users ru ON ru.id = mp.returned_by_user_id
       LEFT JOIN users gu ON gu.id = mp.gate_verified_by_user_id
       LEFT JOIN users cu ON cu.id = mp.cancelled_by_user_id
       JOIN property_clearance_records pcr ON pcr.id = mp.clearance_id
       WHERE ${passW.sql}
       ORDER BY mp.id DESC
       LIMIT 200`,
      passW.params
    );

    const passes = rawPasses.map((p) => hydratePass(p, true, baseUrl));
    const settings = getMawchaSettings();
    res.json({
      counts,
      requests,
      passes,
      reasons: SU_DATA.mawchaReasons,
      clearance_items: SU_DATA.propertyClearanceItems,
      settings,
      today: getUniversityDateString(new Date(), settings.university_timezone),
    });
  });

  // Search eligible active students within Proctor's assigned blocks (or all blocks for Admin)
  app.get('/api/mawcha/students-search', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    const isAdmin = req.user!.role === 'admin';
    const scoped = isAdmin ? null : req.user!.assigned_block_ids;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const clauses = [`s.status = 'Active'`, `s.block_id IS NOT NULL`, `s.room_id IS NOT NULL`];
    const params: SqlValue[] = [];
    if (scoped !== null) {
      if (scoped.length === 0) {
        res.json({ students: [] });
        return;
      }
      clauses.push(`s.block_id IN (${scoped.map(() => '?').join(',')})`);
      params.push(...scoped);
    }
    if (q) {
      clauses.push(`(LOWER(s.student_id) LIKE ? OR LOWER(s.normalized_student_id) LIKE ? OR LOWER(s.full_name) LIKE ? OR LOWER(r.room_number) LIKE ?)`);
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    const students = queryAll(
      `SELECT s.id, s.student_id, s.normalized_student_id, s.full_name, s.entry_year, s.gender,
              s.college, s.department, s.block_id, b.block_code, s.room_id, r.room_number, s.bed_id, bd.bed_number
       FROM students s
       JOIN blocks b ON b.id = s.block_id
       JOIN rooms r ON r.id = s.room_id
       LEFT JOIN beds bd ON bd.id = s.bed_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY b.block_number ASC, r.room_number ASC, s.full_name ASC
       LIMIT 30`,
      params
    );
    res.json({ students });
  });

  // Get latest clearance record + items for a student
  app.get('/api/mawcha/clearances/student/:studentId', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    const stuId = Number(req.params.studentId);
    const student = queryOne<{ id: number; block_id: number }>(`SELECT id, block_id FROM students WHERE id = ?`, [stuId]);
    if (!student) {
      res.status(404).json({ error: 'Student not found.' });
      return;
    }
    if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, student.block_id)) {
      res.status(403).json({ error: 'You cannot inspect students outside your assigned blocks.' });
      return;
    }
    const records = queryAll<{ id: number }>(
      `SELECT pcr.*, u.login_id AS inspected_by_login_id, au.login_id AS override_by_login_id
       FROM property_clearance_records pcr
       JOIN users u ON u.id = pcr.inspected_by_user_id
       LEFT JOIN users au ON au.id = pcr.override_by_admin_id
       WHERE pcr.student_id = ?
       ORDER BY pcr.id DESC LIMIT 10`,
      [stuId]
    );
    const enriched = records.map((rec) => ({
      ...rec,
      items: queryAll(
        `SELECT item_name, item_status, remarks FROM property_clearance_items WHERE clearance_id = ? ORDER BY id ASC`,
        [rec.id]
      ),
    }));
    res.json({ clearances: enriched });
  });

  // Record mandatory 5-item dorm property clearance (does NOT silently alter inventory counts!)
  app.post('/api/mawcha/clearances', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    const studentId = Number(req.body?.student_id);
    const itemsRaw = Array.isArray(req.body?.items) ? req.body.items : [];
    const remarks = typeof req.body?.remarks === 'string' ? req.body.remarks.trim().slice(0, 500) : '';
    const saveAsPending = Boolean(req.body?.save_as_pending);
    const overrideRequested = Boolean(req.body?.admin_override);
    const overrideReason = typeof req.body?.override_reason === 'string' ? req.body.override_reason.trim().slice(0, 500) : '';

    const student = queryOne<{
      id: number;
      student_id: string;
      status: string;
      block_id: number | null;
      room_id: number | null;
      bed_id: number | null;
    }>(`SELECT id, student_id, status, block_id, room_id, bed_id FROM students WHERE id = ?`, [studentId]);

    if (!student || !student.block_id || !student.room_id) {
      res.status(404).json({ error: 'Active student with assigned dormitory not found.' });
      return;
    }
    if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, student.block_id)) {
      res.status(403).json({ error: 'You cannot inspect students outside your assigned blocks.' });
      return;
    }

    // Validate all 5 mandatory checklist items
    const itemMap = new Map<string, { status: string; remarks: string }>();
    for (const raw of itemsRaw) {
      const name = String(raw?.item_name || '').trim();
      const status = String(raw?.item_status || '').trim().toUpperCase();
      const itemRemark = String(raw?.remarks || '').trim().slice(0, 300);
      if ((VALID_CLEARANCE_ITEMS as readonly string[]).includes(name) && (VALID_CLEARANCE_STATUSES as readonly string[]).includes(status)) {
        itemMap.set(name, { status, remarks: itemRemark });
      }
    }
    for (const requiredName of VALID_CLEARANCE_ITEMS) {
      if (!itemMap.has(requiredName)) {
        res.status(400).json({ error: `Mandatory property clearance item missing or invalid: ${requiredName}.` });
        return;
      }
    }

    const damagedOrMissing: string[] = [];
    for (const [name, val] of itemMap.entries()) {
      if (val.status === 'DAMAGED' || val.status === 'MISSING') {
        damagedOrMissing.push(`${name} (${val.status})`);
      }
    }

    let overallStatus: 'CLEARED' | 'HOLD_DAMAGED' | 'PENDING' = 'CLEARED';
    let overrideUsed = 0;
    let overrideByAdminId: number | null = null;
    let overrideAt: string | null = null;

    if (saveAsPending) {
      overallStatus = 'PENDING';
    } else if (damagedOrMissing.length > 0) {
      if (overrideRequested) {
        if (req.user!.role !== 'admin') {
          res.status(403).json({ error: 'Only an Administrator / Head Proctor may authorize a property clearance override.' });
          return;
        }
        if (overrideReason.length < 5) {
          res.status(400).json({ error: 'Admin property clearance override requires a clear reason (at least 5 characters).' });
          return;
        }
        overallStatus = 'CLEARED';
        overrideUsed = 1;
        overrideByAdminId = req.user!.id;
        overrideAt = new Date().toISOString();
      } else {
        overallStatus = 'HOLD_DAMAGED';
      }
    }

    const activeAssign = queryOne<{ assignment_id: number }>(
      `SELECT assignment_id FROM bed_assignments WHERE student_id = ? AND assignment_status = 'ACTIVE'`,
      [student.id]
    );
    const now = new Date().toISOString();

    const clearanceId = withTransaction(() => {
      const ins = execute(
        `INSERT INTO property_clearance_records
           (student_id, assignment_id, block_id, room_id, bed_id, proctor_id, inspected_by_user_id,
            overall_status, remarks, override_used, override_reason, override_by_admin_id, override_at, inspected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          student.id,
          activeAssign?.assignment_id ?? null,
          student.block_id,
          student.room_id,
          student.bed_id,
          req.user!.proctor_id,
          req.user!.id,
          overallStatus,
          remarks,
          overrideUsed,
          overrideUsed ? overrideReason : '',
          overrideByAdminId,
          overrideAt,
          now,
        ]
      );
      const cid = ins.lastInsertRowid;
      for (const name of VALID_CLEARANCE_ITEMS) {
        const entry = itemMap.get(name)!;
        execute(
          `INSERT INTO property_clearance_items (clearance_id, item_name, item_status, remarks) VALUES (?, ?, ?, ?)`,
          [cid, name, entry.status, entry.remarks]
        );
      }
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: overrideUsed ? 'PROPERTY_CLEARANCE_ADMIN_OVERRIDE' : 'PROPERTY_CLEARANCE_RECORDED',
        entityType: 'property_clearance',
        entityId: cid,
        ipAddress: getClientIp(req),
        description: `Property clearance #${cid} for ${student.student_id}: ${overallStatus}${damagedOrMissing.length ? ` [Issues: ${damagedOrMissing.join(', ')}]` : ''}${overrideUsed ? ` [Override reason: ${overrideReason}]` : ''}. Inventory counts unchanged.`,
      });
      return cid;
    });

    res.status(201).json({
      ok: true,
      clearance_id: clearanceId,
      overall_status: overallStatus,
      damaged_or_missing: damagedOrMissing,
      override_used: Boolean(overrideUsed),
      message:
        overallStatus === 'CLEARED'
          ? overrideUsed
            ? 'Property clearance overridden and marked CLEARED by Admin.'
            : 'Property clearance completed: CLEARED.'
          : overallStatus === 'PENDING'
            ? 'Inspection saved as pending.'
            : `Clearance held due to unresolved items: ${damagedOrMissing.join(', ')}.`,
    });
  });

  // Reject a pending student Mawcha request
  app.post('/api/mawcha/requests/:id/reject', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (reason.length < 3) {
      res.status(400).json({ error: 'Rejection reason is required (at least 3 characters).' });
      return;
    }
    const rRow = queryOne<{
      id: number;
      request_ref: string;
      student_id: number;
      block_id: number;
      status: string;
    }>(`SELECT id, request_ref, student_id, block_id, status FROM mawcha_requests WHERE id = ?`, [id]);
    if (!rRow) {
      res.status(404).json({ error: 'Mawcha request not found.' });
      return;
    }
    if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, rRow.block_id)) {
      res.status(403).json({ error: 'You cannot manage Mawcha requests outside your assigned blocks.' });
      return;
    }
    if (rRow.status !== 'PENDING_PROCTOR_APPROVAL') {
      res.status(409).json({ error: `Request is already ${rRow.status}.` });
      return;
    }
    const now = new Date().toISOString();
    const stu = queryOne<{ user_id: number | null; student_id: string }>(`SELECT user_id, student_id FROM students WHERE id = ?`, [rRow.student_id]);
    withTransaction(() => {
      execute(
        `UPDATE mawcha_requests
         SET status = 'REJECTED', rejection_reason = ?, reviewed_by_user_id = ?, reviewed_at = ?, updated_at = ?
         WHERE id = ?`,
        [reason, req.user!.id, now, now, id]
      );
      if (stu?.user_id) {
        createInAppNotification({
          userId: stu.user_id,
          roleTarget: 'user',
          type: 'MAWCHA_REJECTED',
          title: 'Mawcha Request Rejected',
          message: `Your Mawcha request (${rRow.request_ref}) was rejected. Reason: ${reason}.`,
        });
      }
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'MAWCHA_REQUEST_REJECTED',
        entityType: 'mawcha_request',
        entityId: rRow.request_ref,
        ipAddress: getClientIp(req),
        description: `Rejected Mawcha request ${rRow.request_ref} for ${stu?.student_id || rRow.student_id}. Reason: ${reason}`,
      });
    });
    res.json({ ok: true, status: 'REJECTED', rejection_reason: reason });
  });

  // Issue Mawcha Pass (supports BOTH Option A: approve request AND Option B: direct proctor issuance)
  app.post('/api/mawcha/issue', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      expireStaleMawchaPasses();
      const requestId = req.body?.request_id ? Number(req.body.request_id) : null;
      const clearanceId = Number(req.body?.clearance_id);
      let studentId = req.body?.student_id ? Number(req.body.student_id) : 0;
      let exitDate = typeof req.body?.exit_date === 'string' ? req.body.exit_date.trim() : '';
      let expectedReturnDate = typeof req.body?.expected_return_date === 'string' ? req.body.expected_return_date.trim() : '';
      let reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      let explanation = typeof req.body?.explanation === 'string' ? req.body.explanation.trim().slice(0, 600) : '';
      let emergencyContact = typeof req.body?.emergency_contact === 'string' ? req.body.emergency_contact.trim().slice(0, 40) : '';
      const validityHoursReq = Number(req.body?.validity_hours || 0);

      if (!Number.isInteger(clearanceId) || clearanceId <= 0) {
        res.status(400).json({ error: 'A completed Property Clearance inspection is required before issuing Mawcha.' });
        return;
      }

      const settings = getMawchaSettings();
      const validityHours =
        Number.isFinite(validityHoursReq) && validityHoursReq >= 1 && validityHoursReq <= settings.max_pass_days * 24
          ? Math.round(validityHoursReq)
          : settings.default_validity_hours;

      const baseUrl = getBaseUrl(req);
      const issued = withTransaction(() => {
        let reqRow: {
          id: number;
          request_ref: string;
          student_id: number;
          block_id: number;
          exit_date: string;
          expected_return_date: string | null;
          reason: string;
          explanation: string;
          emergency_contact: string;
          status: string;
        } | null = null;

        if (requestId) {
          reqRow = queryOne(
            `SELECT id, request_ref, student_id, block_id, exit_date, expected_return_date, reason, explanation, emergency_contact, status
             FROM mawcha_requests WHERE id = ?`,
            [requestId]
          ) || null;
          if (!reqRow) {
            throw Object.assign(new Error('Mawcha request not found.'), { statusCode: 404 });
          }
          if (reqRow.status !== 'PENDING_PROCTOR_APPROVAL') {
            throw Object.assign(new Error(`This request cannot be issued because its status is ${reqRow.status}.`), { statusCode: 409 });
          }
          studentId = reqRow.student_id;
          if (!exitDate) exitDate = reqRow.exit_date;
          if (!expectedReturnDate && reqRow.expected_return_date) expectedReturnDate = reqRow.expected_return_date;
          if (!reason) reason = reqRow.reason;
          if (!explanation) explanation = reqRow.explanation;
          if (!emergencyContact) emergencyContact = reqRow.emergency_contact;
        }

        if (!studentId) {
          throw Object.assign(new Error('Student selection is required.'), { statusCode: 400 });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(exitDate)) {
          throw Object.assign(new Error('A valid exit date (YYYY-MM-DD) is required.'), { statusCode: 400 });
        }
        if (expectedReturnDate) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedReturnDate) || expectedReturnDate <= exitDate) {
            throw Object.assign(new Error('Expected return date must be later than the exit date.'), { statusCode: 400 });
          }
        }
        if (!(SU_DATA.mawchaReasons as readonly string[]).includes(reason)) {
          throw Object.assign(new Error('Please select a valid Mawcha reason.'), { statusCode: 400 });
        }

        const student = queryOne<{
          id: number;
          user_id: number | null;
          student_id: string;
          normalized_student_id: string;
          full_name: string;
          entry_year: number;
          gender: string;
          college: string;
          department: string;
          program: string;
          admission_status: string;
          status: string;
          block_id: number | null;
          room_id: number | null;
          bed_id: number | null;
        }>(`SELECT * FROM students WHERE id = ?`, [studentId]);

        if (!student || student.status !== 'Active') {
          throw Object.assign(new Error('Student account must be Active to receive a Mawcha pass.'), { statusCode: 400 });
        }
        if (!student.block_id || !student.room_id) {
          throw Object.assign(new Error('Student has no valid dormitory accommodation assignment.'), { statusCode: 400 });
        }
        if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, student.block_id)) {
          throw Object.assign(new Error('You may only issue Mawcha passes for students in your assigned blocks.'), { statusCode: 403 });
        }

        // Prevent conflicting active Mawcha pass
        const existingPass = queryOne<{ pass_code: string; status: string }>(
          `SELECT pass_code, status FROM mawcha_passes WHERE student_id = ? AND status IN ('ISSUED', 'EXITED')`,
          [student.id]
        );
        if (existingPass) {
          throw Object.assign(
            new Error(`Student already has an active Mawcha pass (${existingPass.pass_code}, status: ${existingPass.status}).`),
            { statusCode: 409 }
          );
        }

        // Revalidate mandatory Property Clearance record belongs to this student and is CLEARED
        const clearance = queryOne<{
          id: number;
          student_id: number;
          overall_status: string;
          override_used: number;
        }>(
          `SELECT id, student_id, overall_status, override_used FROM property_clearance_records WHERE id = ?`,
          [clearanceId]
        );
        if (!clearance || clearance.student_id !== student.id) {
          throw Object.assign(new Error('Valid property clearance record for this student not found.'), { statusCode: 400 });
        }
        if (clearance.overall_status !== 'CLEARED') {
          throw Object.assign(
            new Error(`Cannot issue Mawcha: property clearance status is ${clearance.overall_status}. Resolve damaged/missing items or obtain an authorized Admin override.`),
            { statusCode: 400 }
          );
        }

        const nowDate = new Date();
        const nowIso = nowDate.toISOString();
        const passCode = generateNextPassCode();
        const nonce = crypto.randomBytes(16).toString('hex');
        const rawToken = deriveVerificationToken(passCode, nonce);
        const tokenHash = hashToken(rawToken);
        const expiresAt = new Date(Math.max(nowDate.getTime(), new Date(`${exitDate}T23:59:59+03:00`).getTime()) + validityHours * 3600 * 1000).toISOString();

        const ins = execute(
          `INSERT INTO mawcha_passes
             (pass_code, verification_token_hash, token_nonce, student_id, request_id, clearance_id,
              block_id, room_id, bed_id, issued_by_proctor_id, issued_by_user_id, issued_at,
              exit_date, expected_return_date, valid_from, expires_at, reason, explanation, emergency_contact, status,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ISSUED', ?, ?)`,
          [
            passCode,
            tokenHash,
            nonce,
            student.id,
            reqRow?.id ?? null,
            clearance.id,
            student.block_id,
            student.room_id,
            student.bed_id,
            req.user!.proctor_id,
            req.user!.id,
            nowIso,
            exitDate,
            expectedReturnDate || null,
            nowIso,
            expiresAt,
            reason,
            explanation,
            emergencyContact,
            nowIso,
            nowIso,
          ]
        );

        if (reqRow) {
          execute(
            `UPDATE mawcha_requests SET status = 'APPROVED', reviewed_by_user_id = ?, reviewed_at = ?, updated_at = ? WHERE id = ?`,
            [req.user!.id, nowIso, nowIso, reqRow.id]
          );
        }

        if (student.user_id) {
          createInAppNotification({
            userId: student.user_id,
            roleTarget: 'user',
            type: 'MAWCHA_ISSUED',
            title: 'Mawcha Exit Pass Issued',
            message: `Your official Mawcha pass ${passCode} has been issued for ${exitDate}${expectedReturnDate ? ` (expected return: ${expectedReturnDate})` : ''} — ${reason}. Present this pass at the university main gate according to university exit procedures.`,
          });
        }

        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: reqRow ? 'MAWCHA_ISSUED_FROM_REQUEST' : 'MAWCHA_ISSUED_DIRECT',
          entityType: 'mawcha_pass',
          entityId: passCode,
          ipAddress: getClientIp(req),
          description: `Issued Mawcha ${passCode} to ${student.student_id} (${reason}, exit ${exitDate}${expectedReturnDate ? `, return ${expectedReturnDate}` : ''}, clearance #${clearance.id}${clearance.override_used ? ' [Admin Override]' : ''}). Note: Attendance NOT modified until campus exit is recorded.`,
        });

        const fullRow = queryOne<Record<string, unknown>>(
          `SELECT mp.*, s.student_id AS display_student_id, s.normalized_student_id, s.full_name AS student_name,
                  s.entry_year, s.gender, s.college, s.department, s.program, s.admission_status,
                  b.block_code, b.name AS block_name, r.room_number, bd.bed_number,
                  iu.login_id AS issued_by_login_id, iu.full_name AS issued_by_name,
                  pcr.overall_status AS clearance_status, pcr.override_used AS clearance_override_used,
                  pcr.inspected_at AS clearance_inspected_at
           FROM mawcha_passes mp
           JOIN students s ON s.id = mp.student_id
           JOIN blocks b ON b.id = mp.block_id
           JOIN rooms r ON r.id = mp.room_id
           LEFT JOIN beds bd ON bd.id = mp.bed_id
           JOIN users iu ON iu.id = mp.issued_by_user_id
           JOIN property_clearance_records pcr ON pcr.id = mp.clearance_id
           WHERE mp.id = ?`,
          [ins.lastInsertRowid]
        )!;
        return hydratePass(fullRow, true, baseUrl);
      });

      res.status(201).json({
        ok: true,
        message: `Mawcha pass ${(issued as { pass_code: string }).pass_code} issued successfully.`,
        pass: issued,
      });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode;
      if (sc && err instanceof Error) {
        res.status(sc).json({ error: err.message });
        return;
      }
      console.error('[mawcha:issue]', err);
      res.status(500).json({ error: 'Failed to issue Mawcha pass.' });
    }
  });

  // Mark student as RETURNED (stops future automatic Mawcha Permission attendance)
  app.post('/api/mawcha/passes/:id/return', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const remarks = typeof req.body?.remarks === 'string' ? req.body.remarks.trim().slice(0, 400) : '';
    const pass = queryOne<{
      id: number;
      pass_code: string;
      student_id: number;
      block_id: number;
      status: string;
    }>(`SELECT id, pass_code, student_id, block_id, status FROM mawcha_passes WHERE id = ?`, [id]);

    if (!pass) {
      res.status(404).json({ error: 'Mawcha pass not found.' });
      return;
    }
    if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, pass.block_id)) {
      res.status(403).json({ error: 'You cannot confirm returns for students outside your assigned blocks.' });
      return;
    }
    if (pass.status !== 'EXITED') {
      res.status(409).json({ error: `Only EXITED passes can be marked returned (current status: ${pass.status}).` });
      return;
    }

    const now = new Date().toISOString();
    const stu = queryOne<{ user_id: number | null; student_id: string }>(`SELECT user_id, student_id FROM students WHERE id = ?`, [pass.student_id]);
    withTransaction(() => {
      const r = execute(
        `UPDATE mawcha_passes
         SET status = 'RETURNED', returned_at = ?, returned_by_user_id = ?, return_confirmed_by_role = ?, return_remarks = ?, updated_at = ?
         WHERE id = ? AND status = 'EXITED'`,
        [now, req.user!.id, req.user!.role, remarks, now, id]
      );
      if (r.changes === 0) {
        throw Object.assign(new Error('Pass was already updated by another action.'), { statusCode: 409 });
      }
      if (stu?.user_id) {
        createInAppNotification({
          userId: stu.user_id,
          roleTarget: 'user',
          type: 'MAWCHA_RETURNED',
          title: 'Campus Return Confirmed',
          message: `Your return for Mawcha pass ${pass.pass_code} was recorded. Normal nightly attendance has resumed.`,
        });
      }
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'MAWCHA_RETURN_CONFIRMED',
        entityType: 'mawcha_pass',
        entityId: pass.pass_code,
        ipAddress: getClientIp(req),
        description: `Confirmed campus return of ${stu?.student_id || pass.student_id} on ${pass.pass_code} (by ${req.user!.role}). Normal nightly attendance resumed.${remarks ? ` Remarks: ${remarks}` : ''}`,
      });
    });

    res.json({ ok: true, status: 'RETURNED', returned_at: now });
  });

  // Admin-only audited correction for an erroneous return mark (reopens EXITED status)
  app.post('/api/mawcha/passes/:id/correct-return', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 400) : '';
    if (reason.length < 5) {
      res.status(400).json({ error: 'Correction reason is required (at least 5 characters).' });
      return;
    }
    const pass = queryOne<{ id: number; pass_code: string; student_id: number; status: string; returned_at: string | null }>(
      `SELECT id, pass_code, student_id, status, returned_at FROM mawcha_passes WHERE id = ?`,
      [id]
    );
    if (!pass) {
      res.status(404).json({ error: 'Mawcha pass not found.' });
      return;
    }
    if (pass.status !== 'RETURNED') {
      res.status(409).json({ error: `Only RETURNED passes can be corrected back to EXITED (current status: ${pass.status}).` });
      return;
    }
    const now = new Date().toISOString();
    withTransaction(() => {
      const r = execute(
        `UPDATE mawcha_passes
         SET status = 'EXITED', returned_at = NULL, returned_by_user_id = NULL, return_confirmed_by_role = '', return_remarks = ?, updated_at = ?
         WHERE id = ? AND status = 'RETURNED'`,
        [`Admin return correction: ${reason}`, now, id]
      );
      if (r.changes === 0) {
        throw Object.assign(new Error('Pass status was already modified.'), { statusCode: 409 });
      }
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'MAWCHA_RETURN_CORRECTED',
        entityType: 'mawcha_pass',
        entityId: pass.pass_code,
        ipAddress: getClientIp(req),
        description: `Admin reversed erroneous return mark (was ${pass.returned_at || 'unknown'}) for ${pass.pass_code}. Reason: ${reason}`,
      });
    });
    res.json({ ok: true, status: 'EXITED' });
  });

  // Cancel / Revoke a pass (Admin: any block; Proctor: assigned blocks only; mandatory reason)
  app.post('/api/mawcha/passes/:id/cancel', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (reason.length < 3) {
      res.status(400).json({ error: 'Cancellation reason is mandatory (at least 3 characters).' });
      return;
    }
    const pass = queryOne<{ id: number; pass_code: string; student_id: number; block_id: number; status: string }>(
      `SELECT id, pass_code, student_id, block_id, status FROM mawcha_passes WHERE id = ?`,
      [id]
    );
    if (!pass) {
      res.status(404).json({ error: 'Mawcha pass not found.' });
      return;
    }
    if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, pass.block_id)) {
      res.status(403).json({ error: 'You cannot cancel Mawcha passes outside your assigned blocks.' });
      return;
    }
    if (pass.status !== 'ISSUED') {
      res.status(409).json({ error: `Cannot cancel a pass in status ${pass.status}.` });
      return;
    }
    const now = new Date().toISOString();
    const stu = queryOne<{ user_id: number | null; student_id: string }>(`SELECT user_id, student_id FROM students WHERE id = ?`, [pass.student_id]);
    withTransaction(() => {
      const r = execute(
        `UPDATE mawcha_passes
         SET status = 'CANCELLED', cancellation_reason = ?, cancelled_by_user_id = ?, cancelled_by_role = ?, cancelled_at = ?, updated_at = ?
         WHERE id = ? AND status = 'ISSUED'`,
        [reason, req.user!.id, req.user!.role, now, now, id]
      );
      if (r.changes === 0) {
        throw Object.assign(new Error('Pass status changed concurrently and could not be cancelled.'), { statusCode: 409 });
      }
      if (stu?.user_id) {
        createInAppNotification({
          userId: stu.user_id,
          roleTarget: 'user',
          type: 'MAWCHA_CANCELLED',
          title: 'Mawcha Pass Cancelled',
          message: `Your Mawcha pass ${pass.pass_code} was cancelled by ${req.user!.role === 'admin' ? 'Admin' : 'your Proctor'}. Reason: ${reason}.`,
        });
      }
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'MAWCHA_PASS_CANCELLED',
        entityType: 'mawcha_pass',
        entityId: pass.pass_code,
        ipAddress: getClientIp(req),
        description: `Cancelled Mawcha pass ${pass.pass_code} for ${stu?.student_id || pass.student_id} (by ${req.user!.role}). Reason: ${reason}`,
      });
    });
    res.json({ ok: true, status: 'CANCELLED', cancellation_reason: reason });
  });

  // =========================================================
  // INTERNAL ADMIN & PROCTOR PASS VERIFICATION (READ-ONLY)
  // No public/gate portal and no Gate Security role.
  // =========================================================
  app.get('/api/mawcha/verify/:passCode', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    const requestId = newRequestId();
    const startMs = Date.now();
    const ip = getClientIp(req);
    const passCode = String(req.params.passCode || '').trim().toUpperCase();
    const presentedToken = typeof req.query.t === 'string' ? req.query.t.trim() : '';

    if (isVerifyRateLimited(`${req.user!.id}:${ip}`)) {
      logStructured({
        level: 'warn',
        requestId,
        endpoint: '/api/mawcha/verify',
        status: 429,
        category: 'rate_limit',
        message: 'Mawcha verification rate limit reached',
        durationMs: Date.now() - startMs,
      });
      res.status(429).json({
        state: 'INVALID',
        indicator: 'RATE LIMITED',
        reason: 'Too many verification scans in a short time. Please wait a moment and try again.',
        requestId,
      });
      return;
    }

    if (!PASS_CODE_FORMAT.test(passCode)) {
      logStructured({
        level: 'warn',
        requestId,
        endpoint: '/api/mawcha/verify',
        status: 400,
        category: 'validation',
        message: 'Malformed pass code submitted',
        durationMs: Date.now() - startMs,
      });
      res.status(400).json({
        state: 'INVALID',
        indicator: 'INVALID CODE FORMAT',
        reason: 'Pass code format is invalid. Please check the code and try again.',
        requestId,
      });
      return;
    }

    try {
      expireStaleMawchaPasses();

    const row = queryOne<{
      id: number;
      pass_code: string;
      verification_token_hash: string;
      block_id: number;
      status: string;
      exit_date: string;
      expected_return_date: string | null;
      reason: string;
      expires_at: string;
      gate_exited_at: string | null;
      returned_at: string | null;
      cancellation_reason: string;
      student_name: string;
      display_student_id: string;
      entry_year: number;
      gender: string;
      block_code: string;
      room_number: string;
      bed_number: number | null;
      proctor_login_id: string;
      proctor_name: string;
      clearance_status: string;
    }>(
      `SELECT mp.id, mp.pass_code, mp.verification_token_hash, mp.block_id, mp.status,
              mp.exit_date, mp.expected_return_date, mp.reason, mp.expires_at,
              mp.gate_exited_at, mp.returned_at, mp.cancellation_reason,
              s.full_name AS student_name, s.student_id AS display_student_id, s.entry_year, s.gender,
              b.block_code, r.room_number, bd.bed_number,
              iu.login_id AS proctor_login_id, iu.full_name AS proctor_name,
              pcr.overall_status AS clearance_status
       FROM mawcha_passes mp
       JOIN students s ON s.id = mp.student_id
       JOIN blocks b ON b.id = mp.block_id
       JOIN rooms r ON r.id = mp.room_id
       LEFT JOIN beds bd ON bd.id = mp.bed_id
       JOIN users iu ON iu.id = mp.issued_by_user_id
       JOIN property_clearance_records pcr ON pcr.id = mp.clearance_id
       WHERE UPPER(mp.pass_code) = ?`,
      [passCode]
    );

    if (!row) {
      logVerificationEvent({
        passId: null,
        passCodeAttempted: passCode,
        result: 'INVALID',
        gateUserId: req.user!.id,
        gateLabel: `${req.user!.login_id} (${req.user!.role})`,
        ipAddress: ip,
        note: 'Internal verification lookup: pass not found.',
      });
      res.status(404).json({
        state: 'INVALID',
        indicator: 'INVALID / CANCELLED / EXPIRED',
        reason: 'Pass not found.',
      });
      return;
    }

    // Strict block-level authorization for Proctors
    if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, row.block_id)) {
      logVerificationEvent({
        passId: row.id,
        passCodeAttempted: passCode,
        result: 'FORBIDDEN_BLOCK',
        gateUserId: req.user!.id,
        gateLabel: `${req.user!.login_id} (proctor)`,
        ipAddress: ip,
        note: `Blocked verification attempt outside assigned block (${row.block_code}).`,
      });
      res.status(403).json({
        error: `Access denied: you are not assigned to Block ${row.block_code}.`,
        state: 'INVALID',
      });
      return;
    }

    // If a QR token is supplied, verify it strictly against stored SHA-256 hash
    if (presentedToken && !timingSafeHexEqual(hashToken(presentedToken), row.verification_token_hash)) {
      logVerificationEvent({
        passId: row.id,
        passCodeAttempted: passCode,
        result: 'INVALID_TOKEN',
        gateUserId: req.user!.id,
        gateLabel: `${req.user!.login_id} (${req.user!.role})`,
        ipAddress: ip,
        note: 'QR verification token mismatch.',
      });
      res.status(403).json({
        state: 'INVALID',
        indicator: 'INVALID / CANCELLED / EXPIRED',
        reason: 'Invalid QR verification token.',
      });
      return;
    }

    const basePassDetails = {
      id: row.id,
      pass_code: row.pass_code,
      student_name: row.student_name,
      student_id: row.display_student_id,
      entry_year: row.entry_year,
      gender: row.gender,
      block_code: row.block_code,
      room_number: row.room_number,
      bed_number: row.bed_number,
      exit_date: row.exit_date,
      expected_return_date: row.expected_return_date,
      reason: row.reason,
      issuer_id: row.proctor_login_id,
      issuer_name: row.proctor_name,
      clearance_status: row.clearance_status,
      expires_at: row.expires_at,
      status: row.status,
      gate_exited_at: row.gate_exited_at,
      returned_at: row.returned_at,
      cancellation_reason: row.cancellation_reason,
    };

    if (row.status === 'EXITED') {
      logVerificationEvent({
        passId: row.id,
        passCodeAttempted: passCode,
        result: 'ALREADY_USED',
        gateUserId: req.user!.id,
        gateLabel: `${req.user!.login_id} (${req.user!.role})`,
        ipAddress: ip,
        note: 'Verified active EXITED pass (read-only lookup).',
      });
      res.json({
        state: 'ALREADY_USED',
        indicator: 'ALREADY USED / EXITED',
        gate_exited_at: row.gate_exited_at,
        status: row.status,
        pass: basePassDetails,
      });
      return;
    }

    if (row.status === 'RETURNED') {
      logVerificationEvent({
        passId: row.id,
        passCodeAttempted: passCode,
        result: 'RETURNED',
        gateUserId: req.user!.id,
        gateLabel: `${req.user!.login_id} (${req.user!.role})`,
        ipAddress: ip,
        note: 'Verified RETURNED pass (read-only lookup).',
      });
      res.json({
        state: 'RETURNED',
        indicator: 'RETURNED',
        gate_exited_at: row.gate_exited_at,
        returned_at: row.returned_at,
        status: row.status,
        pass: basePassDetails,
      });
      return;
    }

    if (row.status === 'CANCELLED' || row.status === 'EXPIRED') {
      logVerificationEvent({
        passId: row.id,
        passCodeAttempted: passCode,
        result: row.status,
        gateUserId: req.user!.id,
        gateLabel: `${req.user!.login_id} (${req.user!.role})`,
        ipAddress: ip,
        note: `Internal lookup on ${row.status} pass.`,
      });
      res.json({
        state: 'INVALID',
        indicator: 'INVALID / CANCELLED / EXPIRED',
        reason: row.status === 'CANCELLED' ? `Pass cancelled / revoked.${row.cancellation_reason ? ` Reason: ${row.cancellation_reason}` : ''}` : 'Pass expired.',
        status: row.status,
        pass: basePassDetails,
      });
      return;
    }

    // Valid ISSUED pass — strictly read-only lookup (does NOT mark EXITED)
    logVerificationEvent({
      passId: row.id,
      passCodeAttempted: passCode,
      result: 'VALID',
      gateUserId: req.user!.id,
      gateLabel: `${req.user!.login_id} (${req.user!.role})`,
      ipAddress: ip,
      note: `Internal verification passed (${presentedToken ? 'QR token verified' : 'manual lookup'}).`,
    });
    res.json({
      state: 'VALID',
      indicator: 'VALID — PASS ISSUED',
      token_verified: Boolean(presentedToken),
      status: row.status,
      pass: basePassDetails,
    });
    } catch (err) {
      const memErr = isMemoryError(err);
      logStructured({
        level: 'error',
        requestId,
        endpoint: '/api/mawcha/verify',
        status: memErr ? 503 : 500,
        category: memErr ? 'memory_pressure' : 'server_error',
        message: err instanceof Error ? err.message : 'Verification failed',
        durationMs: Date.now() - startMs,
      });
      res.status(memErr ? 503 : 500).json({
        state: 'INVALID',
        indicator: memErr ? 'SERVICE BUSY' : 'VERIFICATION ERROR',
        reason: memErr
          ? 'The server is temporarily under memory pressure. Please retry in a moment.'
          : 'Unable to verify pass right now. Please try again.',
        requestId,
      });
    }
  });

  // Separate atomic single-use Exit Recording operation (Admin: any block; Proctor: assigned blocks only)
  app.post('/api/mawcha/passes/:id/exit', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    try {
      expireStaleMawchaPasses();
      const id = Number(req.params.id);
      const ip = getClientIp(req);

      const outcome = withTransaction(() => {
        const row = queryOne<{
          id: number;
          pass_code: string;
          student_id: number;
          block_id: number;
          status: string;
          gate_exited_at: string | null;
        }>(
          `SELECT id, pass_code, student_id, block_id, status, gate_exited_at
           FROM mawcha_passes WHERE id = ?`,
          [id]
        );
        if (!row) {
          throw Object.assign(new Error('Mawcha pass not found.'), { statusCode: 404, state: 'INVALID' });
        }
        if (req.user!.role === 'proctor' && !canAccessBlock(req.user!, row.block_id)) {
          throw Object.assign(new Error('You cannot record exits for students outside your assigned blocks.'), { statusCode: 403, state: 'INVALID' });
        }
        if (row.status === 'EXITED' || row.status === 'RETURNED') {
          throw Object.assign(new Error('Pass has already been used for campus exit.'), {
            statusCode: 409,
            state: 'ALREADY_USED',
            gate_exited_at: row.gate_exited_at,
          });
        }
        if (row.status !== 'ISSUED') {
          throw Object.assign(new Error(`Pass is ${row.status.toLowerCase()} and cannot be marked exited.`), {
            statusCode: 409,
            state: 'INVALID',
          });
        }

        const nowIso = new Date().toISOString();
        const upd = execute(
          `UPDATE mawcha_passes
           SET status = 'EXITED', gate_exited_at = ?, gate_verified_by_user_id = ?, gate_verified_by_label = ?, exit_recorded_by_role = ?, updated_at = ?
           WHERE id = ? AND status = 'ISSUED'`,
          [nowIso, req.user!.id, req.user!.login_id, req.user!.role, nowIso, row.id]
        );
        if (upd.changes !== 1) {
          throw Object.assign(new Error('Pass was already marked exited concurrently.'), {
            statusCode: 409,
            state: 'ALREADY_USED',
          });
        }

        logVerificationEvent({
          passId: row.id,
          passCodeAttempted: row.pass_code,
          result: 'EXITED_RECORDED',
          gateUserId: req.user!.id,
          gateLabel: `${req.user!.login_id} (${req.user!.role})`,
          ipAddress: ip,
          note: `Campus exit recorded at ${nowIso}.`,
        });

        const stu = queryOne<{ user_id: number | null; student_id: string }>(`SELECT user_id, student_id FROM students WHERE id = ?`, [row.student_id]);
        if (stu?.user_id) {
          createInAppNotification({
            userId: stu.user_id,
            roleTarget: 'user',
            type: 'MAWCHA_EXITED',
            title: 'Campus Exit Recorded',
            message: `Your exit on Mawcha pass ${row.pass_code} was recorded. Nightly attendance will default to Permission until your return is confirmed.`,
          });
        }

        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'MAWCHA_EXIT_RECORDED',
          entityType: 'mawcha_pass',
          entityId: row.pass_code,
          ipAddress: ip,
          description: `Recorded campus exit for ${stu?.student_id || row.student_id} on ${row.pass_code} (by ${req.user!.role}) at ${nowIso}.`,
        });

        return { pass_code: row.pass_code, status: 'EXITED', gate_exited_at: nowIso };
      });

      res.json({ ok: true, state: 'EXITED', message: 'Campus exit recorded successfully.', ...outcome });
    } catch (err) {
      const sc = (err as { statusCode?: number; state?: string; gate_exited_at?: string })?.statusCode;
      if (sc && err instanceof Error) {
        res.status(sc).json({
          error: err.message,
          state: (err as { state?: string }).state || 'INVALID',
          gate_exited_at: (err as { gate_exited_at?: string }).gate_exited_at || null,
        });
        return;
      }
      console.error('[mawcha:exit]', err);
      res.status(500).json({ error: 'Unable to record campus exit.' });
    }
  });

  // =========================================================
  // ADMIN & PROCTOR: EVENTS, SETTINGS & EXPORTS
  // =========================================================
  app.get('/api/mawcha/events', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    const isAdmin = req.user!.role === 'admin';
    const scoped = isAdmin ? null : req.user!.assigned_block_ids;
    const events = isAdmin
      ? queryAll(
          `SELECT mve.*, mp.block_id, b.block_code
           FROM mawcha_verification_events mve
           LEFT JOIN mawcha_passes mp ON mp.id = mve.pass_id
           LEFT JOIN blocks b ON b.id = mp.block_id
           ORDER BY mve.id DESC LIMIT 200`
        )
      : scoped && scoped.length > 0
        ? queryAll(
            `SELECT mve.*, mp.block_id, b.block_code
             FROM mawcha_verification_events mve
             JOIN mawcha_passes mp ON mp.id = mve.pass_id
             JOIN blocks b ON b.id = mp.block_id
             WHERE mp.block_id IN (${scoped.map(() => '?').join(',')})
             ORDER BY mve.id DESC LIMIT 150`,
            scoped
          )
        : [];
    res.json({ events });
  });

  app.put('/api/mawcha/settings', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const defaultHours = Math.min(720, Math.max(1, Number(req.body?.default_validity_hours || 72)));
    const maxDays = Math.min(180, Math.max(1, Number(req.body?.max_pass_days || 30)));
    const tz = typeof req.body?.university_timezone === 'string' && req.body.university_timezone.trim()
      ? req.body.university_timezone.trim().slice(0, 64)
      : SU_DATA.universityTimezone;
    const cutoffHour = Math.min(23, Math.max(0, Number(req.body?.attendance_cutoff_hour ?? 21)));
    const now = new Date().toISOString();
    execute(
      `UPDATE mawcha_settings
       SET default_validity_hours = ?, max_pass_days = ?, university_timezone = ?, attendance_cutoff_hour = ?, updated_at = ?
       WHERE id = 1`,
      [defaultHours, maxDays, tz, cutoffHour, now]
    );
    logAudit({
      userId: req.user!.id,
      loginId: req.user!.login_id,
      action: 'MAWCHA_SETTINGS_UPDATED',
      entityType: 'mawcha_settings',
      entityId: 1,
      ipAddress: getClientIp(req),
      description: `Updated Mawcha settings: validity=${defaultHours}h, maxDays=${maxDays}, tz=${tz}, cutoffHour=${cutoffHour}.`,
    });
    res.json({ ok: true, settings: getMawchaSettings() });
  });

  app.get('/api/mawcha/export/:type', requireAuth, requireRole('admin', 'proctor'), (req: AuthedRequest, res: Response) => {
    const type = String(req.params.type || 'passes');
    const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toUpperCase() : '';
    const blockFilter = req.query.block_id ? Number(req.query.block_id) : null;
    const fromDate = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '';
    const toDate = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '';

    const isAdmin = req.user!.role === 'admin';
    const scoped = isAdmin ? null : req.user!.assigned_block_ids;
    if (blockFilter && !isAdmin && !canAccessBlock(req.user!, blockFilter)) {
      res.status(403).json({ error: 'You cannot export records for blocks outside your assignment.' });
      return;
    }

    const buildExportWhere = (alias: string, dateCol: string) => {
      const clauses: string[] = ['1=1'];
      const params: SqlValue[] = [];
      if (scoped !== null) {
        if (scoped.length === 0) clauses.push('1=0');
        else {
          clauses.push(`${alias}.block_id IN (${scoped.map(() => '?').join(',')})`);
          params.push(...scoped);
        }
      }
      if (blockFilter) {
        clauses.push(`${alias}.block_id = ?`);
        params.push(blockFilter);
      }
      if (statusFilter) {
        if (statusFilter === 'PENDING' && alias === 'mr') {
          clauses.push(`${alias}.status = 'PENDING_PROCTOR_APPROVAL'`);
        } else {
          clauses.push(`${alias}.status = ?`);
          params.push(statusFilter);
        }
      }
      if (fromDate) {
        clauses.push(`${alias}.${dateCol} >= ?`);
        params.push(fromDate);
      }
      if (toDate) {
        clauses.push(`${alias}.${dateCol} <= ?`);
        params.push(toDate);
      }
      return { sql: clauses.join(' AND '), params };
    };

    let headers: string[] = [];
    let rows: unknown[][] = [];

    if (type === 'requests') {
      const w = buildExportWhere('mr', 'exit_date');
      const data = queryAll<Record<string, unknown>>(
        `SELECT mr.request_ref, s.student_id, s.full_name, s.entry_year, s.gender, b.block_code, r.room_number,
                mr.exit_date, mr.expected_return_date, mr.reason, mr.status, mr.submitted_at, mr.rejection_reason
         FROM mawcha_requests mr JOIN students s ON s.id = mr.student_id JOIN blocks b ON b.id = mr.block_id JOIN rooms r ON r.id = mr.room_id
         WHERE ${w.sql} ORDER BY mr.id DESC`,
        w.params
      );
      headers = ['Request Ref', 'Student ID', 'Full Name', 'Batch', 'Gender', 'Block', 'Dorm', 'Exit Date', 'Expected Return Date', 'Reason', 'Status', 'Submitted At', 'Rejection Reason'];
      rows = data.map((d) => [d.request_ref, d.student_id, d.full_name, d.entry_year, d.gender, d.block_code, d.room_number, d.exit_date, d.expected_return_date || '', d.reason, d.status, d.submitted_at, d.rejection_reason]);
    } else if (type === 'clearances') {
      const w = buildExportWhere('pcr', 'inspected_at');
      const data = queryAll<Record<string, unknown>>(
        `SELECT pcr.id, s.student_id, s.full_name, b.block_code, r.room_number, pcr.overall_status, pcr.override_used, pcr.override_reason, u.login_id AS inspected_by, pcr.inspected_at
         FROM property_clearance_records pcr JOIN students s ON s.id = pcr.student_id JOIN blocks b ON b.id = pcr.block_id JOIN rooms r ON r.id = pcr.room_id JOIN users u ON u.id = pcr.inspected_by_user_id
         WHERE ${w.sql} ORDER BY pcr.id DESC`,
        w.params
      );
      headers = ['Clearance ID', 'Student ID', 'Full Name', 'Block', 'Dorm', 'Overall Status', 'Override Used', 'Override Reason', 'Inspected By', 'Inspected At'];
      rows = data.map((d) => [d.id, d.student_id, d.full_name, d.block_code, d.room_number, d.overall_status, d.override_used ? 'YES' : 'NO', d.override_reason, d.inspected_by, d.inspected_at]);
    } else {
      const w = buildExportWhere('mp', 'exit_date');
      const data = queryAll<Record<string, unknown>>(
        `SELECT mp.pass_code, s.student_id, s.full_name, s.entry_year, s.gender, b.block_code, r.room_number, bd.bed_number,
                mp.exit_date, mp.expected_return_date, mp.reason, mp.status,
                iu.login_id AS issued_by, mp.issued_at, mp.gate_exited_at, mp.gate_verified_by_label, mp.returned_at, mp.cancellation_reason
         FROM mawcha_passes mp
         JOIN students s ON s.id = mp.student_id
         JOIN blocks b ON b.id = mp.block_id
         JOIN rooms r ON r.id = mp.room_id
         LEFT JOIN beds bd ON bd.id = mp.bed_id
         JOIN users iu ON iu.id = mp.issued_by_user_id
         WHERE ${w.sql} ORDER BY mp.id DESC`,
        w.params
      );
      headers = [
        'Pass Code', 'Student ID', 'Full Name', 'Batch', 'Gender', 'Block', 'Dorm', 'Bed',
        'Exit Date', 'Expected Return Date', 'Reason', 'Status',
        'Issuing Authority', 'Issued At', 'Exit Recorded At', 'Exit Recorded By', 'Returned At', 'Cancellation Reason',
      ];
      rows = data.map((d) => [
        d.pass_code, d.student_id, d.full_name, d.entry_year, d.gender, d.block_code, d.room_number, d.bed_number ?? '',
        d.exit_date, d.expected_return_date || '', d.reason, d.status,
        d.issued_by, d.issued_at, d.gate_exited_at || '', d.gate_verified_by_label || '', d.returned_at || '', d.cancellation_reason || '',
      ]);
    }

    if (format === 'xlsx') {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
      XLSX.utils.book_append_sheet(wb, ws, `Mawcha_${type}`);
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="mawcha_${type}.xlsx"`);
      res.send(buf);
      return;
    }

    const csv = toCsv(headers, rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="mawcha_${type}.csv"`);
    res.send(csv);
  });
}
