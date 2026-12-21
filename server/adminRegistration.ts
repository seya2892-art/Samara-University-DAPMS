import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import {
  queryAll,
  queryOne,
  execute,
  withTransaction,
  getTodayDate,
  getFloorRangesForBlock,
} from './db.ts';
import {
  hashPassword,
  hashToken,
  revokeAllUserSessions,
  getRateLimitKey,
  isRateLimited,
  recordFailedLogin,
  clearFailedLogins,
  getClientIp,
  logAudit,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from './auth.ts';
import { parseCsv, toCsv } from './csv.ts';
import {
  validateActiveBatchStudentId,
  STUDENT_ID_MESSAGES,
} from './studentId.ts';
import {
  upsertStudentRegistry,
  ensureDefaultStudentServices,
  restrictAllServicesForStudent,
  getStudentServices,
  getStudentServiceSummary,
} from './serviceAccess.ts';

function validateGenderBlockLocal(gender: string, blockNumber: number): string | null {
  if (gender === 'Female' && (blockNumber < 1 || blockNumber > 10)) {
    return 'Female students can only be assigned to Blocks B1–B10.';
  }
  if (gender === 'Male' && (blockNumber < 11 || blockNumber > 25)) {
    return 'Male students can only be assigned to Blocks B11–B25.';
  }
  return null;
}

function sendError(res: Response, err: unknown, fallback = 'Database error.'): void {
  const msg = err instanceof Error ? err.message : '';
  if (/UNIQUE constraint/i.test(msg) || /Duplicate entry/i.test(msg)) {
    if (/active_bed_key/i.test(msg) || /bed_id/i.test(msg)) {
      res.status(409).json({ error: 'Selected bed is already occupied by another active student.' });
      return;
    }
    if (/normalized_student_id|student_id|login_id|active_student_key/i.test(msg)) {
      res.status(409).json({ error: STUDENT_ID_MESSAGES.DUPLICATE });
      return;
    }
    res.status(409).json({ error: 'A conflicting record already exists.' });
    return;
  }
  if (msg.startsWith('VALIDATION:')) {
    res.status(400).json({ error: msg.slice('VALIDATION:'.length) });
    return;
  }
  if (msg.startsWith('CONFLICT:')) {
    res.status(409).json({ error: msg.slice('CONFLICT:'.length) });
    return;
  }
  if (msg.startsWith('NOT_FOUND:')) {
    res.status(404).json({ error: msg.slice('NOT_FOUND:'.length) });
    return;
  }
  console.error('[adminRegistration]', err);
  res.status(500).json({ error: fallback });
}

function normalizeDormInput(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (/^\d+$/.test(trimmed)) return `Dorm ${Number(trimmed)}`;
  if (/^dorm\s+\d+$/i.test(trimmed)) return `Dorm ${Number(trimmed.replace(/\D+/g, ''))}`;
  return trimmed;
}

function generateActivationToken(studentDbId: number, userId: number, adminUserId: number, ttlHours = 72): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(24).toString('base64url');
  const tokenHash = hashToken(token);
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000).toISOString();
  // Invalidate any prior unused tokens for this student so only the latest single-use token works
  execute(`DELETE FROM student_activation_tokens WHERE student_id = ? AND used_at IS NULL`, [studentDbId]);
  execute(
    `INSERT INTO student_activation_tokens (student_id, user_id, token_hash, expires_at, created_by_admin_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [studentDbId, userId, tokenHash, expiresAt, adminUserId, now]
  );
  return { token, expiresAt };
}

interface RawImportRecord {
  rowNumber: number;
  full_name: string;
  student_id: string;
  gender: string;
  college: string;
  department: string;
  program: string;
  admission_status: string;
  block_code: string;
  dorm_number: string;
  bed_number: string;
}

interface ValidatedImportRow {
  rowNumber: number;
  student_id_raw: string;
  normalized_student_id: string;
  entry_year: number | null;
  batch_label: string;
  full_name: string;
  gender: string;
  college: string;
  college_id: number | null;
  department: string;
  department_id: number | null;
  program: string;
  program_id: number | null;
  admission_status: string;
  ad_status_id: number | null;
  block_code: string;
  block_id: number | null;
  floor_id: number | null;
  floor_number: number | null;
  room_id: number | null;
  room_number: string;
  bed_id: number | null;
  bed_number: number;
  valid: boolean;
  error_codes: string[];
  errors: string[];
}

function resolveCatalogRefs(input: {
  college_id?: unknown;
  department_id?: unknown;
  program_id?: unknown;
  ad_status_id?: unknown;
  college?: unknown;
  department?: unknown;
  program?: unknown;
  admission_status?: unknown;
}) {
  const collegeCount = queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM colleges WHERE is_active = 1`)?.c || 0;
  let collegeRow: { id: number; name: string } | null = null;
  let deptRow: { id: number; name: string; college_id: number } | null = null;
  let programRow: { id: number; name: string; department_id: number } | null = null;
  let statusRow: { id: number; name: string } | null = null;

  if (input.college_id) {
    collegeRow = queryOne<{ id: number; name: string }>(`SELECT id, name FROM colleges WHERE id = ? AND is_active = 1`, [Number(input.college_id)]) || null;
  } else if (typeof input.college === 'string' && input.college.trim()) {
    collegeRow = queryOne<{ id: number; name: string }>(
      `SELECT id, name FROM colleges WHERE is_active = 1 AND (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?))`,
      [input.college.trim(), input.college.trim()]
    ) || null;
  }

  if (input.department_id) {
    deptRow = queryOne<{ id: number; name: string; college_id: number }>(`SELECT id, name, college_id FROM departments WHERE id = ? AND is_active = 1`, [Number(input.department_id)]) || null;
  } else if (typeof input.department === 'string' && input.department.trim()) {
    if (collegeRow) {
      deptRow = queryOne<{ id: number; name: string; college_id: number }>(
        `SELECT id, name, college_id FROM departments WHERE college_id = ? AND is_active = 1 AND (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?))`,
        [collegeRow.id, input.department.trim(), input.department.trim()]
      ) || null;
    } else {
      deptRow = queryOne<{ id: number; name: string; college_id: number }>(
        `SELECT id, name, college_id FROM departments WHERE is_active = 1 AND (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?))`,
        [input.department.trim(), input.department.trim()]
      ) || null;
    }
  }

  const deptProgramCount = deptRow
    ? queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM programs WHERE department_id = ? AND is_active = 1`, [deptRow.id])?.c || 0
    : 0;

  if (input.program_id) {
    programRow = queryOne<{ id: number; name: string; department_id: number }>(
      `SELECT id, name, department_id FROM programs WHERE id = ? AND is_active = 1`,
      [Number(input.program_id)]
    ) || null;
  } else if (typeof input.program === 'string' && input.program.trim()) {
    if (deptRow) {
      programRow = queryOne<{ id: number; name: string; department_id: number }>(
        `SELECT id, name, department_id FROM programs WHERE department_id = ? AND is_active = 1 AND LOWER(name) = LOWER(?)`,
        [deptRow.id, input.program.trim()]
      ) || null;
    } else {
      programRow = queryOne<{ id: number; name: string; department_id: number }>(
        `SELECT id, name, department_id FROM programs WHERE is_active = 1 AND LOWER(name) = LOWER(?)`,
        [input.program.trim()]
      ) || null;
    }
  }

  if (input.ad_status_id) {
    statusRow = queryOne<{ id: number; name: string }>(`SELECT id, name FROM admission_statuses WHERE id = ? AND is_active = 1`, [Number(input.ad_status_id)]) || null;
  } else if (typeof input.admission_status === 'string' && input.admission_status.trim()) {
    const raw = input.admission_status.trim();
    statusRow = queryOne<{ id: number; name: string }>(
      `SELECT id, name FROM admission_statuses WHERE is_active = 1 AND (LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?))`,
      [raw, raw]
    ) || null;
    // Allow legacy short/long aliases to match active Regular status
    if (!statusRow && (raw.toLowerCase() === 'regular' || raw.toLowerCase() === 'regular / degree')) {
      statusRow = queryOne<{ id: number; name: string }>(`SELECT id, name FROM admission_statuses WHERE is_active = 1 AND code = 'REG'`) || null;
    }
  }

  const collegeDeptCount = collegeRow
    ? queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM departments WHERE college_id = ? AND is_active = 1`, [collegeRow.id])?.c || 0
    : 0;

  return { collegeCount, collegeDeptCount, deptProgramCount, collegeRow, deptRow, programRow, statusRow };
}

