import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import {
  queryAll,
  queryOne,
  execute,
  withTransaction,
  getTodayDate,
  getFloorRangesForBlock,
  validateRoomFloorConsistency,
} from './db.ts';
import {
  clearFailedLogins,
  getClientIp,
  getRateLimitKey,
  hashPassword,
  isRateLimited,
  logAudit,
  recordFailedLogin,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from './auth.ts';
import { STUDENT_ID_MESSAGES, validateActiveBatchStudentId } from './studentId.ts';
import { compareRosterFields } from './textNormalize.ts';
import {
  ensureDefaultStudentServices,
  getStudentServices,
  getStudentServiceSummary,
  upsertStudentRegistry,
} from './serviceAccess.ts';

const UPLOAD_ROOT = path.resolve(process.cwd(), 'storage', 'uploads', 'id_docs');
const MAX_ID_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB

const COMMON_WEAK_PASSWORDS = new Set([
  '12345678',
  '123456789',
  '1234567890',
  '87654321',
  '00000000',
  '11111111',
  'password',
  'password1',
  'password123',
  'qwertyui',
  'qwerty123',
  'abcdefgh',
  'admin123',
  'student1',
  'student123',
  'samara123',
]);

function ensureUploadDir(): void {
  if (!fs.existsSync(UPLOAD_ROOT)) {
    fs.mkdirSync(UPLOAD_ROOT, { recursive: true });
  }
}

function validatePasswordStrength(password: string, studentIdNorm: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password/PIN must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password/PIN must not exceed 128 characters.';
  }
  const lower = password.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) {
    return 'This password/PIN is too weak or easily guessed. Please choose a stronger one.';
  }
  if (/^(.)\1{7,}$/.test(password)) {
    return 'Password/PIN cannot consist of a single repeated character.';
  }
  if (lower.includes(studentIdNorm.toLowerCase()) || lower.includes(studentIdNorm.slice(2).toLowerCase())) {
    return 'Password/PIN must not contain your Student ID.';
  }
  return null;
}

/**
 * Validates and securely writes a base64 data URL image outside any public static directory.
 * Checks MIME allowlist, decoded byte size, and actual binary magic bytes.
 */
function saveUploadedIdDocument(
  applicationId: number,
  dataUrl: string,
  originalFileName?: string
): { documentId: number; storageFileName: string; mimeType: string; fileSize: number } | { error: string } {
  const match = String(dataUrl).trim().match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match) {
    return { error: 'Invalid ID image format. Only PNG, JPEG, or WebP images are accepted.' };
  }
  const mimeType = match[1];
  const base64Body = match[2].replace(/\s+/g, '');
  const buf = Buffer.from(base64Body, 'base64');
  if (buf.length === 0 || buf.length > MAX_ID_IMAGE_BYTES) {
    return { error: 'Uploaded ID image must be between 1 byte and 3 MB.' };
  }

  // Verify real magic bytes match declared MIME type
  const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp =
    buf.length >= 12 &&
    buf.slice(0, 4).toString('ascii') === 'RIFF' &&
    buf.slice(8, 12).toString('ascii') === 'WEBP';

  if ((mimeType === 'image/png' && !isPng) || (mimeType === 'image/jpeg' && !isJpeg) || (mimeType === 'image/webp' && !isWebp)) {
    return { error: 'Uploaded file contents do not match the declared image type.' };
  }

  const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
  ensureUploadDir();
  const storageFileName = `app_${applicationId}_${crypto.randomUUID()}.${ext}`;
  const fullPath = path.resolve(UPLOAD_ROOT, storageFileName);
  if (!fullPath.startsWith(UPLOAD_ROOT + path.sep)) {
    return { error: 'Invalid upload destination path.' };
  }
  fs.writeFileSync(fullPath, buf);

  const safeOrig = String(originalFileName || `id_card.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
  const res = execute(
    `INSERT INTO student_registration_documents (application_id, storage_file_name, original_file_name, mime_type, file_size, uploaded_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [applicationId, storageFileName, safeOrig, mimeType, buf.length, new Date().toISOString()]
  );

  return { documentId: res.lastInsertRowid, storageFileName, mimeType, fileSize: buf.length };
}

function sendSecureDocument(res: Response, doc: { storage_file_name: string; mime_type: string; original_file_name: string }): void {
  const safeName = path.basename(doc.storage_file_name);
  const fullPath = path.resolve(UPLOAD_ROOT, safeName);
  if (!fullPath.startsWith(UPLOAD_ROOT + path.sep) || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'Uploaded ID document file was not found on server storage.' });
    return;
  }
  res.setHeader('Content-Type', doc.mime_type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
  fs.createReadStream(fullPath).pipe(res);
}

function createNotification(params: {
  userId?: number | null;
  roleTarget: 'user' | 'admin';
  type: string;
  title: string;
  message: string;
  applicationId?: number | null;
}): void {
  execute(
    `INSERT INTO in_app_notifications (user_id, role_target, type, title, message, application_id, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      params.userId ?? null,
      params.roleTarget,
      params.type,
      params.title,
      params.message,
      params.applicationId ?? null,
      new Date().toISOString(),
    ]
  );
}

function makeApplicationRef(applicationId: number): string {
  const year = new Date().getFullYear();
  return `APP-${year}-${String(applicationId).padStart(5, '0')}`;
}

function getRestrictedFiveServicesPreview() {
  const defs = queryAll<{
    id: number;
    service_code: string;
    service_name: string;
    description: string;
    is_default: number;
    is_optional: number;
  }>(`SELECT id, service_code, service_name, description, is_default, is_optional FROM service_definitions WHERE is_default = 1 AND is_active = 1 ORDER BY sort_order ASC`);
  return defs.map((d) => ({
    id: 0,
    service_id: d.id,
    service_code: d.service_code,
    service_name: d.service_name,
    description: d.description,
    is_default: d.is_default,
    is_optional: d.is_optional,
    service_status: 'RESTRICTED' as const,
    restriction_reason: 'Registration is awaiting Admin approval.',
    manually_revoked: 0,
    granted_at: '',
    updated_at: '',
    granted_by_login_id: null,
    updated_by_login_id: null,
  }));
}

function isBedCurrentlyOccupied(bedId: number): boolean {
  const bed = queryOne<{ status: string }>(`SELECT status FROM beds WHERE id = ?`, [bedId]);
  if (!bed || bed.status !== 'available') return true;
  const activeAssign = queryOne<{ id: number }>(
    `SELECT assignment_id AS id FROM bed_assignments WHERE bed_id = ? AND assignment_status = 'ACTIVE'`,
    [bedId]
  );
  if (activeAssign) return true;
  const stu = queryOne<{ id: number }>(`SELECT id FROM students WHERE bed_id = ?`, [bedId]);
  return Boolean(stu);
}

function resolveAcademicCatalog(input: {
  college?: string;
  college_id?: number | null;
  department?: string;
  department_id?: number | null;
  program?: string;
  program_id?: number | null;
  admission_status?: string;
  ad_status_id?: number | null;
}): {
  ok: true;
  college: string;
  college_id: number | null;
  department: string;
  department_id: number | null;
  program: string;
  program_id: number | null;
  admission_status: string;
  ad_status_id: number | null;
} | { ok: false; error: string } {
  const hasCatalog = (queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM colleges WHERE is_active = 1`)?.c || 0) > 0;
  let collegeName = String(input.college || '').trim().slice(0, 160);
  let collegeId: number | null = input.college_id ? Number(input.college_id) : null;
  let deptName = String(input.department || '').trim().slice(0, 160);
  let deptId: number | null = input.department_id ? Number(input.department_id) : null;
  let programName = String(input.program || '').trim().slice(0, 160);
  let programId: number | null = input.program_id ? Number(input.program_id) : null;

  if (collegeId) {
    const c = queryOne<{ id: number; name: string }>(`SELECT id, name FROM colleges WHERE id = ? AND is_active = 1`, [collegeId]);
    if (!c) return { ok: false, error: 'Selected college is invalid or inactive.' };
    collegeName = c.name;
  } else if (hasCatalog && collegeName) {
    const c = queryOne<{ id: number; name: string }>(`SELECT id, name FROM colleges WHERE LOWER(name) = LOWER(?) AND is_active = 1`, [collegeName]);
    if (c) {
      collegeId = c.id;
      collegeName = c.name;
    }
  }

  if (deptId) {
    const d = queryOne<{ id: number; college_id: number; name: string }>(`SELECT id, college_id, name FROM departments WHERE id = ? AND is_active = 1`, [deptId]);
    if (!d) return { ok: false, error: 'Selected department is invalid or inactive.' };
    if (collegeId && d.college_id !== collegeId) {
      return { ok: false, error: 'Selected department does not belong to the chosen college.' };
    }
    deptName = d.name;
  } else if (collegeId && deptName) {
    const d = queryOne<{ id: number; name: string }>(
      `SELECT id, name FROM departments WHERE college_id = ? AND LOWER(name) = LOWER(?) AND is_active = 1`,
      [collegeId, deptName]
    );
    if (d) {
      deptId = d.id;
      deptName = d.name;
    }
  }

  if (programId) {
    const p = queryOne<{ id: number; department_id: number; name: string }>(`SELECT id, department_id, name FROM programs WHERE id = ? AND is_active = 1`, [programId]);
    if (!p) return { ok: false, error: 'Selected program is invalid or inactive.' };
    if (deptId && p.department_id !== deptId) {
      return { ok: false, error: 'Selected program does not belong to the chosen department.' };
    }
    programName = p.name;
  } else if (deptId && programName) {
    const p = queryOne<{ id: number; name: string }>(
      `SELECT id, name FROM programs WHERE department_id = ? AND LOWER(name) = LOWER(?) AND is_active = 1`,
      [deptId, programName]
    );
    if (p) {
      programId = p.id;
      programName = p.name;
    }
  }

  if (!collegeName || !deptName || !programName) {
    return { ok: false, error: 'College, Department, and Program are all required.' };
  }

  let adStatusId: number | null = input.ad_status_id ? Number(input.ad_status_id) : null;
  let adStatusName = String(input.admission_status || '').trim().slice(0, 100);
  if (adStatusId) {
    const st = queryOne<{ id: number; name: string }>(`SELECT id, name FROM admission_statuses WHERE id = ? AND is_active = 1`, [adStatusId]);
    if (!st) return { ok: false, error: 'Selected admission status is invalid or inactive.' };
    adStatusName = st.name;
  } else if (adStatusName) {
    const st = queryOne<{ id: number; name: string }>(
      `SELECT id, name FROM admission_statuses WHERE LOWER(name) = LOWER(?) OR LOWER(code) = LOWER(?)`,
      [adStatusName, adStatusName]
    );
    if (st) {
      adStatusId = st.id;
      adStatusName = st.name;
    } else if (adStatusName.toLowerCase() === 'regular / degree') {
      const reg = queryOne<{ id: number; name: string }>(`SELECT id, name FROM admission_statuses WHERE is_active = 1 AND code = 'REG' LIMIT 1`);
      if (reg) {
        adStatusId = reg.id;
        adStatusName = reg.name;
      }
    }
  } else {
    const def = queryOne<{ id: number; name: string }>(`SELECT id, name FROM admission_statuses WHERE is_active = 1 AND code = 'REG' LIMIT 1`);
    adStatusId = def?.id ?? null;
    adStatusName = def?.name || 'Regular';
  }

  return {
    ok: true,
    college: collegeName,
    college_id: collegeId,
    department: deptName,
    department_id: deptId,
    program: programName,
    program_id: programId,
    admission_status: adStatusName,
    ad_status_id: adStatusId,
  };
}