function validateImportRecords(records: RawImportRecord[]): { rows: ValidatedImportRow[] } {
  const seenIds = new Set<string>();
  const seenBeds = new Set<string>();
  const results: ValidatedImportRow[] = [];

  for (const rec of records) {
    const errors: string[] = [];
    const errorCodes: string[] = [];
    const addErr = (code: string, msg: string) => {
      errorCodes.push(code);
      errors.push(msg);
    };

    const rawId = String(rec.student_id || '').trim();
    const idCheck = validateActiveBatchStudentId(rawId);
    let normalizedId = '';
    let entryYear: number | null = null;
    let batchLabel = '';

    if (!rawId) {
      addErr('MISSING_ID', 'Student ID is required.');
    } else if (!idCheck.ok) {
      addErr(idCheck.code, idCheck.message);
    } else {
      normalizedId = idCheck.data.normalizedId;
      entryYear = idCheck.data.entryYear;
      batchLabel = idCheck.data.batchLabel;
      if (seenIds.has(normalizedId)) {
        addErr('DUP_ID_FILE', `Duplicate Student ID in file: "${rawId}" resolves to ${normalizedId}.`);
      } else {
        seenIds.add(normalizedId);
      }
      const existing = queryOne<{ id: number; status: string }>(
        `SELECT id, status FROM students WHERE normalized_student_id = ?`,
        [normalizedId]
      );
      if (existing) {
        if (existing.status !== 'Active') {
          addErr(
            'DEACTIVATED_EXISTS',
            'This Student ID already exists and is deactivated. Use authorized reactivation in Student Records instead of bulk importing a duplicate.'
          );
        } else {
          addErr('DUP_ID_DB', STUDENT_ID_MESSAGES.DUPLICATE);
        }
      }
    }

    const fullName = String(rec.full_name || '').trim().replace(/\s+/g, ' ');
    if (!fullName || fullName.length < 2 || fullName.length > 120) {
      addErr('INVALID_NAME', 'Full Name is required (2–120 characters).');
    }

    const gRaw = String(rec.gender || '').trim().toLowerCase();
    const gender = gRaw === 'female' || gRaw === 'f' ? 'Female' : gRaw === 'male' || gRaw === 'm' ? 'Male' : String(rec.gender || '').trim();
    if (gender !== 'Female' && gender !== 'Male') {
      addErr('INVALID_GENDER', 'Gender must be Female or Male.');
    }

    const rawCollege = String(rec.college || '').trim();
    const rawDept = String(rec.department || '').trim();
    const rawProgram = String(rec.program || '').trim();
    const rawStatus = String(rec.admission_status || '').trim();

    if (!rawCollege) addErr('MISSING_COLLEGE', 'College is required.');
    if (!rawDept) addErr('MISSING_DEPT', 'Department is required.');

    const { collegeCount, collegeDeptCount, deptProgramCount, collegeRow, deptRow, programRow, statusRow } = resolveCatalogRefs({
      college: rawCollege,
      department: rawDept,
      program: rawProgram,
      admission_status: rawStatus || 'Regular',
    });

    if (collegeCount > 0) {
      if (rawCollege && !collegeRow) {
        addErr('UNKNOWN_COLLEGE', `College "${rawCollege}" is not in the official Samara University catalog.`);
      }
      if (rawDept && collegeRow && collegeDeptCount > 0 && (!deptRow || deptRow.college_id !== collegeRow.id)) {
        addErr('DEPT_MISMATCH', `Department "${rawDept}" does not belong to college "${collegeRow.name}".`);
      }
      if (rawProgram && deptRow && deptProgramCount > 0 && (!programRow || programRow.department_id !== deptRow.id)) {
        addErr('PROGRAM_MISMATCH', `Program "${rawProgram}" does not belong to department "${deptRow.name}".`);
      }
    }

    if (rawStatus && !statusRow) {
      addErr('INVALID_AD_STATUS', `Ad. Status "${rawStatus}" is not in the active Admission Status catalog.`);
    }

    const blockCode = String(rec.block_code || '').trim().toUpperCase();
    const dormNumber = normalizeDormInput(rec.dorm_number);
    const bedNumber = Number(rec.bed_number);

    let blockId: number | null = null;
    let floorId: number | null = null;
    let floorNumber: number | null = null;
    let roomId: number | null = null;
    let bedId: number | null = null;

    const blk = blockCode
      ? queryOne<{ id: number; block_number: number; block_code: string; total_dorms: number }>(
          `SELECT id, block_number, block_code, total_dorms FROM blocks WHERE UPPER(block_code) = ?`,
          [blockCode]
        )
      : null;

    if (!blk) {
      addErr('INVALID_BLOCK', `Invalid block code: "${blockCode || '(empty)'}".`);
    } else {
      blockId = blk.id;
      if (gender === 'Female' || gender === 'Male') {
        const gErr = validateGenderBlockLocal(gender, blk.block_number);
        if (gErr) addErr('GENDER_BLOCK_MISMATCH', gErr);
      }

      const dormDigitMatch = dormNumber.match(/^Dorm (\d+)$/);
      const dormSeq = dormDigitMatch ? Number(dormDigitMatch[1]) : 0;
      if (dormSeq < 1 || dormSeq > blk.total_dorms) {
        addErr('INVALID_DORM', `Dorm "${dormNumber || '(empty)'}" exceeds ${blk.block_code} range (Dorm 1–Dorm ${blk.total_dorms}).`);
      } else {
        const rm = queryOne<{ id: number; floor_id: number; floor_number: number }>(
          `SELECT r.id, r.floor_id, f.floor_number
           FROM rooms r
           JOIN floors f ON f.id = r.floor_id
           WHERE r.block_id = ? AND r.room_number = ? AND r.room_type = 'dorm'`,
          [blk.id, dormNumber]
        );
        if (!rm) {
          addErr('DORM_NOT_FOUND', `${dormNumber} does not exist in ${blk.block_code}.`);
        } else {
          roomId = rm.id;
          floorId = rm.floor_id;
          floorNumber = rm.floor_number;

          if (!Number.isInteger(bedNumber) || bedNumber < 1 || bedNumber > 6) {
            addErr('INVALID_BED', 'Bed Number must be an integer between 1 and 6.');
          } else {
            const bedKey = `${blk.block_code}:${dormNumber}:${bedNumber}`;
            if (seenBeds.has(bedKey)) {
              addErr('DUP_BED_FILE', `Duplicate bed assignment in file: ${blk.block_code} ${dormNumber} Bed ${bedNumber}.`);
            } else {
              seenBeds.add(bedKey);
            }
            const bd = queryOne<{ id: number; status: string }>(`SELECT id, status FROM beds WHERE room_id = ? AND bed_number = ?`, [rm.id, bedNumber]);
            if (!bd) {
              addErr('BED_NOT_FOUND', `Bed ${bedNumber} not found in ${blk.block_code} ${dormNumber}.`);
            } else {
              bedId = bd.id;
              const activeAssign = queryOne(`SELECT assignment_id FROM bed_assignments WHERE active_bed_key = ?`, [bedKey]);
              const activeStu = queryOne(`SELECT id FROM students WHERE bed_id = ? AND status = 'Active'`, [bd.id]);
              if (activeAssign || activeStu || bd.status === 'occupied') {
                addErr('BED_OCCUPIED', `${blk.block_code} ${dormNumber} Bed ${bedNumber} is already occupied.`);
              }
            }
          }
        }
      }
    }

    results.push({
      rowNumber: rec.rowNumber,
      student_id_raw: rawId,
      normalized_student_id: normalizedId,
      entry_year: entryYear,
      batch_label: batchLabel,
      full_name: fullName,
      gender,
      college: collegeRow?.name || rawCollege,
      college_id: collegeRow?.id ?? null,
      department: deptRow?.name || rawDept,
      department_id: deptRow?.id ?? null,
      program: programRow?.name || rawProgram || 'BSc/BA Degree',
      program_id: programRow?.id ?? null,
      admission_status: statusRow?.name || (rawStatus || 'Regular'),
      ad_status_id: statusRow?.id ?? null,
      block_code: blk?.block_code || blockCode,
      block_id: blockId,
      floor_id: floorId,
      floor_number: floorNumber,
      room_id: roomId,
      room_number: dormNumber,
      bed_id: bedId,
      bed_number: Number.isInteger(bedNumber) ? bedNumber : 0,
      valid: errors.length === 0,
      error_codes: errorCodes,
      errors,
    });
  }

  return { rows: results };
}