function validateRequestedAccommodation(input: {
  gender: 'Female' | 'Male';
  block_id?: number | string | null;
  room_id?: number | string | null;
  bed_id?: number | string | null;
  bed_number?: number | string | null;
}): {
  ok: true;
  block_id: number;
  block_code: string;
  floor_id: number;
  floor_number: number;
  room_id: number;
  room_number: string;
  bed_id: number;
  bed_number: number;
} | { ok: false; error: string } {
  const blockId = Number(input.block_id);
  const roomId = Number(input.room_id);
  if (!Number.isInteger(blockId) || blockId <= 0) {
    return { ok: false, error: 'Please select a requested dormitory block.' };
  }
  const block = queryOne<{ id: number; block_code: string; gender: string }>(`SELECT id, block_code, gender FROM blocks WHERE id = ?`, [blockId]);
  if (!block) {
    return { ok: false, error: 'Selected dormitory block does not exist.' };
  }
  if (block.gender !== input.gender) {
    return {
      ok: false,
      error: `${input.gender} students may only select ${input.gender === 'Female' ? 'Female blocks (B1–B10)' : 'Male blocks (B11–B25)'}.`,
    };
  }
  if (!Number.isInteger(roomId) || roomId <= 0) {
    return { ok: false, error: 'Please select a requested dorm room.' };
  }
  const room = queryOne<{ id: number; block_id: number; floor_id: number; room_number: string; floor_number: number }>(
    `SELECT r.id, r.block_id, r.floor_id, r.room_number, f.floor_number
     FROM rooms r
     JOIN floors f ON f.id = r.floor_id
     WHERE r.id = ? AND r.room_type = 'dorm'`,
    [roomId]
  );
  if (!room || room.block_id !== block.id) {
    return { ok: false, error: 'Selected dorm room does not belong to the chosen block.' };
  }
  const floorCheck = validateRoomFloorConsistency(room.id);
  if (!floorCheck.ok) {
    return { ok: false, error: floorCheck.error || 'Selected dorm room does not match its floor range.' };
  }

  let bed: { id: number; bed_number: number; room_id: number } | null = null;
  if (input.bed_id && Number.isInteger(Number(input.bed_id))) {
    bed = queryOne(`SELECT id, bed_number, room_id FROM beds WHERE id = ?`, [Number(input.bed_id)]);
  } else if (input.bed_number && Number.isInteger(Number(input.bed_number))) {
    bed = queryOne(`SELECT id, bed_number, room_id FROM beds WHERE room_id = ? AND bed_number = ?`, [room.id, Number(input.bed_number)]);
  }
  if (!bed || bed.room_id !== room.id) {
    return { ok: false, error: 'Please select a valid bed (Bed 1–6) within the chosen dorm room.' };
  }

  return {
    ok: true,
    block_id: block.id,
    block_code: block.block_code,
    floor_id: room.floor_id,
    floor_number: room.floor_number,
    room_id: room.id,
    room_number: room.room_number,
    bed_id: bed.id,
    bed_number: bed.bed_number,
  };
}

function getOfficialRosterForComparison(normalizedId: string): {
  student_id: string;
  full_name: string;
  gender: string;
  college: string;
  department: string;
  program: string;
  admission_status: string;
} | null {
  const reg = queryOne<{
    student_id: string;
    full_name: string;
    gender: string;
    college: string;
    department: string;
    program: string;
    admission_status: string;
  }>(
    `SELECT student_id, full_name, gender, college, department, program, admission_status
     FROM student_registry WHERE normalized_student_id = ?`,
    [normalizedId]
  );
  if (reg) return { ...reg };
  const stu = queryOne<{
    student_id: string;
    full_name: string;
    gender: string;
    college: string;
    department: string;
    program: string;
    admission_status: string;
  }>(
    `SELECT student_id, full_name, gender, college, department, program, admission_status
     FROM students WHERE normalized_student_id = ?`,
    [normalizedId]
  );
  return stu ? { ...stu } : null;
}

function enrichApplicationDetail(applicationId: number) {
  const row = queryOne<Record<string, unknown>>(
    `SELECT srr.*,
            rb.block_code AS requested_block_code, rb.name AS requested_block_name, rb.gender AS requested_block_gender,
            rf.floor_number AS requested_floor_number,
            rr.room_number AS requested_room_number,
            adm.login_id AS reviewed_by_login_id, adm.full_name AS reviewed_by_name
     FROM student_registration_requests srr
     LEFT JOIN blocks rb ON rb.id = srr.requested_block_id
     LEFT JOIN floors rf ON rf.id = srr.requested_floor_id
     LEFT JOIN rooms rr ON rr.id = srr.requested_room_id
     LEFT JOIN users adm ON adm.id = srr.reviewed_by_admin_id
     WHERE srr.application_id = ?`,
    [applicationId]
  );
  if (!row) return null;

  const doc = queryOne<{ document_id: number; original_file_name: string; mime_type: string; file_size: number; uploaded_at: string }>(
    `SELECT document_id, original_file_name, mime_type, file_size, uploaded_at
     FROM student_registration_documents
     WHERE application_id = ?
     ORDER BY document_id DESC LIMIT 1`,
    [applicationId]
  );

  const history = queryAll(
    `SELECT h.id, h.action, h.previous_status, h.new_status, h.acted_role, h.reason,
            h.previous_values_json, h.new_values_json, h.acted_at,
            u.login_id AS acted_by_login_id, u.full_name AS acted_by_name
     FROM registration_review_history h
     LEFT JOIN users u ON u.id = h.acted_by_user_id
     WHERE h.application_id = ?
     ORDER BY h.id DESC`,
    [applicationId]
  );

  const requestedBedId = row.requested_bed_id ? Number(row.requested_bed_id) : null;
  const requestedBedAvailable = requestedBedId ? !isBedCurrentlyOccupied(requestedBedId) : false;

  const requestedRoomId = row.requested_room_id ? Number(row.requested_room_id) : null;
  const availableBedsInRequestedDorm = requestedRoomId
    ? queryAll<{ bed_id: number; bed_number: number; status: string }>(
        `SELECT b.id AS bed_id, b.bed_number, b.status
         FROM beds b
         WHERE b.room_id = ?
           AND b.status = 'available'
           AND NOT EXISTS (SELECT 1 FROM bed_assignments ba WHERE ba.bed_id = b.id AND ba.assignment_status = 'ACTIVE')
           AND NOT EXISTS (SELECT 1 FROM students s WHERE s.bed_id = b.id)
         ORDER BY b.bed_number ASC`,
        [requestedRoomId]
      )
    : [];

  const linkedStudentId = row.student_id ? Number(row.student_id) : null;
  const services =
    row.application_status === 'APPROVED' && linkedStudentId
      ? getStudentServices(linkedStudentId)
      : getRestrictedFiveServicesPreview();

  const safeParse = (raw: unknown) => {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };

  return {
    ...row,
    requested_bed_available: requestedBedAvailable,
    available_beds_in_requested_dorm: availableBedsInRequestedDorm,
    document: doc || null,
    has_document: Boolean(doc),
    submitted_snapshot: safeParse(row.submitted_snapshot_json),
    official_snapshot: safeParse(row.official_snapshot_json),
    approved_snapshot: safeParse(row.approved_snapshot_json),
    mismatched_field_list:
      typeof row.mismatched_fields === 'string' && row.mismatched_fields
        ? row.mismatched_fields.split(',').filter(Boolean)
        : [],
    history,
    services,
  };
}