function parseRowsFromPayload(body: Record<string, unknown>): { fileName: string; records: RawImportRecord[]; error?: string } {
  const fileName = typeof body.fileName === 'string' && body.fileName.trim()
    ? body.fileName.trim().slice(0, 180)
    : 'bulk_upload.csv';

  if (Array.isArray(body.rows)) {
    if (body.rows.length === 0) return { fileName, records: [], error: 'Uploaded file contains no student rows.' };
    if (body.rows.length > 2000) return { fileName, records: [], error: 'Maximum 2,000 rows per import batch.' };
    const records: RawImportRecord[] = body.rows.map((r: unknown, idx: number) => {
      const obj = (r || {}) as Record<string, unknown>;
      return {
        rowNumber: Number(obj.rowNumber) || idx + 2,
        full_name: String(obj.full_name ?? ''),
        student_id: String(obj.student_id ?? ''),
        gender: String(obj.gender ?? ''),
        college: String(obj.college ?? ''),
        department: String(obj.department ?? ''),
        program: String(obj.program ?? ''),
        admission_status: String(obj.admission_status ?? ''),
        block_code: String(obj.block_code ?? ''),
        dorm_number: String(obj.dorm_number ?? obj.room_number ?? ''),
        bed_number: String(obj.bed_number ?? ''),
      };
    });
    return { fileName, records };
  }

  const csvText = typeof body.csv === 'string' ? body.csv : '';
  if (!csvText.trim()) return { fileName, records: [], error: 'No CSV content or rows provided.' };
  if (csvText.length > 4 * 1024 * 1024) return { fileName, records: [], error: 'CSV payload exceeds 4 MB limit.' };
  const matrix = parseCsv(csvText);
  if (matrix.length < 2) return { fileName, records: [], error: 'File must contain a header row and at least one student row.' };
  if (matrix.length > 2001) return { fileName, records: [], error: 'Maximum 2,000 rows per import batch.' };

  const headers = matrix[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  const colMap = (body.columnMap && typeof body.columnMap === 'object' ? body.columnMap : {}) as Record<string, string>;

  const findIdx = (field: string, aliases: string[]) => {
    const mapped = typeof colMap[field] === 'string' ? colMap[field].trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') : '';
    if (mapped && headers.includes(mapped)) return headers.indexOf(mapped);
    for (const a of aliases) {
      const i = headers.indexOf(a);
      if (i >= 0) return i;
    }
    return -1;
  };

  const iName = findIdx('full_name', ['full_name', 'fullname', 'name', 'student_name']);
  const iId = findIdx('student_id', ['student_id', 'studentid', 'id', 'id_number', 'su_id']);
  const iGender = findIdx('gender', ['gender', 'sex']);
  const iCollege = findIdx('college', ['college', 'faculty']);
  const iDept = findIdx('department', ['department', 'dept']);
  const iProgram = findIdx('program', ['program', 'degree_program', 'study_program']);
  const iStatus = findIdx('admission_status', ['admission_status', 'ad_status', 'adstatus', 'program_type', 'status']);
  const iBlock = findIdx('block_code', ['block', 'block_code', 'dorm_block']);
  const iDorm = findIdx('dorm_number', ['dorm_number', 'dorm', 'room_number', 'room', 'dormitory']);
  const iBed = findIdx('bed_number', ['bed_number', 'bed', 'bed_no']);

  const missing: string[] = [];
  if (iName < 0) missing.push('Full Name');
  if (iId < 0) missing.push('Student ID');
  if (iGender < 0) missing.push('Gender');
  if (iCollege < 0) missing.push('College');
  if (iDept < 0) missing.push('Department');
  if (iBlock < 0) missing.push('Block');
  if (iDorm < 0) missing.push('Dorm Number');
  if (iBed < 0) missing.push('Bed Number');
  if (missing.length > 0) {
    return { fileName, records: [], error: `Missing required column(s): ${missing.join(', ')}. Use column mapping to match your headers.` };
  }

  const records: RawImportRecord[] = [];
  for (let i = 1; i < matrix.length; i++) {
    const line = matrix[i];
    if (!line.some((c) => String(c || '').trim().length > 0)) continue;
    records.push({
      rowNumber: i + 1,
      full_name: line[iName] || '',
      student_id: line[iId] || '',
      gender: line[iGender] || '',
      college: line[iCollege] || '',
      department: line[iDept] || '',
      program: iProgram >= 0 ? (line[iProgram] || '') : '',
      admission_status: iStatus >= 0 ? (line[iStatus] || '') : '',
      block_code: line[iBlock] || '',
      dorm_number: line[iDorm] || '',
      bed_number: line[iBed] || '',
    });
  }
  return { fileName, records };
}

export function registerAdminRegistrationRoutes(app: Express): void {
  // =========================================================
  // ADMISSION STATUS CATALOG (ADMIN-MANAGED)
  // =========================================================
  app.post('/api/admin/catalog/admission-statuses', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '') : '';
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 255) : '';
      if (!code || !name) {
        res.status(400).json({ error: 'Code and name are required.' });
        return;
      }
      const nextSort = (queryOne<{ m: number }>(`SELECT COALESCE(MAX(sort_order), 0) AS m FROM admission_statuses`)?.m || 0) + 1;
      const r = execute(
        `INSERT INTO admission_statuses (code, name, description, is_active, sort_order, created_at) VALUES (?, ?, ?, 1, ?, ?)`,
        [code, name, description, nextSort, new Date().toISOString()]
      );
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'CATALOG_AD_STATUS_ADDED',
        entityType: 'admission_status',
        entityId: code,
        ipAddress: getClientIp(req),
        description: `Added admission status "${name}" (${code}).`,
      });
      res.status(201).json({ ok: true, id: r.lastInsertRowid });
    } catch (err) {
      sendError(res, err, 'Failed to add admission status.');
    }
  });

  app.put('/api/admin/catalog/admission-statuses/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : null;
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : null;
      const description = typeof req.body?.description === 'string' ? req.body.description.trim() : null;
      execute(
        `UPDATE admission_statuses
         SET name = COALESCE(?, name),
             description = COALESCE(?, description),
             is_active = COALESCE(?, is_active)
         WHERE id = ?`,
        [name || null, description, isActive, id]
      );
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'Failed to update admission status.');
    }
  });

  app.delete('/api/admin/catalog/admission-statuses/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const used = queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM students WHERE ad_status_id = ?`, [id])?.c || 0;
      if (used > 0) {
        res.status(409).json({ error: 'Cannot delete an admission status assigned to existing students. Deactivate it instead.' });
        return;
      }
      execute(`DELETE FROM admission_statuses WHERE id = ?`, [id]);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err, 'Failed to delete admission status.');
    }
  });

  // =========================================================
  // PUBLIC SINGLE-USE STUDENT INITIAL PASSWORD SETUP
  // =========================================================
  app.post('/api/auth/student-setup/verify', (req: Request, res: Response) => {
    try {
      const rawId = typeof req.body?.studentId === 'string' ? req.body.studentId : '';
      const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      const rlKey = getRateLimitKey(req, `SETUP::${rawId}`);
      if (isRateLimited(rlKey)) {
        res.status(429).json({ error: 'Too many failed attempts. Please try again in 15 minutes.' });
        return;
      }
      const idCheck = validateActiveBatchStudentId(rawId);
      if (!idCheck.ok || !rawToken || rawToken.length < 16) {
        recordFailedLogin(rlKey);
        res.status(400).json({ error: 'Invalid Student ID or activation token.' });
        return;
      }
      const tokenHash = hashToken(rawToken);
      const row = queryOne<{
        id: number;
        student_id: number;
        expires_at: string;
        used_at: string | null;
        full_name: string;
        normalized_student_id: string;
        status: string;
      }>(
        `SELECT t.id, t.student_id, t.expires_at, t.used_at, s.full_name, s.normalized_student_id, s.status
         FROM student_activation_tokens t
         JOIN students s ON s.id = t.student_id
         WHERE t.token_hash = ? AND s.normalized_student_id = ?`,
        [tokenHash, idCheck.data.normalizedId]
      );
      if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now() || row.status !== 'Active') {
        recordFailedLogin(rlKey);
        res.status(403).json({ error: 'Activation token is invalid, already used, or expired. Contact the Admin office.' });
        return;
      }
      clearFailedLogins(rlKey);
      res.json({
        ok: true,
        normalizedStudentId: row.normalized_student_id,
        fullName: row.full_name,
        expiresAt: row.expires_at,
      });
    } catch (err) {
      sendError(res, err, 'Failed to verify activation token.');
    }
  });

  app.post('/api/auth/student-setup/complete', (req: Request, res: Response) => {
    try {
      const rawId = typeof req.body?.studentId === 'string' ? req.body.studentId : '';
      const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';

      const rlKey = getRateLimitKey(req, `SETUP::${rawId}`);
      if (isRateLimited(rlKey)) {
        res.status(429).json({ error: 'Too many failed attempts. Please try again in 15 minutes.' });
        return;
      }
      const idCheck = validateActiveBatchStudentId(rawId);
      if (!idCheck.ok) {
        recordFailedLogin(rlKey);
        res.status(400).json({ error: idCheck.message });
        return;
      }
      if (!rawToken || rawToken.length < 16) {
        recordFailedLogin(rlKey);
        res.status(400).json({ error: 'A valid activation token is required.' });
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

      const tokenHash = hashToken(rawToken);
      const now = new Date().toISOString();

      const completed = withTransaction(() => {
        const row = queryOne<{
          id: number;
          student_id: number;
          user_id: number;
          expires_at: string;
          used_at: string | null;
          normalized_student_id: string;
          status: string;
        }>(
          `SELECT t.id, t.student_id, t.user_id, t.expires_at, t.used_at, s.normalized_student_id, s.status
           FROM student_activation_tokens t
           JOIN students s ON s.id = t.student_id
           WHERE t.token_hash = ? AND s.normalized_student_id = ?`,
          [tokenHash, idCheck.data.normalizedId]
        );
        if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now() || row.status !== 'Active') {
          return null;
        }
        const updToken = execute(
          `UPDATE student_activation_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL`,
          [now, row.id]
        );
        if (updToken.changes !== 1) return null;

        execute(
          `UPDATE users
           SET password_hash = ?, is_registered = 1, is_active = 1, is_activated = 1,
               approval_status = 'APPROVED', must_change_password = 0, updated_at = ?
           WHERE id = ?`,
          [hashPassword(password), now, row.user_id]
        );
        revokeAllUserSessions(row.user_id);
        logAudit({
          userId: row.user_id,
          loginId: row.normalized_student_id,
          action: 'STUDENT_PASSWORD_SETUP',
          entityType: 'student',
          entityId: row.normalized_student_id,
          ipAddress: getClientIp(req),
          description: `Student ${row.normalized_student_id} completed secure single-use initial password setup.`,
        });
        return row.normalized_student_id;
      });

      if (!completed) {
        recordFailedLogin(rlKey);
        res.status(403).json({ error: 'Activation token is invalid, already used, or expired.' });
        return;
      }

      clearFailedLogins(rlKey);
      res.json({
        ok: true,
        normalizedStudentId: completed,
        message: 'Your Student Portal password is set. You can now sign in.',
      });
    } catch (err) {
      sendError(res, err, 'Failed to complete password setup.');
    }
  });

  // =========================================================
  // ADMIN CASCADING REGISTRATION HELPERS
  // =========================================================
  app.get('/api/admin/registration/check-id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const raw = typeof req.query.student_id === 'string' ? req.query.student_id : '';
    const check = validateActiveBatchStudentId(raw);
    if (!check.ok) {
      res.json({ valid: false, duplicate: false, code: check.code, message: check.message });
      return;
    }
    const existing = queryOne<{ id: number; full_name: string; status: string }>(
      `SELECT id, full_name, status FROM students WHERE normalized_student_id = ?`,
      [check.data.normalizedId]
    );
    if (existing) {
      const deactivated = existing.status !== 'Active';
      res.json({
        valid: false,
        duplicate: true,
        deactivated,
        code: deactivated ? 'DEACTIVATED_EXISTS' : 'DUPLICATE',
        normalizedId: check.data.normalizedId,
        entryYear: check.data.entryYear,
        batchLabel: check.data.batchLabel,
        message: deactivated
          ? 'This Student ID already exists and is currently deactivated. Use authorized reactivation in Student Records instead of registering a duplicate.'
          : STUDENT_ID_MESSAGES.DUPLICATE,
      });
      return;
    }
    res.json({
      valid: true,
      duplicate: false,
      normalizedId: check.data.normalizedId,
      entryYear: check.data.entryYear,
      batchLabel: check.data.batchLabel,
      message: `Valid · Batch ${check.data.batchLabel} · Available`,
    });
  });

  app.get('/api/admin/registration/blocks', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const gender = typeof req.query.gender === 'string' ? req.query.gender : '';
      if (gender !== 'Female' && gender !== 'Male') {
        res.status(400).json({ error: 'Gender must be Female or Male.' });
        return;
      }
      const blocks = queryAll<{
        id: number;
        block_code: string;
        block_number: number;
        name: string;
        gender: string;
        template_code: string;
        total_dorms: number;
        total_beds: number;
        occupied_beds: number;
      }>(
        `SELECT b.id, b.block_code, b.block_number, b.name, b.gender, bt.template_code, b.total_dorms, b.total_beds,
                (SELECT COUNT(*) FROM bed_assignments ba WHERE ba.block_id = b.id AND ba.assignment_status = 'ACTIVE') AS occupied_beds
         FROM blocks b
         JOIN block_templates bt ON bt.id = b.template_id
         WHERE b.gender = ?
         ORDER BY b.block_number ASC`,
        [gender]
      );
      res.json({
        blocks: blocks.map((b) => ({
          ...b,
          available_beds: Math.max(0, b.total_beds - b.occupied_beds),
        })),
      });
    } catch (err) {
      sendError(res, err, 'Failed to load blocks.');
    }
  });

  app.get('/api/admin/registration/blocks/:blockId/dorms', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const blockId = Number(req.params.blockId);
      const block = queryOne<{ id: number; block_code: string; gender: string; total_dorms: number; template_code: string }>(
        `SELECT b.id, b.block_code, b.gender, b.total_dorms, bt.template_code
         FROM blocks b JOIN block_templates bt ON bt.id = b.template_id WHERE b.id = ?`,
        [blockId]
      );
      if (!block) {
        res.status(404).json({ error: 'Block not found.' });
        return;
      }
      const floors = getFloorRangesForBlock(blockId);
      const dorms = queryAll<{
        room_id: number;
        room_number: string;
        floor_id: number;
        floor_number: number;
        floor_name: string | null;
        start_dorm_number: number | null;
        end_dorm_number: number | null;
        capacity: number;
        occupied_beds: number;
      }>(
        `SELECT r.id AS room_id, r.room_number, f.id AS floor_id, f.floor_number,
                COALESCE(f.floor_name, 'Floor ' || f.floor_number) AS floor_name,
                f.start_dorm_number, f.end_dorm_number, r.capacity,
                (SELECT COUNT(*) FROM bed_assignments ba WHERE ba.room_id = r.id AND ba.assignment_status = 'ACTIVE') AS occupied_beds
         FROM rooms r
         JOIN floors f ON f.id = r.floor_id
         WHERE r.block_id = ? AND r.room_type = 'dorm'
         ORDER BY CAST(SUBSTR(r.room_number, 6) AS INTEGER) ASC`,
        [blockId]
      );
      res.json({
        block,
        floors,
        dorms: dorms.map((d) => ({
          ...d,
          available_beds: Math.max(0, d.capacity - d.occupied_beds),
          is_full: d.occupied_beds >= d.capacity,
        })),
      });
    } catch (err) {
      sendError(res, err, 'Failed to load dormitories.');
    }
  });

  app.get('/api/admin/registration/dorms/:roomId/beds', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const roomId = Number(req.params.roomId);
      const room = queryOne<{ room_id: number; room_number: string; block_id: number; block_code: string; floor_number: number; capacity: number }>(
        `SELECT r.id AS room_id, r.room_number, b.id AS block_id, b.block_code, f.floor_number, r.capacity
         FROM rooms r
         JOIN blocks b ON b.id = r.block_id
         JOIN floors f ON f.id = r.floor_id
         WHERE r.id = ? AND r.room_type = 'dorm'`,
        [roomId]
      );
      if (!room) {
        res.status(404).json({ error: 'Dormitory not found.' });
        return;
      }
      const beds = queryAll<{
        bed_id: number;
        bed_number: number;
        bed_status: string;
        active_assignment_id: number | null;
      }>(
        `SELECT bd.id AS bed_id, bd.bed_number, bd.status AS bed_status,
                ba.assignment_id AS active_assignment_id
         FROM beds bd
         LEFT JOIN bed_assignments ba ON ba.bed_id = bd.id AND ba.assignment_status = 'ACTIVE'
         WHERE bd.room_id = ?
         ORDER BY bd.bed_number ASC`,
        [roomId]
      );
      const mapped = beds.map((b) => ({
        bed_id: b.bed_id,
        bed_number: b.bed_number,
        occupied: Boolean(b.active_assignment_id) || b.bed_status === 'occupied',
        maintenance: b.bed_status === 'maintenance',
        available: !b.active_assignment_id && b.bed_status === 'available',
      }));
      const availableCount = mapped.filter((b) => b.available).length;
      res.json({
        room,
        beds: mapped,
        availableCount,
        isFull: availableCount === 0,
        message: availableCount === 0 ? 'This dormitory is full. Please select another dormitory.' : null,
      });
    } catch (err) {
      sendError(res, err, 'Failed to load beds.');
    }
  });

  // =========================================================
  // ADMIN IMMEDIATE REGISTER & ACTIVATE STUDENT (ATOMIC)
  // =========================================================
  app.post('/api/admin/students/register', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const body = req.body || {};
      const fullName = typeof body.full_name === 'string' ? body.full_name.trim().replace(/\s+/g, ' ') : '';
      const rawStudentId = typeof body.student_id === 'string' ? body.student_id : '';
      const gender = body.gender;
      const blockId = Number(body.block_id);
      const roomId = Number(body.room_id);
      const bedId = Number(body.bed_id);
      const activationMethod = body.activation_method === 'ID_SCAN' ? 'ID_SCAN' : 'MANUAL_FORM';
      const program = typeof body.program === 'string' && body.program.trim() ? body.program.trim().slice(0, 120) : 'BSc/BA Degree';

      if (!fullName || fullName.length < 2 || fullName.length > 120) {
        res.status(400).json({ error: 'Full Name is required (2–120 characters).' });
        return;
      }
      const idCheck = validateActiveBatchStudentId(rawStudentId);
      if (!idCheck.ok) {
        res.status(400).json({ error: idCheck.message, code: idCheck.code });
        return;
      }
      if (gender !== 'Female' && gender !== 'Male') {
        res.status(400).json({ error: 'Gender must be Female or Male.' });
        return;
      }
      if (!Number.isInteger(blockId) || !Number.isInteger(roomId) || !Number.isInteger(bedId)) {
        res.status(400).json({ error: 'Block, Dorm, and an available Bed are all required.' });
        return;
      }

      const { collegeCount, collegeDeptCount, deptProgramCount, collegeRow, deptRow, programRow, statusRow } = resolveCatalogRefs({
        college_id: body.college_id,
        department_id: body.department_id,
        program_id: body.program_id,
        ad_status_id: body.ad_status_id,
        college: body.college,
        department: body.department,
        program: body.program,
        admission_status: body.admission_status,
      });

      const resolvedCollegeName = collegeRow?.name || (typeof body.college === 'string' ? body.college.trim() : '');
      const resolvedDeptName = deptRow?.name || (typeof body.department === 'string' ? body.department.trim() : '');
      const resolvedProgramName = programRow?.name || program;

      if (!resolvedCollegeName) {
        res.status(400).json({ error: 'College is required.' });
        return;
      }
      if (!resolvedDeptName) {
        res.status(400).json({ error: 'Department is required.' });
        return;
      }
      if (collegeCount > 0) {
        if (!collegeRow) {
          res.status(400).json({ error: 'Selected College was not found in the official university catalog.' });
          return;
        }
        if (collegeDeptCount > 0 && (!deptRow || deptRow.college_id !== collegeRow.id)) {
          res.status(400).json({ error: 'Selected Department does not belong to the selected College.' });
          return;
        }
        if (body.program_id && (!deptRow || !programRow || programRow.department_id !== deptRow.id)) {
          res.status(400).json({ error: 'Selected Program does not belong to the selected Department.' });
          return;
        }
        if (deptProgramCount > 0 && !body.program_id && !programRow && typeof body.program === 'string' && body.program.trim()) {
          res.status(400).json({ error: 'Selected Program was not found under the selected Department.' });
          return;
        }
      }
      if (!statusRow) {
        res.status(400).json({ error: 'Please select a valid Admission Status from the catalog.' });
        return;
      }

      const parsed = idCheck.data;
      const now = new Date().toISOString();
      const today = getTodayDate();

      const result = withTransaction(() => {
        // Re-check duplicates inside transaction — Admin registration bypasses pre-existing roster requirement,
        // but NEVER silently reactivates a deactivated student or creates duplicate IDs.
        const dup = queryOne<{ id: number; status: string }>(
          `SELECT id, status FROM students WHERE normalized_student_id = ?`,
          [parsed.normalizedId]
        );
        if (dup) {
          if (dup.status !== 'Active') {
            throw new Error(
              'CONFLICT:This Student ID already exists and is currently deactivated. Use authorized reactivation with a reason instead of registering a duplicate.'
            );
          }
          throw new Error(`CONFLICT:${STUDENT_ID_MESSAGES.DUPLICATE}`);
        }

        // Validate block, dorm, bed, gender rule, and occupancy inside transaction
        const bedInfo = queryOne<{
          bed_id: number;
          bed_number: number;
          bed_status: string;
          room_id: number;
          room_number: string;
          floor_id: number;
          floor_number: number;
          block_id: number;
          block_code: string;
          block_number: number;
        }>(
          `SELECT bd.id AS bed_id, bd.bed_number, bd.status AS bed_status,
                  r.id AS room_id, r.room_number, f.id AS floor_id, f.floor_number,
                  b.id AS block_id, b.block_code, b.block_number
           FROM beds bd
           JOIN rooms r ON r.id = bd.room_id
           JOIN floors f ON f.id = r.floor_id
           JOIN blocks b ON b.id = r.block_id
           WHERE bd.id = ? AND r.id = ? AND b.id = ? AND r.room_type = 'dorm'`,
          [bedId, roomId, blockId]
        );
        if (!bedInfo) throw new Error('VALIDATION:Selected Block, Dorm, or Bed combination does not exist.');

        const gErr = validateGenderBlockLocal(gender, bedInfo.block_number);
        if (gErr) throw new Error(`VALIDATION:${gErr}`);

        const bedKey = `${bedInfo.block_code}:${bedInfo.room_number}:${bedInfo.bed_number}`;
        const existingBedAssign = queryOne(`SELECT assignment_id FROM bed_assignments WHERE active_bed_key = ?`, [bedKey]);
        const existingStu = queryOne(`SELECT id FROM students WHERE bed_id = ? AND status = 'Active'`, [bedInfo.bed_id]);
        if (existingBedAssign || existingStu || bedInfo.bed_status !== 'available') {
          throw new Error('CONFLICT:Selected bed is no longer available. Please choose another bed.');
        }

        const roomOccupancy = queryOne<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM bed_assignments WHERE room_id = ? AND assignment_status = 'ACTIVE'`,
          [bedInfo.room_id]
        )?.cnt || 0;
        if (roomOccupancy >= 6) {
          throw new Error('CONFLICT:This dormitory is full. Please select another dormitory.');
        }

        // Unusable random password hash — student MUST use single-use activation token to set own password
        const unusableHash = hashPassword(crypto.randomBytes(32).toString('hex'));
        const uRes = execute(
          `INSERT INTO users
             (login_id, password_hash, role_id, full_name, email, status, is_registered, is_active, is_activated, approval_status, approved_by, approved_at, activated_at, must_change_password, created_at, updated_at)
           VALUES (?, ?, 3, ?, ?, 'Active', 0, 1, 1, 'APPROVED', ?, ?, ?, 1, ?, ?)`,
          [
            parsed.normalizedId,
            unusableHash,
            fullName,
            `${parsed.normalizedId.toLowerCase()}@student.su.edu.et`,
            req.user!.id,
            now,
            now,
            now,
            now,
          ]
        );
        const userId = uRes.lastInsertRowid;

        const sRes = execute(
          `INSERT INTO students
             (user_id, student_id, normalized_student_id, entry_year, full_name, gender, college, department, college_id, department_id, program_id, ad_status_id, program, admission_status, block_id, floor_id, room_id, bed_id, status, registered_by_admin_id, activation_method, registered_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?, ?, ?)`,
          [
            userId,
            parsed.normalizedId,
            parsed.normalizedId,
            parsed.entryYear,
            fullName,
            gender,
            resolvedCollegeName,
            resolvedDeptName,
            collegeRow?.id ?? null,
            deptRow?.id ?? null,
            programRow?.id ?? null,
            statusRow.id,
            resolvedProgramName,
            statusRow.name,
            bedInfo.block_id,
            bedInfo.floor_id,
            bedInfo.room_id,
            bedInfo.bed_id,
            req.user!.id,
            activationMethod,
            today,
            now,
            now,
          ]
        );
        const studentDbId = sRes.lastInsertRowid;

        // Sync directly into canonical university student_registry (Admin bypasses pre-existing roster check)
        upsertStudentRegistry({
          student_id: parsed.normalizedId,
          normalized_student_id: parsed.normalizedId,
          entry_year: parsed.entryYear,
          full_name: fullName,
          gender,
          college: resolvedCollegeName,
          department: resolvedDeptName,
          program: resolvedProgramName,
          admission_status: statusRow.name,
          source: 'ADMIN_REGISTRATION',
          adminUserId: req.user!.id,
        });

        execute(
          `INSERT INTO bed_assignments
             (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number, assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [
            studentDbId,
            bedInfo.block_id,
            bedInfo.floor_id,
            bedInfo.room_id,
            bedInfo.room_number,
            bedInfo.bed_id,
            bedInfo.bed_number,
            req.user!.id,
            now,
            bedKey,
            studentDbId,
          ]
        );

        // Conditional atomic bed status update
        const bedUpd = execute(`UPDATE beds SET status = 'occupied' WHERE id = ? AND status = 'available'`, [bedInfo.bed_id]);
        if (bedUpd.changes !== 1) {
          throw new Error('CONFLICT:Selected bed was just assigned by another administrator.');
        }

        execute(
          `INSERT INTO student_room_history (student_id, to_block_id, to_room_id, to_bed_id, changed_by, reason, changed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [studentDbId, bedInfo.block_id, bedInfo.room_id, bedInfo.bed_id, req.user!.id, `Admin registration (${activationMethod})`, now]
        );

        execute(
          `INSERT INTO transfer_logs
             (student_id, new_block_id, new_floor_id, new_room_id, new_dorm_number, new_bed_id, new_bed_number, transfer_type, reason, transferred_by_admin_id, transferred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'INITIAL', ?, ?, ?)`,
          [studentDbId, bedInfo.block_id, bedInfo.floor_id, bedInfo.room_id, bedInfo.room_number, bedInfo.bed_id, bedInfo.bed_number, `Initial allocation via ${activationMethod}`, req.user!.id, now]
        );

        // Automatically provision the exact 5 default student service entitlements
        const services = ensureDefaultStudentServices(studentDbId, req.user!.id, {
          status: 'ACTIVE',
          reason: `Provisioned automatically on Admin registration (${activationMethod}).`,
          logAction: 'SERVICE_PROVISIONED_ADMIN_REG',
        });

        const activation = generateActivationToken(studentDbId, userId, req.user!.id, 72);

        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_ADMIN_REGISTERED',
          entityType: 'student',
          entityId: parsed.normalizedId,
          ipAddress: getClientIp(req),
          description: `Admin registered & activated ${parsed.normalizedId} (${fullName}, ${gender}, Batch ${parsed.batchLabel}, ${bedInfo.block_code} ${bedInfo.room_number} Bed ${bedInfo.bed_number}, ${services.filter((s) => s.service_status === 'ACTIVE').length}/${services.length} services ACTIVE) via ${activationMethod}.`,
        });

        return {
          id: studentDbId,
          student_id: parsed.normalizedId,
          normalized_student_id: parsed.normalizedId,
          entry_year: parsed.entryYear,
          batch_label: parsed.batchLabel,
          full_name: fullName,
          gender,
          college: resolvedCollegeName,
          department: resolvedDeptName,
          program: resolvedProgramName,
          admission_status: statusRow.name,
          block_code: bedInfo.block_code,
          floor_number: bedInfo.floor_number,
          dorm_number: bedInfo.room_number,
          bed_number: bedInfo.bed_number,
          status: 'ACTIVE',
          activation_method: activationMethod,
          registered_at: today,
          activation_token: activation.token,
          activation_expires_at: activation.expiresAt,
          services,
          service_summary: getStudentServiceSummary(studentDbId),
        };
      });

      res.status(201).json({
        ok: true,
        message: 'Student Successfully Registered and Activated',
        student: result,
      });
    } catch (err) {
      sendError(res, err, 'Failed to register and activate student.');
    }
  });

  app.post('/api/admin/students/:id/activation-token', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const stu = queryOne<{ id: number; user_id: number; normalized_student_id: string; status: string }>(
        `SELECT id, user_id, normalized_student_id, status FROM students WHERE id = ?`,
        [id]
      );
      if (!stu || stu.status !== 'Active') {
        res.status(404).json({ error: 'Active student not found.' });
        return;
      }
      const act = withTransaction(() => {
        const resTok = generateActivationToken(stu.id, stu.user_id, req.user!.id, 72);
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_ACTIVATION_TOKEN_ISSUED',
          entityType: 'student',
          entityId: stu.normalized_student_id,
          ipAddress: getClientIp(req),
          description: `Generated new single-use password setup token for ${stu.normalized_student_id}.`,
        });
        return resTok;
      });
      res.json({ ok: true, normalized_student_id: stu.normalized_student_id, activation_token: act.token, activation_expires_at: act.expiresAt });
    } catch (err) {
      sendError(res, err, 'Failed to issue activation token.');
    }
  });

  // Controlled deactivation preserving historical attendance/warnings/transfers and releasing bed
  app.post('/api/admin/students/:id/deactivate', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 300)
        : 'Controlled administrative deactivation';
      const now = new Date().toISOString();

      const out = withTransaction(() => {
        const stu = queryOne<{
          id: number;
          user_id: number;
          normalized_student_id: string;
          block_id: number | null;
          floor_id: number | null;
          room_id: number | null;
          bed_id: number | null;
          room_number: string | null;
          bed_number: number | null;
        }>(
          `SELECT s.id, s.user_id, s.normalized_student_id, s.block_id, s.floor_id, s.room_id, s.bed_id,
                  r.room_number, bd.bed_number
           FROM students s
           LEFT JOIN rooms r ON r.id = s.room_id
           LEFT JOIN beds bd ON bd.id = s.bed_id
           WHERE s.id = ?`,
          [id]
        );
        if (!stu) throw new Error('NOT_FOUND:Student not found.');

        if (stu.bed_id) {
          execute(
            `UPDATE bed_assignments
             SET assignment_status = 'RELEASED', released_at = ?, active_bed_key = NULL, active_student_key = NULL
             WHERE student_id = ? AND assignment_status = 'ACTIVE'`,
            [now, stu.id]
          );
          execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [stu.bed_id]);
          execute(
            `INSERT INTO transfer_logs
               (student_id, previous_block_id, previous_floor_id, previous_room_id, previous_dorm_number, previous_bed_id, previous_bed_number, transfer_type, reason, transferred_by_admin_id, transferred_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'RELEASE', ?, ?, ?)`,
            [stu.id, stu.block_id, stu.floor_id, stu.room_id, stu.room_number, stu.bed_id, stu.bed_number, reason, req.user!.id, now]
          );
        }

        execute(
          `UPDATE students SET status = 'Inactive', block_id = NULL, floor_id = NULL, room_id = NULL, bed_id = NULL, updated_at = ? WHERE id = ?`,
          [now, stu.id]
        );
        execute(`UPDATE users SET status = 'Inactive', is_active = 0, updated_at = ? WHERE id = ?`, [now, stu.user_id]);
        restrictAllServicesForStudent(stu.id, req.user!.id, reason);
        revokeAllUserSessions(stu.user_id);

        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_DEACTIVATED',
          entityType: 'student',
          entityId: stu.normalized_student_id,
          ipAddress: getClientIp(req),
          description: `Deactivated ${stu.normalized_student_id} (released bed, preserved history). Reason: ${reason}`,
        });
        return stu.normalized_student_id;
      });
      res.json({ ok: true, normalized_student_id: out });
    } catch (err) {
      sendError(res, err, 'Failed to deactivate student.');
    }
  });

  // =========================================================
  // SINGLE STUDENT TRANSFER & ATOMIC TWO-STUDENT BED SWAP
  // =========================================================
  app.post('/api/admin/students/:id/transfer', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const targetBedId = Number(req.body?.bed_id);
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 350)
        : 'Administrative transfer';
      if (!Number.isInteger(targetBedId)) {
        res.status(400).json({ error: 'Please select a valid available destination bed.' });
        return;
      }
      const now = new Date().toISOString();

      const summary = withTransaction(() => {
        const stu = queryOne<{
          id: number;
          normalized_student_id: string;
          full_name: string;
          gender: string;
          status: string;
          block_id: number | null;
          floor_id: number | null;
          room_id: number | null;
          bed_id: number | null;
          block_code: string | null;
          room_number: string | null;
          bed_number: number | null;
        }>(
          `SELECT s.id, s.normalized_student_id, s.full_name, s.gender, s.status,
                  s.block_id, s.floor_id, s.room_id, s.bed_id,
                  b.block_code, r.room_number, bd.bed_number
           FROM students s
           LEFT JOIN blocks b ON b.id = s.block_id
           LEFT JOIN rooms r ON r.id = s.room_id
           LEFT JOIN beds bd ON bd.id = s.bed_id
           WHERE s.id = ?`,
          [id]
        );
        if (!stu) throw new Error('NOT_FOUND:Student not found.');
        if (stu.status !== 'Active') throw new Error('VALIDATION:Only Active students can be transferred.');

        const target = queryOne<{
          bed_id: number;
          bed_number: number;
          bed_status: string;
          room_id: number;
          room_number: string;
          floor_id: number;
          floor_number: number;
          block_id: number;
          block_code: string;
          block_number: number;
        }>(
          `SELECT bd.id AS bed_id, bd.bed_number, bd.status AS bed_status,
                  r.id AS room_id, r.room_number, f.id AS floor_id, f.floor_number,
                  b.id AS block_id, b.block_code, b.block_number
           FROM beds bd
           JOIN rooms r ON r.id = bd.room_id
           JOIN floors f ON f.id = r.floor_id
           JOIN blocks b ON b.id = r.block_id
           WHERE bd.id = ? AND r.room_type = 'dorm'`,
          [targetBedId]
        );
        if (!target) throw new Error('VALIDATION:Destination bed not found.');
        if (target.bed_id === stu.bed_id) throw new Error('VALIDATION:Student is already assigned to this bed.');

        const gErr = validateGenderBlockLocal(stu.gender, target.block_number);
        if (gErr) throw new Error(`VALIDATION:${gErr}`);

        const targetKey = `${target.block_code}:${target.room_number}:${target.bed_number}`;
        const occ = queryOne(`SELECT assignment_id FROM bed_assignments WHERE active_bed_key = ?`, [targetKey]);
        if (occ || target.bed_status !== 'available') {
          throw new Error('CONFLICT:Destination bed is already occupied.');
        }

        // Release old active assignment (preserving historical row)
        if (stu.bed_id) {
          execute(
            `UPDATE bed_assignments
             SET assignment_status = 'TRANSFERRED', released_at = ?, active_bed_key = NULL, active_student_key = NULL
             WHERE student_id = ? AND assignment_status = 'ACTIVE'`,
            [now, stu.id]
          );
          execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [stu.bed_id]);
        }

        execute(
          `INSERT INTO bed_assignments
             (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number, assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [stu.id, target.block_id, target.floor_id, target.room_id, target.room_number, target.bed_id, target.bed_number, req.user!.id, now, targetKey, stu.id]
        );
        execute(`UPDATE beds SET status = 'occupied' WHERE id = ?`, [target.bed_id]);
        execute(
          `UPDATE students SET block_id = ?, floor_id = ?, room_id = ?, bed_id = ?, updated_at = ? WHERE id = ?`,
          [target.block_id, target.floor_id, target.room_id, target.bed_id, now, stu.id]
        );
        execute(
          `INSERT INTO student_room_history (student_id, from_block_id, from_room_id, from_bed_id, to_block_id, to_room_id, to_bed_id, changed_by, reason, changed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [stu.id, stu.block_id, stu.room_id, stu.bed_id, target.block_id, target.room_id, target.bed_id, req.user!.id, reason, now]
        );
        execute(
          `INSERT INTO transfer_logs
             (student_id, previous_block_id, previous_floor_id, previous_room_id, previous_dorm_number, previous_bed_id, previous_bed_number,
              new_block_id, new_floor_id, new_room_id, new_dorm_number, new_bed_id, new_bed_number,
              transfer_type, reason, transferred_by_admin_id, transferred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'TRANSFER', ?, ?, ?)`,
          [
            stu.id, stu.block_id, stu.floor_id, stu.room_id, stu.room_number, stu.bed_id, stu.bed_number,
            target.block_id, target.floor_id, target.room_id, target.room_number, target.bed_id, target.bed_number,
            reason, req.user!.id, now,
          ]
        );
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_TRANSFERRED',
          entityType: 'student',
          entityId: stu.normalized_student_id,
          ipAddress: getClientIp(req),
          description: `Transferred ${stu.normalized_student_id} from ${stu.block_code || 'Unassigned'} ${stu.room_number || ''} Bed ${stu.bed_number || '-'} to ${target.block_code} ${target.room_number} Bed ${target.bed_number}. Reason: ${reason}`,
        });
        return {
          student_id: stu.normalized_student_id,
          from: stu.block_code ? `${stu.block_code} · ${stu.room_number} · Bed ${stu.bed_number}` : 'Unassigned',
          to: `${target.block_code} · ${target.room_number} · Bed ${target.bed_number}`,
        };
      });

      res.json({ ok: true, transfer: summary });
    } catch (err) {
      sendError(res, err, 'Failed to transfer student.');
    }
  });

  app.post('/api/admin/students/swap', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const idA = Number(req.body?.studentAId);
      const idB = Number(req.body?.studentBId);
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 350)
        : 'Atomic accommodation bed swap';

      if (!Number.isInteger(idA) || !Number.isInteger(idB) || idA === idB) {
        res.status(400).json({ error: 'Please select two different active students to swap beds.' });
        return;
      }
      const now = new Date().toISOString();

      const out = withTransaction(() => {
        const loadStu = (sid: number) =>
          queryOne<{
            id: number;
            normalized_student_id: string;
            full_name: string;
            gender: string;
            status: string;
            block_id: number | null;
            floor_id: number | null;
            room_id: number | null;
            bed_id: number | null;
            block_code: string | null;
            block_number: number | null;
            room_number: string | null;
            bed_number: number | null;
          }>(
            `SELECT s.id, s.normalized_student_id, s.full_name, s.gender, s.status,
                    s.block_id, s.floor_id, s.room_id, s.bed_id,
                    b.block_code, b.block_number, r.room_number, bd.bed_number
             FROM students s
             LEFT JOIN blocks b ON b.id = s.block_id
             LEFT JOIN rooms r ON r.id = s.room_id
             LEFT JOIN beds bd ON bd.id = s.bed_id
             WHERE s.id = ?`,
            [sid]
          );

        const a = loadStu(idA);
        const b = loadStu(idB);
        if (!a || !b) throw new Error('NOT_FOUND:One or both selected students were not found.');
        if (a.status !== 'Active' || b.status !== 'Active') {
          throw new Error('VALIDATION:Both students must have ACTIVE status to swap accommodations.');
        }
        if (!a.bed_id || !b.bed_id || !a.block_id || !b.block_id || !a.room_id || !b.room_id || !a.block_number || !b.block_number || !a.block_code || !b.block_code || !a.room_number || !b.room_number || !a.bed_number || !b.bed_number) {
          throw new Error('VALIDATION:Both students must currently have assigned beds before swapping.');
        }
        const gErrA = validateGenderBlockLocal(a.gender, b.block_number);
        const gErrB = validateGenderBlockLocal(b.gender, a.block_number);
        if (gErrA || gErrB) {
          throw new Error(`VALIDATION:Incompatible gender blocks for swap. ${gErrA || gErrB}`);
        }

        // Release both ACTIVE keys first to prevent UNIQUE constraint clash during exchange
        execute(
          `UPDATE bed_assignments
           SET assignment_status = 'SWAPPED', released_at = ?, active_bed_key = NULL, active_student_key = NULL
           WHERE student_id IN (?, ?) AND assignment_status = 'ACTIVE'`,
          [now, a.id, b.id]
        );
        // Clear students.bed_id temporarily (students.bed_id has UNIQUE constraint)
        execute(`UPDATE students SET bed_id = NULL WHERE id IN (?, ?)`, [a.id, b.id]);

        const keyForA = `${b.block_code}:${b.room_number}:${b.bed_number}`;
        const keyForB = `${a.block_code}:${a.room_number}:${a.bed_number}`;

        execute(
          `INSERT INTO bed_assignments
             (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number, assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [a.id, b.block_id, b.floor_id, b.room_id, b.room_number, b.bed_id, b.bed_number, req.user!.id, now, keyForA, a.id]
        );
        execute(
          `INSERT INTO bed_assignments
             (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number, assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [b.id, a.block_id, a.floor_id, a.room_id, a.room_number, a.bed_id, a.bed_number, req.user!.id, now, keyForB, b.id]
        );

        execute(
          `UPDATE students SET block_id = ?, floor_id = ?, room_id = ?, bed_id = ?, updated_at = ? WHERE id = ?`,
          [b.block_id, b.floor_id, b.room_id, b.bed_id, now, a.id]
        );
        execute(
          `UPDATE students SET block_id = ?, floor_id = ?, room_id = ?, bed_id = ?, updated_at = ? WHERE id = ?`,
          [a.block_id, a.floor_id, a.room_id, a.bed_id, now, b.id]
        );

        execute(
          `INSERT INTO student_room_history (student_id, from_block_id, from_room_id, from_bed_id, to_block_id, to_room_id, to_bed_id, changed_by, reason, changed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [a.id, a.block_id, a.room_id, a.bed_id, b.block_id, b.room_id, b.bed_id, req.user!.id, `Swap with ${b.normalized_student_id}: ${reason}`, now]
        );
        execute(
          `INSERT INTO student_room_history (student_id, from_block_id, from_room_id, from_bed_id, to_block_id, to_room_id, to_bed_id, changed_by, reason, changed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [b.id, b.block_id, b.room_id, b.bed_id, a.block_id, a.room_id, a.bed_id, req.user!.id, `Swap with ${a.normalized_student_id}: ${reason}`, now]
        );

        execute(
          `INSERT INTO transfer_logs
             (student_id, previous_block_id, previous_floor_id, previous_room_id, previous_dorm_number, previous_bed_id, previous_bed_number,
              new_block_id, new_floor_id, new_room_id, new_dorm_number, new_bed_id, new_bed_number,
              transfer_type, paired_student_id, reason, transferred_by_admin_id, transferred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SWAP', ?, ?, ?, ?)`,
          [a.id, a.block_id, a.floor_id, a.room_id, a.room_number, a.bed_id, a.bed_number, b.block_id, b.floor_id, b.room_id, b.room_number, b.bed_id, b.bed_number, b.id, reason, req.user!.id, now]
        );
        execute(
          `INSERT INTO transfer_logs
             (student_id, previous_block_id, previous_floor_id, previous_room_id, previous_dorm_number, previous_bed_id, previous_bed_number,
              new_block_id, new_floor_id, new_room_id, new_dorm_number, new_bed_id, new_bed_number,
              transfer_type, paired_student_id, reason, transferred_by_admin_id, transferred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SWAP', ?, ?, ?, ?)`,
          [b.id, b.block_id, b.floor_id, b.room_id, b.room_number, b.bed_id, b.bed_number, a.block_id, a.floor_id, a.room_id, a.room_number, a.bed_id, a.bed_number, a.id, reason, req.user!.id, now]
        );

        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_BED_SWAPPED',
          entityType: 'student',
          entityId: `${a.normalized_student_id}<->${b.normalized_student_id}`,
          ipAddress: getClientIp(req),
          description: `Swapped beds between ${a.normalized_student_id} (${a.block_code} ${a.room_number} Bed ${a.bed_number}) and ${b.normalized_student_id} (${b.block_code} ${b.room_number} Bed ${b.bed_number}). Reason: ${reason}`,
        });
        return {
          studentA: { id: a.normalized_student_id, newLocation: `${b.block_code} · ${b.room_number} · Bed ${b.bed_number}` },
          studentB: { id: b.normalized_student_id, newLocation: `${a.block_code} · ${a.room_number} · Bed ${a.bed_number}` },
        };
      });

      res.json({ ok: true, swap: out });
    } catch (err) {
      sendError(res, err, 'Swap failed and was completely rolled back.');
    }
  });

  app.get('/api/admin/transfers', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const where = search
        ? `WHERE LOWER(s.normalized_student_id) LIKE ? OR LOWER(s.full_name) LIKE ? OR LOWER(tl.reason) LIKE ?`
        : '';
      const params = search ? [`%${search}%`, `%${search}%`, `%${search}%`] : [];
      const logs = queryAll(
        `SELECT tl.transfer_id, tl.transfer_type, tl.reason, tl.transferred_at,
                s.normalized_student_id, s.full_name,
                pb.block_code AS prev_block_code, tl.previous_dorm_number, tl.previous_bed_number,
                nb.block_code AS new_block_code, tl.new_dorm_number, tl.new_bed_number,
                ps.normalized_student_id AS paired_student_code,
                u.login_id AS admin_login_id
         FROM transfer_logs tl
         JOIN students s ON s.id = tl.student_id
         LEFT JOIN blocks pb ON pb.id = tl.previous_block_id
         LEFT JOIN blocks nb ON nb.id = tl.new_block_id
         LEFT JOIN students ps ON ps.id = tl.paired_student_id
         LEFT JOIN users u ON u.id = tl.transferred_by_admin_id
         ${where}
         ORDER BY tl.transferred_at DESC, tl.transfer_id DESC
         LIMIT 200`,
        params
      );
      res.json({ transfers: logs });
    } catch (err) {
      sendError(res, err, 'Failed to load transfer history.');
    }
  });

  // =========================================================
  // THREE-STEP BULK CSV / EXCEL IMPORT
  // =========================================================
  app.post('/api/admin/students/import/dry-run', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const parsed = parseRowsFromPayload(req.body || {});
      if (parsed.error) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const { rows } = validateImportRecords(parsed.records);
      const validCount = rows.filter((r) => r.valid).length;
      const invalidCount = rows.length - validCount;
      const duplicateCount = rows.filter((r) => r.error_codes.some((c) => c.startsWith('DUP_ID'))).length;
      const bedConflictCount = rows.filter((r) => r.error_codes.some((c) => c === 'BED_OCCUPIED' || c === 'DUP_BED_FILE')).length;
      const missingCount = rows.filter((r) => r.error_codes.some((c) => c.startsWith('MISSING_') || c === 'INVALID_NAME')).length;

      const now = new Date().toISOString();
      const importId = withTransaction(() => {
        const bRes = execute(
          `INSERT INTO bulk_import_batches
             (original_file_name, imported_by_admin_id, total_rows, valid_rows, invalid_rows, successful_rows, failed_rows, import_status, created_at)
           VALUES (?, ?, ?, ?, ?, 0, 0, 'DRY_RUN', ?)`,
          [parsed.fileName, req.user!.id, rows.length, validCount, invalidCount, now]
        );
        const bid = bRes.lastInsertRowid;
        for (const r of rows) {
          if (!r.valid) {
            execute(
              `INSERT INTO bulk_import_errors (import_id, row_number, student_id_raw, error_code, error_description)
               VALUES (?, ?, ?, ?, ?)`,
              [bid, r.rowNumber, r.student_id_raw, r.error_codes.join(','), r.errors.join(' | ')]
            );
          }
        }
        return bid;
      });

      res.json({
        import_id: importId,
        fileName: parsed.fileName,
        totalRows: rows.length,
        validCount,
        invalidCount,
        duplicateCount,
        bedConflictCount,
        missingCount,
        rows,
      });
    } catch (err) {
      sendError(res, err, 'Dry-run validation failed.');
    }
  });

  app.post('/api/admin/students/import/commit', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const parsed = parseRowsFromPayload(req.body || {});
      if (parsed.error) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const existingImportId = req.body?.import_id ? Number(req.body.import_id) : null;
      const now = new Date().toISOString();
      const today = getTodayDate();

      // Revalidate ALL rows against live database at commit time
      const { rows } = validateImportRecords(parsed.records);
      const validCount = rows.filter((r) => r.valid).length;
      const invalidCount = rows.length - validCount;

      let batchId = existingImportId && Number.isInteger(existingImportId) ? existingImportId : null;
      if (!batchId) {
        const bRes = execute(
          `INSERT INTO bulk_import_batches
             (original_file_name, imported_by_admin_id, total_rows, valid_rows, invalid_rows, successful_rows, failed_rows, import_status, created_at)
           VALUES (?, ?, ?, ?, ?, 0, 0, 'DRY_RUN', ?)`,
          [parsed.fileName, req.user!.id, rows.length, validCount, invalidCount, now]
        );
        batchId = bRes.lastInsertRowid;
      }

      // Clear previous dry-run errors for this batch so commit errors reflect exact live outcome
      execute(`DELETE FROM bulk_import_errors WHERE import_id = ?`, [batchId]);

      let succeeded = 0;
      let failed = 0;
      const rowOutcomes: Array<{ rowNumber: number; student_id: string; status: 'SUCCESS' | 'FAILED'; message: string }> = [];

      for (const r of rows) {
        if (!r.valid) {
          failed++;
          const desc = r.errors.join(' | ');
          execute(
            `INSERT INTO bulk_import_errors (import_id, row_number, student_id_raw, error_code, error_description)
             VALUES (?, ?, ?, ?, ?)`,
            [batchId, r.rowNumber, r.student_id_raw, r.error_codes.join(','), desc]
          );
          rowOutcomes.push({ rowNumber: r.rowNumber, student_id: r.normalized_student_id || r.student_id_raw, status: 'FAILED', message: desc });
          continue;
        }

        try {
          withTransaction(() => {
            // Final atomic re-check inside transaction
            const dup = queryOne(`SELECT id FROM students WHERE normalized_student_id = ?`, [r.normalized_student_id]);
            if (dup) throw new Error(STUDENT_ID_MESSAGES.DUPLICATE);

            const bedKey = `${r.block_code}:${r.room_number}:${r.bed_number}`;
            const bedOcc = queryOne(`SELECT assignment_id FROM bed_assignments WHERE active_bed_key = ?`, [bedKey]);
            if (bedOcc) throw new Error(`${r.block_code} ${r.room_number} Bed ${r.bed_number} became occupied before commit.`);

            const unusableHash = hashPassword(crypto.randomBytes(32).toString('hex'));
            const uRes = execute(
              `INSERT INTO users
                 (login_id, password_hash, role_id, full_name, email, status, is_registered, is_active, is_activated, approval_status, approved_by, approved_at, activated_at, must_change_password, created_at, updated_at)
               VALUES (?, ?, 3, ?, ?, 'Active', 0, 1, 1, 'APPROVED', ?, ?, ?, 1, ?, ?)`,
              [r.normalized_student_id, unusableHash, r.full_name, `${r.normalized_student_id.toLowerCase()}@student.su.edu.et`, req.user!.id, now, now, now, now]
            );
            const sRes = execute(
              `INSERT INTO students
                 (user_id, student_id, normalized_student_id, entry_year, full_name, gender, college, department, college_id, department_id, program_id, ad_status_id, program, admission_status, block_id, floor_id, room_id, bed_id, status, registered_by_admin_id, activation_method, registered_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, 'BULK_IMPORT', ?, ?, ?)`,
              [
                uRes.lastInsertRowid, r.normalized_student_id, r.normalized_student_id, r.entry_year,
                r.full_name, r.gender, r.college, r.department, r.college_id, r.department_id, r.program_id, r.ad_status_id,
                r.program, r.admission_status, r.block_id, r.floor_id, r.room_id, r.bed_id, req.user!.id, today, now, now,
              ]
            );
            upsertStudentRegistry({
              student_id: r.normalized_student_id,
              normalized_student_id: r.normalized_student_id,
              entry_year: r.entry_year!,
              full_name: r.full_name,
              gender: r.gender as 'Female' | 'Male',
              college: r.college,
              department: r.department,
              program: r.program,
              admission_status: r.admission_status,
              source: 'BULK_IMPORT',
              adminUserId: req.user!.id,
            });
            execute(
              `INSERT INTO bed_assignments
                 (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number, assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
              [sRes.lastInsertRowid, r.block_id, r.floor_id, r.room_id, r.room_number, r.bed_id, r.bed_number, req.user!.id, now, bedKey, sRes.lastInsertRowid]
            );
            const updBed = execute(`UPDATE beds SET status = 'occupied' WHERE id = ? AND status = 'available'`, [r.bed_id]);
            if (updBed.changes !== 1) throw new Error(`${r.block_code} ${r.room_number} Bed ${r.bed_number} became occupied.`);

            execute(
              `INSERT INTO student_room_history (student_id, to_block_id, to_room_id, to_bed_id, changed_by, reason, changed_at)
               VALUES (?, ?, ?, ?, ?, 'Bulk import registration', ?)`,
              [sRes.lastInsertRowid, r.block_id, r.room_id, r.bed_id, req.user!.id, now]
            );
            execute(
              `INSERT INTO transfer_logs
                 (student_id, new_block_id, new_floor_id, new_room_id, new_dorm_number, new_bed_id, new_bed_number, transfer_type, reason, transferred_by_admin_id, transferred_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'INITIAL', ?, ?, ?)`,
              [sRes.lastInsertRowid, r.block_id, r.floor_id, r.room_id, r.room_number, r.bed_id, r.bed_number, `Bulk import (${parsed.fileName})`, req.user!.id, now]
            );
            ensureDefaultStudentServices(sRes.lastInsertRowid, req.user!.id, {
              status: 'ACTIVE',
              reason: `Provisioned automatically via bulk import (${parsed.fileName}).`,
              logAction: 'SERVICE_PROVISIONED_BULK_IMPORT',
            });
            generateActivationToken(sRes.lastInsertRowid, uRes.lastInsertRowid, req.user!.id, 72);
          });
          succeeded++;
          rowOutcomes.push({ rowNumber: r.rowNumber, student_id: r.normalized_student_id, status: 'SUCCESS', message: `Activated · ${r.block_code} ${r.room_number} Bed ${r.bed_number}` });
        } catch (rowErr) {
          failed++;
          const msg = rowErr instanceof Error ? rowErr.message : 'Row commit failed.';
          execute(
            `INSERT INTO bulk_import_errors (import_id, row_number, student_id_raw, error_code, error_description)
             VALUES (?, ?, ?, 'COMMIT_CONFLICT', ?)`,
            [batchId, r.rowNumber, r.normalized_student_id || r.student_id_raw, msg]
          );
          rowOutcomes.push({ rowNumber: r.rowNumber, student_id: r.normalized_student_id || r.student_id_raw, status: 'FAILED', message: msg });
        }
      }

      const finalStatus = succeeded === 0 ? 'FAILED' : failed === 0 ? 'COMPLETED' : 'PARTIAL';
      execute(
        `UPDATE bulk_import_batches
         SET total_rows = ?, valid_rows = ?, invalid_rows = ?, successful_rows = ?, failed_rows = ?, import_status = ?, completed_at = ?
         WHERE import_id = ?`,
        [rows.length, validCount, invalidCount, succeeded, failed, finalStatus, new Date().toISOString(), batchId]
      );

      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'BULK_IMPORT_COMMITTED',
        entityType: 'bulk_import_batch',
        entityId: batchId,
        ipAddress: getClientIp(req),
        description: `Bulk import "${parsed.fileName}": ${succeeded} activated, ${failed} failed (status: ${finalStatus}).`,
      });

      res.json({
        ok: true,
        import_id: batchId,
        status: finalStatus,
        totalRows: rows.length,
        succeeded,
        failed,
        outcomes: rowOutcomes,
      });
    } catch (err) {
      sendError(res, err, 'Bulk import commit failed.');
    }
  });

  app.get('/api/admin/students/import/batches', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
    try {
      const batches = queryAll(
        `SELECT b.*, u.login_id AS admin_login_id
         FROM bulk_import_batches b
         LEFT JOIN users u ON u.id = b.imported_by_admin_id
         ORDER BY b.created_at DESC
         LIMIT 50`
      );
      res.json({ batches });
    } catch (err) {
      sendError(res, err, 'Failed to load bulk import batches.');
    }
  });

  app.get('/api/admin/students/import/batches/:importId/errors.csv', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const importId = Number(req.params.importId);
      const errs = queryAll<{ row_number: number; student_id_raw: string; error_code: string; error_description: string }>(
        `SELECT row_number, student_id_raw, error_code, error_description FROM bulk_import_errors WHERE import_id = ? ORDER BY row_number ASC`,
        [importId]
      );
      const csv = toCsv(
        ['Row Number', 'Student ID', 'Error Code', 'Error Description'],
        errs.map((e) => [e.row_number, e.student_id_raw, e.error_code, e.error_description])
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="dapms_import_${importId}_errors.csv"`);
      res.send(csv);
    } catch (err) {
      sendError(res, err, 'Failed to export error report.');
    }
  });

  // =========================================================
  // ADMIN REGISTRATION DASHBOARD & STUDENT HISTORY
  // =========================================================
  app.get('/api/admin/registration/dashboard', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
    try {
      const totalActive = queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM students WHERE status = 'Active'`)?.c || 0;
      const totalBeds = queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM beds`)?.c || 0;
      const occupiedBeds = queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM bed_assignments WHERE assignment_status = 'ACTIVE'`)?.c || 0;
      const pendingPasswordSetup = queryOne<{ c: number }>(
        `SELECT COUNT(*) AS c
         FROM students s
         JOIN users u ON u.id = s.user_id
         WHERE s.status = 'Active' AND u.is_registered = 0`
      )?.c || 0;

      const byBatch = queryAll(`SELECT entry_year, COUNT(*) AS count FROM students WHERE status = 'Active' GROUP BY entry_year ORDER BY entry_year ASC`);
      const byGender = queryAll(`SELECT gender, COUNT(*) AS count FROM students WHERE status = 'Active' GROUP BY gender`);
      const byCollege = queryAll(`SELECT college, COUNT(*) AS count FROM students WHERE status = 'Active' GROUP BY college ORDER BY count DESC`);
      const byDepartment = queryAll(`SELECT college, department, COUNT(*) AS count FROM students WHERE status = 'Active' GROUP BY college, department ORDER BY count DESC LIMIT 20`);
      const byAdStatus = queryAll(`SELECT admission_status, COUNT(*) AS count FROM students WHERE status = 'Active' GROUP BY admission_status ORDER BY count DESC`);
      const byBlock = queryAll(
        `SELECT b.block_code, b.gender, b.total_beds,
                (SELECT COUNT(*) FROM bed_assignments ba WHERE ba.block_id = b.id AND ba.assignment_status = 'ACTIVE') AS occupied
         FROM blocks b ORDER BY b.block_number ASC`
      );
      const recentRegistrations = queryAll(
        `SELECT s.id, s.normalized_student_id, s.full_name, s.entry_year, s.gender, s.college, s.department,
                s.admission_status, s.activation_method, s.registered_at, s.created_at,
                b.block_code, r.room_number, bd.bed_number, u.is_registered
         FROM students s
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN beds bd ON bd.id = s.bed_id
         LEFT JOIN users u ON u.id = s.user_id
         ORDER BY s.created_at DESC
         LIMIT 10`
      );
      const recentTransfers = queryAll(
        `SELECT tl.transfer_id, tl.transfer_type, tl.reason, tl.transferred_at,
                s.normalized_student_id, s.full_name,
                pb.block_code AS prev_block_code, tl.previous_dorm_number, tl.previous_bed_number,
                nb.block_code AS new_block_code, tl.new_dorm_number, tl.new_bed_number
         FROM transfer_logs tl
         JOIN students s ON s.id = tl.student_id
         LEFT JOIN blocks pb ON pb.id = tl.previous_block_id
         LEFT JOIN blocks nb ON nb.id = tl.new_block_id
         WHERE tl.transfer_type IN ('TRANSFER', 'SWAP', 'RELEASE')
         ORDER BY tl.transferred_at DESC
         LIMIT 10`
      );
      const recentImports = queryAll(
        `SELECT import_id, original_file_name, total_rows, successful_rows, failed_rows, import_status, created_at
         FROM bulk_import_batches
         ORDER BY created_at DESC
         LIMIT 8`
      );

      res.json({
        summary: {
          totalActive,
          totalBeds,
          occupiedBeds,
          availableBeds: Math.max(0, totalBeds - occupiedBeds),
          pendingPasswordSetup,
        },
        byBatch,
        byGender,
        byCollege,
        byDepartment,
        byAdStatus,
        byBlock,
        recentRegistrations,
        recentTransfers,
        recentImports,
      });
    } catch (err) {
      sendError(res, err, 'Failed to load registration dashboard.');
    }
  });

  app.get('/api/admin/students/:id/history', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const student = queryOne(
        `SELECT s.id, s.normalized_student_id, s.full_name, s.entry_year, s.gender, s.college, s.department,
                s.admission_status, s.status, s.activation_method, s.registered_at,
                u.is_registered, ru.login_id AS registered_by_login_id
         FROM students s
         LEFT JOIN users u ON u.id = s.user_id
         LEFT JOIN users ru ON ru.id = s.registered_by_admin_id
         WHERE s.id = ?`,
        [id]
      );
      if (!student) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }
      const assignments = queryAll(
        `SELECT ba.assignment_id, b.block_code, ba.dorm_number, ba.bed_number, ba.assignment_status,
                ba.assigned_at, ba.released_at, u.login_id AS admin_login_id
         FROM bed_assignments ba
         JOIN blocks b ON b.id = ba.block_id
         LEFT JOIN users u ON u.id = ba.assigned_by_admin_id
         WHERE ba.student_id = ?
         ORDER BY ba.assigned_at DESC, ba.assignment_id DESC`,
        [id]
      );
      const transfers = queryAll(
        `SELECT tl.transfer_id, tl.transfer_type, tl.reason, tl.transferred_at,
                pb.block_code AS prev_block_code, tl.previous_dorm_number, tl.previous_bed_number,
                nb.block_code AS new_block_code, tl.new_dorm_number, tl.new_bed_number,
                u.login_id AS admin_login_id
         FROM transfer_logs tl
         LEFT JOIN blocks pb ON pb.id = tl.previous_block_id
         LEFT JOIN blocks nb ON nb.id = tl.new_block_id
         LEFT JOIN users u ON u.id = tl.transferred_by_admin_id
         WHERE tl.student_id = ?
         ORDER BY tl.transferred_at DESC, tl.transfer_id DESC`,
        [id]
      );
      const latestToken = queryOne<{ expires_at: string; used_at: string | null; created_at: string }>(
        `SELECT expires_at, used_at, created_at FROM student_activation_tokens WHERE student_id = ? ORDER BY created_at DESC LIMIT 1`,
        [id]
      );
      const services = getStudentServices(id);
      const serviceSummary = getStudentServiceSummary(id);
      res.json({ student, assignments, transfers, latestToken, services, serviceSummary });
    } catch (err) {
      sendError(res, err, 'Failed to load student registration history.');
    }
  });
}