export function registerSelfRegistrationRoutes(app: Express): void {
  // =========================================================
  // PUBLIC: NON-PII ACCOMMODATION LOOKUP & ID CHECK
  // =========================================================
  app.get('/api/public/registration/blocks', (req: Request, res: Response) => {
    const gender = String(req.query.gender || '').trim();
    if (gender !== 'Female' && gender !== 'Male') {
      res.status(400).json({ error: 'Please specify gender as Female or Male.' });
      return;
    }
    const blocks = queryAll(
      `SELECT b.id, b.block_code, b.block_number, b.name, b.gender, bt.template_code, b.total_dorms, b.total_beds
       FROM blocks b
       JOIN block_templates bt ON bt.id = b.template_id
       WHERE b.gender = ?
       ORDER BY b.block_number ASC`,
      [gender]
    );
    res.json({ blocks });
  });

  app.get('/api/public/registration/blocks/:blockId/dorms', (req: Request, res: Response) => {
    const blockId = Number(req.params.blockId);
    if (!Number.isInteger(blockId) || blockId <= 0) {
      res.status(400).json({ error: 'Invalid block ID.' });
      return;
    }
    const floors = getFloorRangesForBlock(blockId);
    const dorms = queryAll(
      `SELECT r.id AS room_id, r.room_number, f.floor_number,
              COALESCE(f.floor_name, 'Floor ' || f.floor_number) AS floor_name,
              f.start_dorm_number, f.end_dorm_number,
              CAST(SUBSTR(r.room_number, 6) AS INTEGER) AS dorm_num,
              COUNT(b.id) AS total_beds,
              SUM(CASE WHEN b.status = 'available'
                        AND NOT EXISTS (SELECT 1 FROM bed_assignments ba WHERE ba.bed_id = b.id AND ba.assignment_status = 'ACTIVE')
                        AND NOT EXISTS (SELECT 1 FROM students s WHERE s.bed_id = b.id)
                  THEN 1 ELSE 0 END) AS available_beds
       FROM rooms r
       JOIN floors f ON f.id = r.floor_id
       LEFT JOIN beds b ON b.room_id = r.id
       WHERE r.block_id = ? AND r.room_type = 'dorm'
       GROUP BY r.id, r.room_number, f.floor_number, f.floor_name, f.start_dorm_number, f.end_dorm_number
       ORDER BY dorm_num ASC, r.id ASC`,
      [blockId]
    );
    res.json({ floors, dorms });
  });

  app.get('/api/public/registration/dorms/:roomId/beds', (req: Request, res: Response) => {
    const roomId = Number(req.params.roomId);
    if (!Number.isInteger(roomId) || roomId <= 0) {
      res.status(400).json({ error: 'Invalid dorm room ID.' });
      return;
    }
    const beds = queryAll<{ bed_id: number; bed_number: number; is_available: number }>(
      `SELECT b.id AS bed_id, b.bed_number,
              CASE WHEN b.status = 'available'
                        AND NOT EXISTS (SELECT 1 FROM bed_assignments ba WHERE ba.bed_id = b.id AND ba.assignment_status = 'ACTIVE')
                        AND NOT EXISTS (SELECT 1 FROM students s WHERE s.bed_id = b.id)
                   THEN 1 ELSE 0 END AS is_available
       FROM beds b
       WHERE b.room_id = ?
       ORDER BY b.bed_number ASC`,
      [roomId]
    );
    res.json({ beds: beds.map((b) => ({ bed_id: b.bed_id, bed_number: b.bed_number, is_available: Boolean(b.is_available) })) });
  });

  app.get('/api/public/registration/check-id', (req: Request, res: Response) => {
    const raw = typeof req.query.student_id === 'string' ? req.query.student_id : '';
    const check = validateActiveBatchStudentId(raw);
    if (!check.ok) {
      res.json({ valid: false, duplicate: false, code: check.code, message: check.message });
      return;
    }
    const normId = check.data.normalizedId;
    const existingApp = queryOne<{ application_status: string }>(
      `SELECT application_status FROM student_registration_requests
       WHERE student_code = ? AND application_status IN ('PENDING_APPROVAL', 'CORRECTION_REQUESTED', 'APPROVED')
       ORDER BY application_id DESC LIMIT 1`,
      [normId]
    );
    if (existingApp) {
      res.json({
        valid: false,
        duplicate: true,
        existingStatus: existingApp.application_status,
        message:
          existingApp.application_status === 'APPROVED'
            ? 'An approved account already exists for this Student ID. Please sign in.'
            : 'A registration application for this Student ID is already pending Admin approval. Please sign in to check your status.',
      });
      return;
    }
    const existingUser = queryOne<{ is_registered: number; is_activated: number }>(
      `SELECT u.is_registered, u.is_activated
       FROM users u
       LEFT JOIN students s ON s.user_id = u.id
       WHERE UPPER(u.login_id) = ? OR s.normalized_student_id = ?`,
      [normId, normId]
    );
    if (existingUser && (existingUser.is_registered === 1 || existingUser.is_activated === 1)) {
      res.json({
        valid: false,
        duplicate: true,
        existingStatus: 'ACTIVE',
        message: STUDENT_ID_MESSAGES.DUPLICATE,
      });
      return;
    }
    res.json({
      valid: true,
      duplicate: false,
      normalizedId: check.data.normalizedId,
      entryYear: check.data.entryYear,
      batchLabel: check.data.batchLabel,
      message: `Eligible · Batch ${check.data.batchLabel}`,
    });
  });

  // =========================================================
  // PUBLIC: STUDENT SELF-REGISTRATION (PENDING_APPROVAL ONLY)
  // Never calls Admin direct activation & never reserves a bed
  // =========================================================
  app.post('/api/public/student/register', (req: Request, res: Response) => {
    try {
      const ip = getClientIp(req);
      const rawId = typeof req.body?.studentId === 'string' ? req.body.studentId.trim() : '';
      const idCheck = validateActiveBatchStudentId(rawId);
      if (!idCheck.ok) {
        res.status(400).json({ error: idCheck.message, code: idCheck.code });
        return;
      }
      const parsed = idCheck.data;

      const rlKey = getRateLimitKey(req, `SELF_REG_${parsed.normalizedId}`);
      if (isRateLimited(rlKey)) {
        res.status(429).json({ error: 'Too many registration attempts. Please wait 15 minutes and try again.' });
        return;
      }

      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim().slice(0, 120) : '';
      const gender = req.body?.gender === 'Female' ? 'Female' : req.body?.gender === 'Male' ? 'Male' : null;
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const confirmPassword = typeof req.body?.confirmPassword === 'string' ? req.body.confirmPassword : '';
      const registrationMethod = req.body?.registrationMethod === 'ID_SCAN' ? 'ID_SCAN' : 'MANUAL_FORM';
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().slice(0, 160) : '';
      const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim().slice(0, 40) : '';

      if (fullName.length < 3) {
        res.status(400).json({ error: 'Full Name is required (at least 3 characters).' });
        return;
      }
      if (!gender) {
        res.status(400).json({ error: 'Please select Female or Male gender.' });
        return;
      }
      const pwdErr = validatePasswordStrength(password, parsed.normalizedId);
      if (pwdErr) {
        res.status(400).json({ error: pwdErr });
        return;
      }
      if (password !== confirmPassword) {
        res.status(400).json({ error: 'Password/PIN and confirmation do not match.' });
        return;
      }

      const catalogRes = resolveAcademicCatalog({
        college: req.body?.college,
        college_id: req.body?.college_id,
        department: req.body?.department,
        department_id: req.body?.department_id,
        program: req.body?.program,
        program_id: req.body?.program_id,
        admission_status: req.body?.admission_status,
        ad_status_id: req.body?.ad_status_id,
      });
      if (!catalogRes.ok) {
        res.status(400).json({ error: catalogRes.error });
        return;
      }

      const accomRes = validateRequestedAccommodation({
        gender,
        block_id: req.body?.block_id,
        room_id: req.body?.room_id,
        bed_id: req.body?.bed_id,
        bed_number: req.body?.bed_number,
      });
      if (!accomRes.ok) {
        res.status(400).json({ error: accomRes.error });
        return;
      }

      // Prevent duplicates: existing ACTIVE account or PENDING/CORRECTION_REQUESTED application
      const existingActiveUser = queryOne<{ id: number; is_registered: number; is_activated: number; status: string }>(
        `SELECT u.id, u.is_registered, u.is_activated, u.status
         FROM users u
         LEFT JOIN students s ON s.user_id = u.id
         WHERE UPPER(u.login_id) = ? OR s.normalized_student_id = ?`,
        [parsed.normalizedId, parsed.normalizedId]
      );
      if (existingActiveUser && (existingActiveUser.is_registered === 1 || existingActiveUser.is_activated === 1)) {
        res.status(409).json({
          error: 'An active account already exists for this Student ID. Please sign in or contact the University Administration.',
          code: 'DUPLICATE_ACTIVE_ACCOUNT',
        });
        return;
      }

      const existingApp = queryOne<{ application_id: number; application_ref: string; application_status: string }>(
        `SELECT application_id, application_ref, application_status
         FROM student_registration_requests
         WHERE student_code = ? AND application_status IN ('PENDING_APPROVAL', 'CORRECTION_REQUESTED', 'APPROVED')
         ORDER BY application_id DESC LIMIT 1`,
        [parsed.normalizedId]
      );
      if (existingApp) {
        res.status(409).json({
          error:
            existingApp.application_status === 'APPROVED'
              ? 'An approved registration already exists for this Student ID. Please sign in.'
              : `A registration application (${existingApp.application_ref}) for this Student ID is already ${existingApp.application_status === 'PENDING_APPROVAL' ? 'pending Admin approval' : 'waiting for your corrections'}. Please sign in to view your status.`,
          code: 'DUPLICATE_APPLICATION',
          existingStatus: existingApp.application_status,
          applicationRef: existingApp.application_ref,
        });
        return;
      }

      // Non-blocking roster comparison (aid for Admin review ONLY — NEVER blocks submission!)
      const officialRecord = getOfficialRosterForComparison(parsed.normalizedId);
      const submittedSnapshot = {
        student_id: parsed.normalizedId,
        entry_year_ec: parsed.entryYear,
        full_name: fullName,
        gender,
        college: catalogRes.college,
        department: catalogRes.department,
        program: catalogRes.program,
        admission_status: catalogRes.admission_status,
        requested_block: accomRes.block_code,
        requested_dorm: accomRes.room_number,
        requested_bed: accomRes.bed_number,
      };
      let mismatchDetected = 0;
      let mismatchedFields = '';
      if (officialRecord) {
        const cmp = compareRosterFields(
          {
            full_name: fullName,
            college: catalogRes.college,
            department: catalogRes.department,
            program: catalogRes.program,
            gender,
            admission_status: catalogRes.admission_status,
          },
          officialRecord
        );
        if (!cmp.allMatch) {
          mismatchDetected = 1;
          mismatchedFields = cmp.mismatchedFields.join(',');
        }
      }

      const now = new Date().toISOString();
      const passwordHash = hashPassword(password);
      const idImageDataUrl = typeof req.body?.idImageDataUrl === 'string' ? req.body.idImageDataUrl.trim() : '';
      const idImageFileName = typeof req.body?.idImageFileName === 'string' ? req.body.idImageFileName.trim() : '';

      const created = withTransaction(() => {
        // Reuse existing unactivated user linked to an unactivated student row, or create a brand new pending user
        let userId: number;
        let linkedStudentDbId: number | null = null;
        const existingStu = queryOne<{ id: number; user_id: number | null }>(
          `SELECT id, user_id FROM students WHERE normalized_student_id = ?`,
          [parsed.normalizedId]
        );
        if (existingStu) linkedStudentDbId = existingStu.id;

        if (existingActiveUser) {
          userId = existingActiveUser.id;
          execute(
            `UPDATE users SET password_hash = ?, full_name = ?, email = COALESCE(NULLIF(?, ''), email), phone = COALESCE(NULLIF(?, ''), phone),
                              status = 'Active', is_registered = 0, is_active = 1, is_activated = 0, approval_status = 'PENDING',
                              must_change_password = 0, updated_at = ?
             WHERE id = ?`,
            [passwordHash, fullName, email, phone, now, userId]
          );
        } else {
          const uRes = execute(
            `INSERT INTO users
               (login_id, password_hash, role_id, full_name, email, phone, status, is_registered, is_active, is_activated,
                approval_status, must_change_password, created_at, updated_at)
             VALUES (?, ?, 3, ?, ?, ?, 'Active', 0, 1, 0, 'PENDING', 0, ?, ?)`,
            [parsed.normalizedId, passwordHash, fullName, email, phone, now, now]
          );
          userId = uRes.lastInsertRowid;
        }

        const tempRef = `APP-TMP-${crypto.randomUUID()}`;
        const appRes = execute(
          `INSERT INTO student_registration_requests
             (application_ref, user_id, student_id, student_code, display_student_id, entry_year_ec,
              full_name, gender, college, college_id, department, department_id, program, program_id,
              admission_status, ad_status_id, requested_block_id, requested_floor_id, requested_room_id,
              requested_dorm_number, requested_bed_id, requested_bed_number, registration_method,
              application_status, mismatch_detected, mismatched_fields, submitted_snapshot_json,
              official_snapshot_json, submitted_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?)`,
          [
            tempRef,
            userId,
            linkedStudentDbId,
            parsed.normalizedId,
            parsed.displayId,
            parsed.entryYear,
            fullName,
            gender,
            catalogRes.college,
            catalogRes.college_id,
            catalogRes.department,
            catalogRes.department_id,
            catalogRes.program,
            catalogRes.program_id,
            catalogRes.admission_status,
            catalogRes.ad_status_id,
            accomRes.block_id,
            accomRes.floor_id,
            accomRes.room_id,
            accomRes.room_number,
            accomRes.bed_id,
            accomRes.bed_number,
            registrationMethod,
            mismatchDetected,
            mismatchedFields,
            JSON.stringify(submittedSnapshot),
            officialRecord ? JSON.stringify(officialRecord) : '',
            now,
            now,
            now,
          ]
        );
        const appId = appRes.lastInsertRowid;
        const applicationRef = makeApplicationRef(appId);
        execute(`UPDATE student_registration_requests SET application_ref = ? WHERE application_id = ?`, [applicationRef, appId]);

        if (idImageDataUrl) {
          const saved = saveUploadedIdDocument(appId, idImageDataUrl, idImageFileName);
          if ('error' in saved) {
            throw Object.assign(new Error(saved.error), { statusCode: 400 });
          }
        }

        execute(
          `INSERT INTO registration_review_history
             (application_id, action, previous_status, new_status, acted_by_user_id, acted_role, reason, new_values_json, acted_at)
           VALUES (?, 'SUBMITTED', NULL, 'PENDING_APPROVAL', ?, 'student', ?, ?, ?)`,
          [
            appId,
            userId,
            registrationMethod === 'ID_SCAN' ? 'Submitted via Student ID Card Scan' : 'Submitted via Manual Self-Registration',
            JSON.stringify(submittedSnapshot),
            now,
          ]
        );

        createNotification({
          userId,
          roleTarget: 'user',
          type: 'REGISTRATION_SUBMITTED',
          title: 'Registration Submitted',
          message: `Your application (${applicationRef}) has been submitted and is waiting for Admin approval. Your requested bed is not reserved yet.`,
          applicationId: appId,
        });
        createNotification({
          roleTarget: 'admin',
          type: 'NEW_STUDENT_APPLICATION',
          title: 'New Student Registration Application',
          message: `${fullName} (${parsed.normalizedId}, ${parsed.batchLabel}) submitted ${applicationRef} requesting ${accomRes.block_code} · ${accomRes.room_number} · Bed ${accomRes.bed_number}.`,
          applicationId: appId,
        });

        logAudit({
          userId,
          loginId: parsed.normalizedId,
          action: 'STUDENT_SELF_REGISTRATION_SUBMITTED',
          entityType: 'student_registration_request',
          entityId: applicationRef,
          ipAddress: ip,
          description: `Student ${parsed.normalizedId} (${parsed.batchLabel}) submitted self-registration ${applicationRef} (${registrationMethod}). Requested ${accomRes.block_code} ${accomRes.room_number} Bed ${accomRes.bed_number} (NOT reserved).${mismatchDetected ? ` Non-blocking roster diff: [${mismatchedFields}].` : ''}`,
        });

        return { appId, applicationRef };
      });

      clearFailedLogins(rlKey);
      res.status(201).json({
        ok: true,
        application_id: created.appId,
        application_ref: created.applicationRef,
        student_id: parsed.normalizedId,
        batch: parsed.batchLabel,
        submitted_at: now,
        application_status: 'PENDING_APPROVAL',
        message: 'Registration submitted! Waiting for Admin approval.',
      });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode;
      if (sc && err instanceof Error) {
        res.status(sc).json({ error: err.message });
        return;
      }
      console.error('[selfReg:submit]', err);
      res.status(500).json({ error: 'Failed to submit student registration application.' });
    }
  });

  // =========================================================
  // STUDENT: PENDING / REJECTED APPLICATION PORTAL
  // =========================================================
  app.get('/api/student/application', requireAuth, requireRole('student'), (req: AuthedRequest, res: Response) => {
    const appRow = queryOne<{ application_id: number }>(
      `SELECT application_id FROM student_registration_requests WHERE user_id = ? ORDER BY application_id DESC LIMIT 1`,
      [req.user!.id]
    );
    if (!appRow) {
      res.status(404).json({ error: 'No self-registration application found for your account.' });
      return;
    }
    const detail = enrichApplicationDetail(appRow.application_id);
    const notifications = queryAll(
      `SELECT id, type, title, message, application_id, is_read, created_at
       FROM in_app_notifications
       WHERE user_id = ?
       ORDER BY id DESC LIMIT 30`,
      [req.user!.id]
    );
    res.json({ application: detail, notifications });
  });

  app.get('/api/student/application/document', requireAuth, requireRole('student'), (req: AuthedRequest, res: Response) => {
    const appRow = queryOne<{ application_id: number }>(
      `SELECT application_id FROM student_registration_requests WHERE user_id = ? ORDER BY application_id DESC LIMIT 1`,
      [req.user!.id]
    );
    if (!appRow) {
      res.status(404).json({ error: 'Application not found.' });
      return;
    }
    const doc = queryOne<{ storage_file_name: string; mime_type: string; original_file_name: string }>(
      `SELECT storage_file_name, mime_type, original_file_name
       FROM student_registration_documents WHERE application_id = ? ORDER BY document_id DESC LIMIT 1`,
      [appRow.application_id]
    );
    if (!doc) {
      res.status(404).json({ error: 'No ID document uploaded.' });
      return;
    }
    sendSecureDocument(res, doc);
  });

  app.put('/api/student/application/resubmit', requireAuth, requireRole('student'), (req: AuthedRequest, res: Response) => {
    try {
      const existing = queryOne<{
        application_id: number;
        application_ref: string;
        student_code: string;
        application_status: string;
        submitted_snapshot_json: string;
      }>(
        `SELECT application_id, application_ref, student_code, application_status, submitted_snapshot_json
         FROM student_registration_requests
         WHERE user_id = ?
         ORDER BY application_id DESC LIMIT 1`,
        [req.user!.id]
      );
      if (!existing) {
        res.status(404).json({ error: 'No application found to resubmit.' });
        return;
      }
      if (existing.application_status !== 'REJECTED' && existing.application_status !== 'CORRECTION_REQUESTED') {
        res.status(409).json({ error: 'Only rejected or correction-requested applications can be edited and resubmitted.' });
        return;
      }

      const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim().slice(0, 120) : '';
      const gender = req.body?.gender === 'Female' ? 'Female' : req.body?.gender === 'Male' ? 'Male' : null;
      if (fullName.length < 3 || !gender) {
        res.status(400).json({ error: 'Valid Full Name and Gender are required.' });
        return;
      }

      const catalogRes = resolveAcademicCatalog({
        college: req.body?.college,
        college_id: req.body?.college_id,
        department: req.body?.department,
        department_id: req.body?.department_id,
        program: req.body?.program,
        program_id: req.body?.program_id,
        admission_status: req.body?.admission_status,
        ad_status_id: req.body?.ad_status_id,
      });
      if (!catalogRes.ok) {
        res.status(400).json({ error: catalogRes.error });
        return;
      }

      const accomRes = validateRequestedAccommodation({
        gender,
        block_id: req.body?.block_id,
        room_id: req.body?.room_id,
        bed_id: req.body?.bed_id,
        bed_number: req.body?.bed_number,
      });
      if (!accomRes.ok) {
        res.status(400).json({ error: accomRes.error });
        return;
      }

      const officialRecord = getOfficialRosterForComparison(existing.student_code);
      let mismatchDetected = 0;
      let mismatchedFields = '';
      if (officialRecord) {
        const cmp = compareRosterFields(
          {
            full_name: fullName,
            college: catalogRes.college,
            department: catalogRes.department,
            program: catalogRes.program,
            gender,
            admission_status: catalogRes.admission_status,
          },
          officialRecord
        );
        if (!cmp.allMatch) {
          mismatchDetected = 1;
          mismatchedFields = cmp.mismatchedFields.join(',');
        }
      }

      const newSnapshot = {
        student_id: existing.student_code,
        full_name: fullName,
        gender,
        college: catalogRes.college,
        department: catalogRes.department,
        program: catalogRes.program,
        admission_status: catalogRes.admission_status,
        requested_block: accomRes.block_code,
        requested_dorm: accomRes.room_number,
        requested_bed: accomRes.bed_number,
      };
      const now = new Date().toISOString();
      const idImageDataUrl = typeof req.body?.idImageDataUrl === 'string' ? req.body.idImageDataUrl.trim() : '';
      const idImageFileName = typeof req.body?.idImageFileName === 'string' ? req.body.idImageFileName.trim() : '';

      withTransaction(() => {
        execute(
          `UPDATE student_registration_requests
           SET full_name = ?, gender = ?, college = ?, college_id = ?, department = ?, department_id = ?,
               program = ?, program_id = ?, admission_status = ?, ad_status_id = ?,
               requested_block_id = ?, requested_floor_id = ?, requested_room_id = ?,
               requested_dorm_number = ?, requested_bed_id = ?, requested_bed_number = ?,
               application_status = 'PENDING_APPROVAL', mismatch_detected = ?, mismatched_fields = ?,
               submitted_snapshot_json = ?, official_snapshot_json = ?, submitted_at = ?, updated_at = ?
           WHERE application_id = ?`,
          [
            fullName,
            gender,
            catalogRes.college,
            catalogRes.college_id,
            catalogRes.department,
            catalogRes.department_id,
            catalogRes.program,
            catalogRes.program_id,
            catalogRes.admission_status,
            catalogRes.ad_status_id,
            accomRes.block_id,
            accomRes.floor_id,
            accomRes.room_id,
            accomRes.room_number,
            accomRes.bed_id,
            accomRes.bed_number,
            mismatchDetected,
            mismatchedFields,
            JSON.stringify(newSnapshot),
            officialRecord ? JSON.stringify(officialRecord) : '',
            now,
            now,
            existing.application_id,
          ]
        );
        execute(`UPDATE users SET full_name = ?, approval_status = 'PENDING', updated_at = ? WHERE id = ?`, [fullName, now, req.user!.id]);

        if (idImageDataUrl) {
          const saved = saveUploadedIdDocument(existing.application_id, idImageDataUrl, idImageFileName);
          if ('error' in saved) {
            throw Object.assign(new Error(saved.error), { statusCode: 400 });
          }
        }

        // Preserve previous rejection history — append a new RESUBMITTED entry
        execute(
          `INSERT INTO registration_review_history
             (application_id, action, previous_status, new_status, acted_by_user_id, acted_role, reason, previous_values_json, new_values_json, acted_at)
           VALUES (?, 'RESUBMITTED', ?, 'PENDING_APPROVAL', ?, 'student', 'Corrected and resubmitted by student.', ?, ?, ?)`,
          [existing.application_id, existing.application_status, req.user!.id, existing.submitted_snapshot_json, JSON.stringify(newSnapshot), now]
        );

        createNotification({
          userId: req.user!.id,
          roleTarget: 'user',
          type: 'REGISTRATION_RESUBMITTED',
          title: 'Application Resubmitted',
          message: `Your updated application (${existing.application_ref}) has been resubmitted and is waiting for Admin approval.`,
          applicationId: existing.application_id,
        });
        createNotification({
          roleTarget: 'admin',
          type: 'APPLICATION_RESUBMITTED',
          title: 'Student Application Resubmitted',
          message: `${fullName} (${existing.student_code}) resubmitted ${existing.application_ref} after updating details.`,
          applicationId: existing.application_id,
        });

        logAudit({
          userId: req.user!.id,
          loginId: existing.student_code,
          action: 'STUDENT_APPLICATION_RESUBMITTED',
          entityType: 'student_registration_request',
          entityId: existing.application_ref,
          ipAddress: getClientIp(req),
          description: `Student ${existing.student_code} resubmitted ${existing.application_ref} from ${existing.application_status} to PENDING_APPROVAL.`,
        });
      });

      res.json({
        ok: true,
        application_ref: existing.application_ref,
        application_status: 'PENDING_APPROVAL',
        message: 'Registration submitted! Waiting for Admin approval.',
      });
    } catch (err) {
      const sc = (err as { statusCode?: number })?.statusCode;
      if (sc && err instanceof Error) {
        res.status(sc).json({ error: err.message });
        return;
      }
      console.error('[selfReg:resubmit]', err);
      res.status(500).json({ error: 'Failed to resubmit registration application.' });
    }
  });

  // =========================================================
  // AUTHENTICATED: IN-APP NOTIFICATIONS (STUDENT & ADMIN)
  // =========================================================
  app.get('/api/notifications', requireAuth, (req: AuthedRequest, res: Response) => {
    const isAdmin = req.user!.role === 'admin';
    const items = isAdmin
      ? queryAll(
          `SELECT id, user_id, role_target, type, title, message, application_id, is_read, created_at
           FROM in_app_notifications
           WHERE role_target = 'admin' OR user_id = ?
           ORDER BY id DESC LIMIT 40`,
          [req.user!.id]
        )
      : queryAll(
          `SELECT id, user_id, role_target, type, title, message, application_id, is_read, created_at
           FROM in_app_notifications
           WHERE user_id = ?
           ORDER BY id DESC LIMIT 40`,
          [req.user!.id]
        );
    const unreadCount = items.filter((n) => Number((n as { is_read: number }).is_read) === 0).length;
    res.json({ notifications: items, unreadCount });
  });

  app.post('/api/notifications/:id/read', requireAuth, (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    if (req.user!.role === 'admin') {
      execute(`UPDATE in_app_notifications SET is_read = 1 WHERE id = ? AND (role_target = 'admin' OR user_id = ?)`, [id, req.user!.id]);
    } else {
      execute(`UPDATE in_app_notifications SET is_read = 1 WHERE id = ? AND user_id = ?`, [id, req.user!.id]);
    }
    res.json({ ok: true });
  });

  app.post('/api/notifications/read-all', requireAuth, (req: AuthedRequest, res: Response) => {
    if (req.user!.role === 'admin') {
      execute(`UPDATE in_app_notifications SET is_read = 1 WHERE role_target = 'admin' OR user_id = ?`, [req.user!.id]);
    } else {
      execute(`UPDATE in_app_notifications SET is_read = 1 WHERE user_id = ?`, [req.user!.id]);
    }
    res.json({ ok: true });
  });

  // =========================================================
  // ADMIN: PENDING STUDENT APPROVALS QUEUE
  // =========================================================
  app.get('/api/admin/registration-requests', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const status = String(req.query.status || '').trim().toUpperCase();
      const batch = Number(req.query.batch || 0);
      const gender = String(req.query.gender || '').trim();
      const college = String(req.query.college || '').trim().toLowerCase();
      const department = String(req.query.department || '').trim().toLowerCase();
      const dateFilter = String(req.query.date || '').trim();
      const search = String(req.query.search || '').trim().toLowerCase();
      const page = Math.max(1, Number(req.query.page || 1));
      const limit = Math.min(100, Math.max(5, Number(req.query.limit || 25)));
      const offset = (page - 1) * limit;

      const where: string[] = [];
      const params: Array<string | number> = [];

      if (['PENDING_APPROVAL', 'CORRECTION_REQUESTED', 'APPROVED', 'REJECTED'].includes(status)) {
        where.push(`srr.application_status = ?`);
        params.push(status);
      }
      if (batch >= 2014 && batch <= 2019) {
        where.push(`srr.entry_year_ec = ?`);
        params.push(batch);
      }
      if (gender === 'Female' || gender === 'Male') {
        where.push(`srr.gender = ?`);
        params.push(gender);
      }
      if (college) {
        where.push(`LOWER(srr.college) LIKE ?`);
        params.push(`%${college}%`);
      }
      if (department) {
        where.push(`LOWER(srr.department) LIKE ?`);
        params.push(`%${department}%`);
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
        where.push(`SUBSTR(srr.submitted_at, 1, 10) = ?`);
        params.push(dateFilter);
      }
      if (search) {
        where.push(`(LOWER(srr.student_code) LIKE ? OR LOWER(srr.full_name) LIKE ? OR LOWER(srr.application_ref) LIKE ? OR LOWER(srr.department) LIKE ?)`);
        const like = `%${search}%`;
        params.push(like, like, like, like);
      }

      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const total =
        queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM student_registration_requests srr ${whereSql}`, params)?.c || 0;

      const rows = queryAll(
        `SELECT srr.application_id, srr.application_ref, srr.student_code, srr.display_student_id,
                srr.entry_year_ec, srr.full_name, srr.gender, srr.college, srr.department, srr.program,
                srr.admission_status, srr.requested_block_id, srr.requested_room_id, srr.requested_dorm_number,
                srr.requested_bed_id, srr.requested_bed_number, srr.registration_method, srr.application_status,
                srr.mismatch_detected, srr.mismatched_fields, srr.rejection_reason, srr.submitted_at,
                srr.reviewed_at, srr.approved_at,
                rb.block_code AS requested_block_code,
                EXISTS (SELECT 1 FROM student_registration_documents d WHERE d.application_id = srr.application_id) AS has_document,
                CASE WHEN srr.requested_bed_id IS NOT NULL
                          AND EXISTS (SELECT 1 FROM beds b WHERE b.id = srr.requested_bed_id AND b.status = 'available')
                          AND NOT EXISTS (SELECT 1 FROM bed_assignments ba WHERE ba.bed_id = srr.requested_bed_id AND ba.assignment_status = 'ACTIVE')
                          AND NOT EXISTS (SELECT 1 FROM students s WHERE s.bed_id = srr.requested_bed_id)
                     THEN 1 ELSE 0 END AS requested_bed_available
         FROM student_registration_requests srr
         LEFT JOIN blocks rb ON rb.id = srr.requested_block_id
         ${whereSql}
         ORDER BY CASE srr.application_status
                    WHEN 'PENDING_APPROVAL' THEN 0
                    WHEN 'CORRECTION_REQUESTED' THEN 1
                    WHEN 'REJECTED' THEN 2
                    ELSE 3 END,
                  srr.submitted_at DESC
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
      );

      const counts = {
        pending: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM student_registration_requests WHERE application_status = 'PENDING_APPROVAL'`)?.c || 0,
        correctionRequested: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM student_registration_requests WHERE application_status = 'CORRECTION_REQUESTED'`)?.c || 0,
        approved: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM student_registration_requests WHERE application_status = 'APPROVED'`)?.c || 0,
        rejected: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM student_registration_requests WHERE application_status = 'REJECTED'`)?.c || 0,
        total: queryOne<{ c: number }>(`SELECT COUNT(*) AS c FROM student_registration_requests`)?.c || 0,
      };

      res.json({
        counts,
        total,
        page,
        limit,
        requests: rows.map((r) => ({ ...r, has_document: Boolean((r as { has_document: number }).has_document), requested_bed_available: Boolean((r as { requested_bed_available: number }).requested_bed_available) })),
      });
    } catch (err) {
      console.error('[admin:regRequests]', err);
      res.status(500).json({ error: 'Failed to load student registration queue.' });
    }
  });

  app.get('/api/admin/registration-requests/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const detail = enrichApplicationDetail(id);
    if (!detail) {
      res.status(404).json({ error: 'Student registration application not found.' });
      return;
    }
    res.json({ application: detail });
  });

  app.get('/api/admin/registration-requests/:id/document', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const doc = queryOne<{ storage_file_name: string; mime_type: string; original_file_name: string }>(
      `SELECT storage_file_name, mime_type, original_file_name
       FROM student_registration_documents
       WHERE application_id = ?
       ORDER BY document_id DESC LIMIT 1`,
      [id]
    );
    if (!doc) {
      res.status(404).json({ error: 'No ID document uploaded for this application.' });
      return;
    }
    sendSecureDocument(res, doc);
  });

  // Admin requests correction / sends feedback without rejecting permanently
  app.post('/api/admin/registration-requests/:id/request-correction', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 500) : '';
    if (message.length < 3) {
      res.status(400).json({ error: 'Please enter a clear correction message (at least 3 characters).' });
      return;
    }
    const appRow = queryOne<{ application_id: number; application_ref: string; user_id: number; student_code: string; application_status: string }>(
      `SELECT application_id, application_ref, user_id, student_code, application_status FROM student_registration_requests WHERE application_id = ?`,
      [id]
    );
    if (!appRow) {
      res.status(404).json({ error: 'Application not found.' });
      return;
    }
    if (appRow.application_status !== 'PENDING_APPROVAL') {
      res.status(409).json({ error: 'Corrections can only be requested for pending applications.' });
      return;
    }
    const now = new Date().toISOString();
    withTransaction(() => {
      execute(
        `UPDATE student_registration_requests
         SET application_status = 'CORRECTION_REQUESTED', admin_notes = ?, reviewed_by_admin_id = ?, reviewed_at = ?, updated_at = ?
         WHERE application_id = ?`,
        [message, req.user!.id, now, now, id]
      );
      execute(
        `INSERT INTO registration_review_history
           (application_id, action, previous_status, new_status, acted_by_user_id, acted_role, reason, acted_at)
         VALUES (?, 'CORRECTION_REQUESTED', ?, 'CORRECTION_REQUESTED', ?, 'admin', ?, ?)`,
        [id, appRow.application_status, req.user!.id, message, now]
      );
      createNotification({
        userId: appRow.user_id,
        roleTarget: 'user',
        type: 'CORRECTION_REQUESTED',
        title: 'Correction Requested',
        message: `Admin requested corrections for ${appRow.application_ref}: ${message}`,
        applicationId: id,
      });
      logAudit({
        userId: req.user!.id,
        loginId: req.user!.login_id,
        action: 'STUDENT_REGISTRATION_CORRECTION_REQUESTED',
        entityType: 'student_registration_request',
        entityId: appRow.application_ref,
        ipAddress: getClientIp(req),
        description: `Requested correction for ${appRow.student_code} (${appRow.application_ref}): ${message}`,
      });
    });
    res.json({ ok: true, application_status: 'CORRECTION_REQUESTED' });
  });

  // =========================================================
  // ADMIN: ATOMIC APPROVAL + BED ALLOCATION + 5-SERVICE ACTIVATION
  // =========================================================
  app.post('/api/admin/registration-requests/:id/approve', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const adminNotes = typeof req.body?.adminNotes === 'string' ? req.body.adminNotes.trim().slice(0, 400) : '';
      const now = new Date().toISOString();

      const result = withTransaction(() => {
        const appRow = queryOne<{
          application_id: number;
          application_ref: string;
          user_id: number;
          student_id: number | null;
          student_code: string;
          display_student_id: string;
          entry_year_ec: number;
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
          requested_block_id: number | null;
          requested_room_id: number | null;
          requested_bed_id: number | null;
          requested_bed_number: number | null;
          registration_method: string;
          application_status: string;
          mismatch_detected: number;
          mismatched_fields: string;
          submitted_snapshot_json: string;
          official_snapshot_json: string;
        }>(`SELECT * FROM student_registration_requests WHERE application_id = ?`, [id]);

        if (!appRow) {
          throw Object.assign(new Error('Student registration application not found.'), { statusCode: 404 });
        }
        if (appRow.application_status !== 'PENDING_APPROVAL') {
          throw Object.assign(
            new Error(`This application cannot be approved because its status is ${appRow.application_status}.`),
            { statusCode: 409 }
          );
        }

        // Re-validate active batch (2014–2019 E.C.)
        const idCheck = validateActiveBatchStudentId(appRow.student_code);
        if (!idCheck.ok) {
          throw Object.assign(new Error(idCheck.message), { statusCode: 400 });
        }
        const normId = idCheck.data.normalizedId;

        // Apply optional Admin edits before finalizing
        const finalFullName =
          typeof req.body?.full_name === 'string' && req.body.full_name.trim().length >= 3
            ? req.body.full_name.trim().slice(0, 120)
            : appRow.full_name;
        const finalGender: 'Female' | 'Male' =
          req.body?.gender === 'Female' || req.body?.gender === 'Male'
            ? req.body.gender
            : appRow.gender === 'Female'
              ? 'Female'
              : 'Male';

        const catalogRes = resolveAcademicCatalog({
          college: req.body?.college ?? appRow.college,
          college_id: req.body?.college_id ?? appRow.college_id,
          department: req.body?.department ?? appRow.department,
          department_id: req.body?.department_id ?? appRow.department_id,
          program: req.body?.program ?? appRow.program,
          program_id: req.body?.program_id ?? appRow.program_id,
          admission_status: req.body?.admission_status ?? appRow.admission_status,
          ad_status_id: req.body?.ad_status_id ?? appRow.ad_status_id,
        });
        if (!catalogRes.ok) {
          throw Object.assign(new Error(catalogRes.error), { statusCode: 400 });
        }

        // Determine final accommodation (Admin override or original request)
        const targetBlockId = req.body?.block_id ?? appRow.requested_block_id;
        const targetRoomId = req.body?.room_id ?? appRow.requested_room_id;
        const targetBedId = req.body?.bed_id ?? appRow.requested_bed_id;
        const targetBedNumber = req.body?.bed_number ?? appRow.requested_bed_number;

        const accomRes = validateRequestedAccommodation({
          gender: finalGender,
          block_id: targetBlockId,
          room_id: targetRoomId,
          bed_id: targetBedId,
          bed_number: targetBedNumber,
        });
        if (!accomRes.ok) {
          throw Object.assign(new Error(accomRes.error), { statusCode: 400 });
        }

        // LIVE atomic bed availability check inside transaction (prevents double-booking!)
        if (isBedCurrentlyOccupied(accomRes.bed_id)) {
          const altBeds = queryAll(
            `SELECT b.id AS bed_id, b.bed_number
             FROM beds b
             WHERE b.room_id = ? AND b.status = 'available'
               AND NOT EXISTS (SELECT 1 FROM bed_assignments ba WHERE ba.bed_id = b.id AND ba.assignment_status = 'ACTIVE')
               AND NOT EXISTS (SELECT 1 FROM students s WHERE s.bed_id = b.id)
             ORDER BY b.bed_number ASC`,
            [accomRes.room_id]
          );
          const conflictErr = new Error(
            `${accomRes.block_code} · ${accomRes.room_number} · Bed ${accomRes.bed_number} is already occupied. Please select another available bed.`
          );
          Object.assign(conflictErr, { statusCode: 409, code: 'BED_OCCUPIED', availableBeds: altBeds });
          throw conflictErr;
        }

        // Ensure student doesn't already have an active student row on another bed
        let studentRow = queryOne<{ id: number; bed_id: number | null; status: string }>(
          `SELECT id, bed_id, status FROM students WHERE normalized_student_id = ?`,
          [normId]
        );
        if (studentRow && studentRow.bed_id && studentRow.bed_id !== accomRes.bed_id) {
          throw Object.assign(new Error('This student already has an active bed assignment.'), { statusCode: 409 });
        }

        // Check existing active assignment uniqueness
        const existingAssign = studentRow
          ? queryOne<{ assignment_id: number }>(
              `SELECT assignment_id FROM bed_assignments WHERE student_id = ? AND assignment_status = 'ACTIVE'`,
              [studentRow.id]
            )
          : null;
        if (existingAssign) {
          throw Object.assign(new Error('This student already has an active accommodation assignment.'), { statusCode: 409 });
        }

        // 1. Upsert canonical official student_registry record
        upsertStudentRegistry({
          student_id: appRow.display_student_id,
          normalized_student_id: normId,
          entry_year: idCheck.data.entryYear,
          full_name: finalFullName,
          gender: finalGender,
          college: catalogRes.college,
          department: catalogRes.department,
          program: catalogRes.program,
          admission_status: catalogRes.admission_status,
          source: appRow.mismatch_detected ? 'ADMIN_OVERRIDE' : 'ADMIN_REGISTRATION',
          adminUserId: req.user!.id,
        });

        // 2. Create or activate official students row (ACTIVE immediately — visible in nightly attendance!)
        let studentDbId: number;
        if (studentRow) {
          studentDbId = studentRow.id;
          execute(
            `UPDATE students
             SET user_id = ?, student_id = ?, full_name = ?, gender = ?,
                 college = ?, college_id = ?, department = ?, department_id = ?,
                 program = ?, program_id = ?, admission_status = ?, ad_status_id = ?,
                 block_id = ?, floor_id = ?, room_id = ?, bed_id = ?,
                 status = 'Active',
                 reviewed_by_admin_id = ?, reviewed_at = ?, approved_at = ?,
                 registration_source = 'SELF_REG', updated_at = ?
             WHERE id = ?`,
            [
              appRow.user_id,
              appRow.display_student_id,
              finalFullName,
              finalGender,
              catalogRes.college,
              catalogRes.college_id,
              catalogRes.department,
              catalogRes.department_id,
              catalogRes.program,
              catalogRes.program_id,
              catalogRes.admission_status,
              catalogRes.ad_status_id,
              accomRes.block_id,
              accomRes.floor_id,
              accomRes.room_id,
              accomRes.bed_id,
              req.user!.id,
              now,
              now,
              now,
              studentDbId,
            ]
          );
        } else {
          const sRes = execute(
            `INSERT INTO students
               (user_id, student_id, normalized_student_id, entry_year, full_name, gender,
                college, college_id, department, department_id, program, program_id,
                admission_status, ad_status_id, block_id, floor_id, room_id, bed_id,
                status, activation_method, registered_by_admin_id,
                reviewed_by_admin_id, reviewed_at, approved_at, registration_source,
                registered_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?, ?, ?, 'SELF_REG', ?, ?, ?)`,
            [
              appRow.user_id,
              appRow.display_student_id,
              normId,
              idCheck.data.entryYear,
              finalFullName,
              finalGender,
              catalogRes.college,
              catalogRes.college_id,
              catalogRes.department,
              catalogRes.department_id,
              catalogRes.program,
              catalogRes.program_id,
              catalogRes.admission_status,
              catalogRes.ad_status_id,
              accomRes.block_id,
              accomRes.floor_id,
              accomRes.room_id,
              accomRes.bed_id,
              appRow.registration_method === 'ID_SCAN' ? 'ID_SCAN' : 'MANUAL_FORM',
              req.user!.id,
              req.user!.id,
              now,
              now,
              getTodayDate(),
              now,
              now,
            ]
          );
          studentDbId = sRes.lastInsertRowid;
        }

        // 3. Occupy bed + create confirmed bed_assignments row (enforced by active_bed_key unique constraint!)
        execute(`UPDATE beds SET status = 'occupied' WHERE id = ? AND status = 'available'`, [accomRes.bed_id]);
        execute(
          `INSERT INTO bed_assignments
             (student_id, block_id, floor_id, room_id, dorm_number, bed_id, bed_number,
              assigned_by_admin_id, assigned_at, assignment_status, active_bed_key, active_student_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
          [
            studentDbId,
            accomRes.block_id,
            accomRes.floor_id,
            accomRes.room_id,
            accomRes.room_number,
            accomRes.bed_id,
            accomRes.bed_number,
            req.user!.id,
            now,
            String(accomRes.bed_id),
            String(studentDbId),
          ]
        );
        execute(
          `INSERT INTO transfer_logs
             (student_id, new_block_id, new_floor_id, new_room_id, new_dorm_number, new_bed_id, new_bed_number,
              transfer_type, reason, transferred_by_admin_id, transferred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'INITIAL', ?, ?, ?)`,
          [
            studentDbId,
            accomRes.block_id,
            accomRes.floor_id,
            accomRes.room_id,
            accomRes.room_number,
            accomRes.bed_id,
            accomRes.bed_number,
            `Initial allocation via Admin approval (${appRow.application_ref})`,
            req.user!.id,
            now,
          ]
        );

        // 4. Activate user account
        execute(
          `UPDATE users
           SET full_name = ?, status = 'Active', is_registered = 1, is_active = 1, is_activated = 1,
               approval_status = 'APPROVED', approved_by = ?, approved_at = ?, activated_at = ?,
               must_change_password = 0, updated_at = ?
           WHERE id = ?`,
          [finalFullName, req.user!.id, now, now, now, appRow.user_id]
        );

        // 5. Provision & activate all 5 default Student Portal services
        const services = ensureDefaultStudentServices(studentDbId, req.user!.id, {
          status: 'ACTIVE',
          reason: `Activated upon Admin approval of ${appRow.application_ref}.`,
          logAction: 'SERVICE_ACTIVATED_SELF_REG_APPROVED',
        });

        // 6. Update application row to APPROVED
        const approvedSnapshot = {
          student_id: normId,
          entry_year_ec: idCheck.data.entryYear,
          full_name: finalFullName,
          gender: finalGender,
          college: catalogRes.college,
          department: catalogRes.department,
          program: catalogRes.program,
          admission_status: catalogRes.admission_status,
          block_code: accomRes.block_code,
          floor_number: accomRes.floor_number,
          room_number: accomRes.room_number,
          bed_number: accomRes.bed_number,
          approved_at: now,
          reviewed_by: req.user!.login_id,
        };
        execute(
          `UPDATE student_registration_requests
           SET student_id = ?, full_name = ?, gender = ?, college = ?, college_id = ?,
               department = ?, department_id = ?, program = ?, program_id = ?,
               admission_status = ?, ad_status_id = ?,
               application_status = 'APPROVED', approved_snapshot_json = ?, admin_notes = ?,
               reviewed_by_admin_id = ?, reviewed_at = ?, approved_at = ?, updated_at = ?
           WHERE application_id = ?`,
          [
            studentDbId,
            finalFullName,
            finalGender,
            catalogRes.college,
            catalogRes.college_id,
            catalogRes.department,
            catalogRes.department_id,
            catalogRes.program,
            catalogRes.program_id,
            catalogRes.admission_status,
            catalogRes.ad_status_id,
            JSON.stringify(approvedSnapshot),
            adminNotes,
            req.user!.id,
            now,
            now,
            now,
            id,
          ]
        );

        // 7. History, notification & audit log
        execute(
          `INSERT INTO registration_review_history
             (application_id, action, previous_status, new_status, acted_by_user_id, acted_role, reason, previous_values_json, new_values_json, acted_at)
           VALUES (?, 'APPROVED', 'PENDING_APPROVAL', 'APPROVED', ?, 'admin', ?, ?, ?, ?)`,
          [
            id,
            req.user!.id,
            adminNotes || `Approved and allocated ${accomRes.block_code} · Floor ${accomRes.floor_number} · ${accomRes.room_number} · Bed ${accomRes.bed_number}.`,
            appRow.submitted_snapshot_json,
            JSON.stringify(approvedSnapshot),
            now,
          ]
        );

        createNotification({
          userId: appRow.user_id,
          roleTarget: 'user',
          type: 'REGISTRATION_APPROVED',
          title: 'Registration Approved!',
          message: `Your registration (${appRow.application_ref}) is approved! Assigned accommodation: ${accomRes.block_code} · Floor ${accomRes.floor_number} · ${accomRes.room_number} · Bed ${accomRes.bed_number}. All 5 default services are now active.`,
          applicationId: id,
        });

        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: appRow.mismatch_detected ? 'STUDENT_SELF_REG_APPROVED_WITH_DIFF' : 'STUDENT_SELF_REG_APPROVED',
          entityType: 'student_registration_request',
          entityId: appRow.application_ref,
          ipAddress: getClientIp(req),
          description: `Approved ${normId} (${appRow.application_ref}). Allocated ${accomRes.block_code} Floor ${accomRes.floor_number} ${accomRes.room_number} Bed ${accomRes.bed_number}. Activated ${services.length} default services.`,
        });

        return {
          ok: true,
          message: 'Student Registration Approved Successfully',
          summary: {
            application_ref: appRow.application_ref,
            student_db_id: studentDbId,
            full_name: finalFullName,
            student_id: normId,
            batch: idCheck.data.batchLabel,
            block_code: accomRes.block_code,
            floor_number: accomRes.floor_number,
            room_number: accomRes.room_number,
            bed_number: accomRes.bed_number,
            approved_at: now,
            reviewed_by: req.user!.full_name || req.user!.login_id,
          },
          services,
          serviceSummary: getStudentServiceSummary(studentDbId),
        };
      });

      res.json(result);
    } catch (err) {
      const e = err as { statusCode?: number; code?: string; availableBeds?: unknown[]; message?: string };
      if (e?.statusCode) {
        res.status(e.statusCode).json({
          error: e.message || 'Approval conflict.',
          code: e.code,
          availableBeds: e.availableBeds,
        });
        return;
      }
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        res.status(409).json({
          error: 'The selected bed or Student ID was just allocated by another administrator. Please refresh and choose another available bed.',
          code: 'CONCURRENT_ALLOCATION_CONFLICT',
        });
        return;
      }
      console.error('[admin:approveReg]', err);
      res.status(500).json({ error: 'Failed to approve student registration application.' });
    }
  });

  // =========================================================
  // ADMIN: REJECT APPLICATION (MANDATORY REASON, NO BED RESERVED)
  // =========================================================
  app.post('/api/admin/registration-requests/:id/reject', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
      if (reason.length < 3) {
        res.status(400).json({ error: 'Rejection reason is required (at least 3 characters).' });
        return;
      }
      const appRow = queryOne<{
        application_id: number;
        application_ref: string;
        user_id: number;
        student_code: string;
        full_name: string;
        application_status: string;
      }>(
        `SELECT application_id, application_ref, user_id, student_code, full_name, application_status
         FROM student_registration_requests WHERE application_id = ?`,
        [id]
      );
      if (!appRow) {
        res.status(404).json({ error: 'Student registration application not found.' });
        return;
      }
      if (appRow.application_status !== 'PENDING_APPROVAL') {
        res.status(409).json({ error: `This application has already been ${appRow.application_status.toLowerCase()}.` });
        return;
      }
      const now = new Date().toISOString();
      withTransaction(() => {
        execute(
          `UPDATE student_registration_requests
           SET application_status = 'REJECTED', rejection_reason = ?, reviewed_by_admin_id = ?, reviewed_at = ?, updated_at = ?
           WHERE application_id = ?`,
          [reason, req.user!.id, now, now, id]
        );
        execute(
          `UPDATE users SET approval_status = 'REJECTED', is_registered = 0, is_activated = 0, updated_at = ? WHERE id = ?`,
          [now, appRow.user_id]
        );
        execute(
          `INSERT INTO registration_review_history
             (application_id, action, previous_status, new_status, acted_by_user_id, acted_role, reason, acted_at)
           VALUES (?, 'REJECTED', 'PENDING_APPROVAL', 'REJECTED', ?, 'admin', ?, ?)`,
          [id, req.user!.id, reason, now]
        );
        createNotification({
          userId: appRow.user_id,
          roleTarget: 'user',
          type: 'REGISTRATION_REJECTED',
          title: 'Registration Not Approved',
          message: `Your registration (${appRow.application_ref}) was not approved. Reason: ${reason}. You can edit your information and resubmit.`,
          applicationId: id,
        });
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_SELF_REG_REJECTED',
          entityType: 'student_registration_request',
          entityId: appRow.application_ref,
          ipAddress: getClientIp(req),
          description: `Rejected ${appRow.student_code} (${appRow.application_ref}). Reason: ${reason}. Bed remains unoccupied and services remain restricted.`,
        });
      });

      res.json({
        ok: true,
        application_ref: appRow.application_ref,
        application_status: 'REJECTED',
        rejection_reason: reason,
        reviewed_at: now,
      });
    } catch (err) {
      console.error('[admin:rejectReg]', err);
      res.status(500).json({ error: 'Failed to reject student registration application.' });
    }
  });
}
