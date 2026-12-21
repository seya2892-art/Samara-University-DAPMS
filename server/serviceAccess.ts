import type { Express, NextFunction, Response } from 'express';
import { queryAll, queryOne, execute, withTransaction, getTodayDate } from './db.ts';
import {
  getClientIp,
  logAudit,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from './auth.ts';
import { ACTIVE_BATCH_MIN_EC, ACTIVE_BATCH_MAX_EC } from './studentId.ts';
import { computeAbsenceMetrics, getWarningSettings } from './warningEngine.ts';

export const SERVICE_RESTRICTED_MESSAGE =
  'Access to this service is currently restricted. Please contact the University Administration.';

export const VALID_SERVICE_STATUSES = new Set(['ACTIVE', 'RESTRICTED', 'PENDING', 'REVOKED']);

export const STUDENT_FACILITY_CATEGORIES = new Set([
  'Bed',
  'Locker',
  'Electrical switch',
  'Table',
  'Toilet',
  'Shower',
  'Fridge',
  'Other',
]);

export type ServiceCode =
  | 'DORM_BED_ACCESS'
  | 'NIGHTLY_ATTENDANCE'
  | 'PERMISSION_SICK_REQUEST'
  | 'FACILITY_DAMAGE_REPORT'
  | 'CAMPUS_MAP_GPS';

export interface StudentServiceAccessItem {
  id: number;
  service_id: number;
  service_code: string;
  service_name: string;
  description: string;
  is_default: number;
  is_optional: number;
  service_status: 'ACTIVE' | 'RESTRICTED' | 'PENDING' | 'REVOKED';
  restriction_reason: string;
  manually_revoked: number;
  granted_at: string;
  updated_at: string;
  granted_by_login_id: string | null;
  updated_by_login_id: string | null;
}

export interface StudentServiceSummary {
  active: number;
  restricted: number;
  pending: number;
  revoked: number;
  total: number;
}

export function isEligibleBatchYear(entryYear: number | null | undefined): boolean {
  const y = Number(entryYear);
  return Number.isInteger(y) && y >= ACTIVE_BATCH_MIN_EC && y <= ACTIVE_BATCH_MAX_EC;
}

export function upsertStudentRegistry(input: {
  student_id: string;
  normalized_student_id: string;
  entry_year: number;
  full_name: string;
  gender: 'Female' | 'Male';
  college: string;
  department: string;
  program: string;
  admission_status: string;
  source: 'ADMIN_REGISTRATION' | 'BULK_IMPORT' | 'ROSTER_IMPORT' | 'LEGACY_SYNC' | 'ADMIN_OVERRIDE';
  adminUserId?: number | null;
}): void {
  const now = new Date().toISOString();
  const existing = queryOne<{ id: number }>(
    `SELECT id FROM student_registry WHERE normalized_student_id = ?`,
    [input.normalized_student_id]
  );
  if (existing) {
    execute(
      `UPDATE student_registry
       SET student_id = ?, entry_year = ?, full_name = ?, gender = ?, college = ?, department = ?,
           program = ?, admission_status = ?, source = ?, updated_at = ?
       WHERE id = ?`,
      [
        input.student_id,
        input.entry_year,
        input.full_name,
        input.gender,
        input.college,
        input.department,
        input.program || 'BSc/BA Degree',
        input.admission_status || 'Regular / Degree',
        input.source,
        now,
        existing.id,
      ]
    );
  } else {
    execute(
      `INSERT INTO student_registry
         (student_id, normalized_student_id, entry_year, full_name, gender, college, department, program, admission_status, source, created_by_admin_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.student_id,
        input.normalized_student_id,
        input.entry_year,
        input.full_name,
        input.gender,
        input.college,
        input.department,
        input.program || 'BSc/BA Degree',
        input.admission_status || 'Regular / Degree',
        input.source,
        input.adminUserId ?? null,
        now,
        now,
      ]
    );
  }
}

export function getStudentServices(studentDbId: number): StudentServiceAccessItem[] {
  return queryAll<StudentServiceAccessItem>(
    `SELECT
       ssa.id,
       ssa.service_id,
       sd.service_code,
       sd.service_name,
       sd.description,
       sd.is_default,
       sd.is_optional,
       ssa.service_status,
       COALESCE(ssa.restriction_reason, '') AS restriction_reason,
       ssa.manually_revoked,
       ssa.granted_at,
       ssa.updated_at,
       gu.login_id AS granted_by_login_id,
       uu.login_id AS updated_by_login_id
     FROM student_service_access ssa
     JOIN service_definitions sd ON sd.id = ssa.service_id
     LEFT JOIN users gu ON gu.id = ssa.granted_by_admin_id
     LEFT JOIN users uu ON uu.id = ssa.updated_by_admin_id
     WHERE ssa.student_id = ?
     ORDER BY sd.sort_order ASC, sd.id ASC`,
    [studentDbId]
  );
}

export function getStudentServiceSummary(studentDbId: number): StudentServiceSummary {
  const rows = getStudentServices(studentDbId);
  const summary: StudentServiceSummary = { active: 0, restricted: 0, pending: 0, revoked: 0, total: rows.length };
  for (const r of rows) {
    if (r.service_status === 'ACTIVE') summary.active++;
    else if (r.service_status === 'RESTRICTED') summary.restricted++;
    else if (r.service_status === 'PENDING') summary.pending++;
    else if (r.service_status === 'REVOKED') summary.revoked++;
  }
  return summary;
}

/**
 * Idempotently provisions all 5 default Samara University student services
 * in student_service_access. Never creates duplicate rows thanks to UNIQUE (student_id, service_id).
 */
export function ensureDefaultStudentServices(
  studentDbId: number,
  adminUserId: number | null,
  options?: { status?: 'ACTIVE' | 'RESTRICTED' | 'PENDING'; reason?: string; logAction?: string }
): StudentServiceAccessItem[] {
  const stu = queryOne<{ id: number; status: string; entry_year: number }>(
    `SELECT id, status, entry_year FROM students WHERE id = ?`,
    [studentDbId]
  );
  if (!stu) return [];

  const now = new Date().toISOString();
  const eligible = stu.status === 'Active' && isEligibleBatchYear(stu.entry_year);
  let targetStatus: 'ACTIVE' | 'RESTRICTED' | 'PENDING' = options?.status ?? (eligible ? 'ACTIVE' : 'RESTRICTED');
  let targetReason = options?.reason ?? '';
  if (targetStatus === 'ACTIVE' && !eligible) {
    targetStatus = 'RESTRICTED';
    targetReason =
      stu.status !== 'Active'
        ? 'Student account is inactive.'
        : 'Student batch is outside active range (2014–2019 E.C.).';
  }

  const defaults = queryAll<{ id: number; service_code: string }>(
    `SELECT id, service_code FROM service_definitions WHERE is_default = 1 AND is_active = 1 ORDER BY sort_order ASC`
  );

  for (const svc of defaults) {
    const existing = queryOne<{ id: number; service_status: string; manually_revoked: number }>(
      `SELECT id, service_status, manually_revoked FROM student_service_access WHERE student_id = ? AND service_id = ?`,
      [studentDbId, svc.id]
    );
    if (!existing) {
      execute(
        `INSERT INTO student_service_access
           (student_id, service_id, service_status, restriction_reason, manually_revoked, granted_by_admin_id, updated_by_admin_id, granted_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
        [studentDbId, svc.id, targetStatus, targetReason, adminUserId, adminUserId, now, now]
      );
      execute(
        `INSERT INTO service_access_audit_logs
           (student_id, service_code, action, previous_status, new_status, reason, acted_by_admin_id, acted_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
        [
          studentDbId,
          svc.service_code,
          options?.logAction || 'SERVICE_PROVISIONED',
          targetStatus,
          targetReason || 'Default service entitlement assigned on activation.',
          adminUserId,
          now,
        ]
      );
    } else if (options?.status === 'ACTIVE' && existing.service_status === 'PENDING' && existing.manually_revoked === 0 && eligible) {
      execute(
        `UPDATE student_service_access
         SET service_status = 'ACTIVE', restriction_reason = '', updated_by_admin_id = ?, updated_at = ?
         WHERE id = ?`,
        [adminUserId, now, existing.id]
      );
      execute(
        `INSERT INTO service_access_audit_logs
           (student_id, service_code, action, previous_status, new_status, reason, acted_by_admin_id, acted_at)
         VALUES (?, ?, 'SERVICE_ACTIVATED', ?, 'ACTIVE', ?, ?, ?)`,
        [
          studentDbId,
          svc.service_code,
          existing.service_status,
          options?.reason || 'Activated upon Admin approval.',
          adminUserId,
          now,
        ]
      );
    }
  }

  return getStudentServices(studentDbId);
}

/**
 * Restricts all ACTIVE/PENDING service entitlements when a student is deactivated.
 * Preserves manually_revoked flag so optional services stay revoked if reactivated later.
 */
export function restrictAllServicesForStudent(
  studentDbId: number,
  adminUserId: number | null,
  reason: string
): void {
  const now = new Date().toISOString();
  const safeReason = reason.trim().slice(0, 300) || 'Student account deactivated by Administration.';
  const current = queryAll<{ id: number; service_code: string; service_status: string }>(
    `SELECT ssa.id, sd.service_code, ssa.service_status
     FROM student_service_access ssa
     JOIN service_definitions sd ON sd.id = ssa.service_id
     WHERE ssa.student_id = ? AND ssa.service_status IN ('ACTIVE', 'PENDING')`,
    [studentDbId]
  );
  for (const row of current) {
    execute(
      `UPDATE student_service_access
       SET service_status = 'RESTRICTED', restriction_reason = ?, updated_by_admin_id = ?, updated_at = ?
       WHERE id = ?`,
      [safeReason, adminUserId, now, row.id]
    );
    execute(
      `INSERT INTO service_access_audit_logs
         (student_id, service_code, action, previous_status, new_status, reason, acted_by_admin_id, acted_at)
       VALUES (?, ?, 'SERVICE_RESTRICTED_DEACTIVATION', ?, 'RESTRICTED', ?, ?, ?)`,
      [studentDbId, row.service_code, row.service_status, safeReason, adminUserId, now]
    );
  }
}

/**
 * Recalculates eligible services on explicit Admin reactivation.
 * Restores core/default services that were restricted due to deactivation,
 * while NEVER silently restoring optional services that were manually revoked.
 */
export function recalculateServicesOnReactivation(
  studentDbId: number,
  adminUserId: number,
  reason: string
): StudentServiceAccessItem[] {
  const stu = queryOne<{ id: number; entry_year: number }>(
    `SELECT id, entry_year FROM students WHERE id = ?`,
    [studentDbId]
  );
  if (!stu) return [];
  const now = new Date().toISOString();
  const eligibleBatch = isEligibleBatchYear(stu.entry_year);

  ensureDefaultStudentServices(studentDbId, adminUserId, {
    status: eligibleBatch ? 'ACTIVE' : 'RESTRICTED',
    reason: eligibleBatch ? reason : 'Student batch is outside active range (2014–2019 E.C.).',
    logAction: 'SERVICE_REACTIVATION_SYNC',
  });

  if (eligibleBatch) {
    const rows = queryAll<{
      id: number;
      service_code: string;
      service_status: string;
      is_optional: number;
      manually_revoked: number;
    }>(
      `SELECT ssa.id, sd.service_code, ssa.service_status, sd.is_optional, ssa.manually_revoked
       FROM student_service_access ssa
       JOIN service_definitions sd ON sd.id = ssa.service_id
       WHERE ssa.student_id = ?`,
      [studentDbId]
    );
    for (const r of rows) {
      // Do NOT silently restore manually revoked optional services
      if (r.is_optional === 1 && r.manually_revoked === 1) continue;
      if (r.service_status !== 'ACTIVE' && r.manually_revoked === 0) {
        execute(
          `UPDATE student_service_access
           SET service_status = 'ACTIVE', restriction_reason = '', updated_by_admin_id = ?, updated_at = ?
           WHERE id = ?`,
          [adminUserId, now, r.id]
        );
        execute(
          `INSERT INTO service_access_audit_logs
             (student_id, service_code, action, previous_status, new_status, reason, acted_by_admin_id, acted_at)
           VALUES (?, ?, 'SERVICE_RESTORED_REACTIVATION', ?, 'ACTIVE', ?, ?, ?)`,
          [studentDbId, r.service_code, r.service_status, reason, adminUserId, now]
        );
      }
    }
  }

  return getStudentServices(studentDbId);
}

/**
 * Check if a student currently has ACTIVE access to a specific service code.
 */
export function checkStudentServiceAccess(
  studentDbId: number | null | undefined,
  serviceCode: ServiceCode
): { allowed: boolean; status: string; reason: string } {
  if (!studentDbId) {
    return { allowed: false, status: 'RESTRICTED', reason: SERVICE_RESTRICTED_MESSAGE };
  }
  const stu = queryOne<{ id: number; status: string; entry_year: number }>(
    `SELECT id, status, entry_year FROM students WHERE id = ?`,
    [studentDbId]
  );
  if (!stu || stu.status !== 'Active' || !isEligibleBatchYear(stu.entry_year)) {
    return {
      allowed: false,
      status: 'RESTRICTED',
      reason: SERVICE_RESTRICTED_MESSAGE,
    };
  }
  const row = queryOne<{ service_status: string; restriction_reason: string }>(
    `SELECT ssa.service_status, COALESCE(ssa.restriction_reason, '') AS restriction_reason
     FROM student_service_access ssa
     JOIN service_definitions sd ON sd.id = ssa.service_id
     WHERE ssa.student_id = ? AND sd.service_code = ?`,
    [studentDbId, serviceCode]
  );
  if (!row || row.service_status !== 'ACTIVE') {
    return {
      allowed: false,
      status: row?.service_status || 'RESTRICTED',
      reason: SERVICE_RESTRICTED_MESSAGE,
    };
  }
  return { allowed: true, status: 'ACTIVE', reason: '' };
}

/**
 * Express middleware enforcing real server-side student service-level authorization.
 */
export function requireStudentService(serviceCode: ServiceCode) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.user.role !== 'student') {
      next();
      return;
    }
    const check = checkStudentServiceAccess(req.user.student_db_id, serviceCode);
    if (!check.allowed) {
      res.status(403).json({
        error: SERVICE_RESTRICTED_MESSAGE,
        service_code: serviceCode,
        service_status: check.status,
      });
      return;
    }
    next();
  };
}

export function registerServiceAccessRoutes(app: Express): void {
  // =========================================================
  // ADMIN: SERVICE DEFINITIONS & STUDENT SERVICE MANAGEMENT
  // =========================================================
  app.get('/api/admin/services/definitions', requireAuth, requireRole('admin'), (_req: AuthedRequest, res: Response) => {
    const services = queryAll(`SELECT * FROM service_definitions ORDER BY sort_order ASC, id ASC`);
    res.json({ services });
  });

  app.get('/api/admin/students/:id/services', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const id = Number(req.params.id);
      const stu = queryOne<{ id: number; normalized_student_id: string; full_name: string; status: string; entry_year: number }>(
        `SELECT id, normalized_student_id, full_name, status, entry_year FROM students WHERE id = ?`,
        [id]
      );
      if (!stu) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }
      const services = getStudentServices(id);
      const summary = getStudentServiceSummary(id);
      const auditLogs = queryAll(
        `SELECT l.id, l.service_code, l.action, l.previous_status, l.new_status, l.reason, l.acted_at,
                u.login_id AS acted_by_login_id
         FROM service_access_audit_logs l
         LEFT JOIN users u ON u.id = l.acted_by_admin_id
         WHERE l.student_id = ?
         ORDER BY l.acted_at DESC, l.id DESC
         LIMIT 50`,
        [id]
      );
      res.json({ student: stu, services, summary, auditLogs });
    } catch (err) {
      console.error('[serviceAccess]', err);
      res.status(500).json({ error: 'Failed to load student service access records.' });
    }
  });

  app.put('/api/admin/students/:id/services/:serviceCode', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const studentDbId = Number(req.params.id);
      const serviceCode = String(req.params.serviceCode || '').trim().toUpperCase();
      const newStatus = String(req.body?.service_status || '').trim().toUpperCase();
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 350) : '';

      if (!VALID_SERVICE_STATUSES.has(newStatus)) {
        res.status(400).json({ error: 'Invalid service status. Must be ACTIVE, RESTRICTED, PENDING, or REVOKED.' });
        return;
      }

      const stu = queryOne<{ id: number; normalized_student_id: string; status: string; entry_year: number }>(
        `SELECT id, normalized_student_id, status, entry_year FROM students WHERE id = ?`,
        [studentDbId]
      );
      if (!stu) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }

      const svc = queryOne<{ id: number; service_code: string; service_name: string; is_optional: number; is_default: number }>(
        `SELECT id, service_code, service_name, is_optional, is_default FROM service_definitions WHERE UPPER(service_code) = ?`,
        [serviceCode]
      );
      if (!svc) {
        res.status(404).json({ error: 'Service definition not found.' });
        return;
      }

      // Restricting or revoking core services requires a mandatory reason
      if ((newStatus === 'RESTRICTED' || newStatus === 'REVOKED') && reason.length < 3) {
        res.status(400).json({ error: 'A clear reason (at least 3 characters) is required when restricting or revoking a service.' });
        return;
      }

      // Prevent activating services for inactive or out-of-batch students
      if (newStatus === 'ACTIVE' && (stu.status !== 'Active' || !isEligibleBatchYear(stu.entry_year))) {
        res.status(400).json({
          error: stu.status !== 'Active'
            ? 'Cannot activate services for an inactive student. Reactivate the student first.'
            : 'Cannot activate services for a student outside the active batch range (2014–2019 E.C.).',
        });
        return;
      }

      const now = new Date().toISOString();
      const updated = withTransaction(() => {
        const existing = queryOne<{ id: number; service_status: string }>(
          `SELECT id, service_status FROM student_service_access WHERE student_id = ? AND service_id = ?`,
          [studentDbId, svc.id]
        );
        const prevStatus = existing?.service_status || null;
        const manuallyRevoked = newStatus === 'REVOKED' || (newStatus === 'RESTRICTED' && prevStatus === 'ACTIVE') ? 1 : 0;

        if (!existing) {
          execute(
            `INSERT INTO student_service_access
               (student_id, service_id, service_status, restriction_reason, manually_revoked, granted_by_admin_id, updated_by_admin_id, granted_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [studentDbId, svc.id, newStatus, newStatus === 'ACTIVE' ? '' : reason, manuallyRevoked, req.user!.id, req.user!.id, now, now]
          );
        } else {
          execute(
            `UPDATE student_service_access
             SET service_status = ?, restriction_reason = ?, manually_revoked = ?, updated_by_admin_id = ?, updated_at = ?
             WHERE id = ?`,
            [newStatus, newStatus === 'ACTIVE' ? '' : reason, manuallyRevoked, req.user!.id, now, existing.id]
          );
        }

        const actionLabel = newStatus === 'ACTIVE' ? 'SERVICE_GRANTED_OR_RESTORED' : `SERVICE_${newStatus}`;
        execute(
          `INSERT INTO service_access_audit_logs
             (student_id, service_code, action, previous_status, new_status, reason, acted_by_admin_id, acted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [studentDbId, svc.service_code, actionLabel, prevStatus, newStatus, reason || `Updated to ${newStatus} by Admin`, req.user!.id, now]
        );

        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: actionLabel,
          entityType: 'student_service_access',
          entityId: `${stu.normalized_student_id}:${svc.service_code}`,
          ipAddress: getClientIp(req),
          description: `Set ${svc.service_name} for ${stu.normalized_student_id} from ${prevStatus || 'NONE'} to ${newStatus}.${reason ? ` Reason: ${reason}` : ''}`,
        });

        return getStudentServices(studentDbId);
      });

      res.json({
        ok: true,
        services: updated,
        summary: getStudentServiceSummary(studentDbId),
      });
    } catch (err) {
      console.error('[serviceAccess]', err);
      res.status(500).json({ error: 'Failed to update student service access.' });
    }
  });

  // Explicit authorized Admin reactivation for a deactivated student
  app.post('/api/admin/students/:id/reactivate', requireAuth, requireRole('admin'), (req: AuthedRequest, res: Response) => {
    try {
      const studentDbId = Number(req.params.id);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 350) : '';
      if (reason.length < 3) {
        res.status(400).json({ error: 'A clear reactivation reason (at least 3 characters) is required.' });
        return;
      }

      const stu = queryOne<{
        id: number;
        user_id: number;
        normalized_student_id: string;
        entry_year: number;
        status: string;
      }>(`SELECT id, user_id, normalized_student_id, entry_year, status FROM students WHERE id = ?`, [studentDbId]);
      if (!stu) {
        res.status(404).json({ error: 'Student not found.' });
        return;
      }
      if (stu.status === 'Active') {
        res.status(409).json({ error: 'This student is already Active.' });
        return;
      }
      if (!isEligibleBatchYear(stu.entry_year)) {
        res.status(400).json({ error: 'Only active batches (2014–2019 E.C.) can be reactivated.' });
        return;
      }

      const now = new Date().toISOString();
      const services = withTransaction(() => {
        execute(`UPDATE students SET status = 'Active', updated_at = ? WHERE id = ?`, [now, stu.id]);
        execute(
          `UPDATE users SET status = 'Active', is_active = 1, updated_at = ? WHERE id = ?`,
          [now, stu.user_id]
        );
        const recalculated = recalculateServicesOnReactivation(stu.id, req.user!.id, reason);
        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_REACTIVATED',
          entityType: 'student',
          entityId: stu.normalized_student_id,
          ipAddress: getClientIp(req),
          description: `Reactivated student ${stu.normalized_student_id}. Reason: ${reason}`,
        });
        return recalculated;
      });

      res.json({
        ok: true,
        normalized_student_id: stu.normalized_student_id,
        services,
        summary: getStudentServiceSummary(stu.id),
      });
    } catch (err) {
      console.error('[serviceAccess]', err);
      res.status(500).json({ error: 'Failed to reactivate student.' });
    }
  });

  // =========================================================
  // STUDENT: PROTECTED SERVICE-LEVEL API ENDPOINTS
  // =========================================================
  app.get('/api/student/services', requireAuth, requireRole('student'), (req: AuthedRequest, res: Response) => {
    const stuId = req.user!.student_db_id;
    const acctStatus = req.user!.account_status;
    if (!stuId || acctStatus !== 'ACTIVE') {
      const defs = queryAll<{ id: number; service_code: string; service_name: string; description: string; is_default: number; is_optional: number }>(
        `SELECT id, service_code, service_name, description, is_default, is_optional
         FROM service_definitions WHERE is_default = 1 AND is_active = 1 ORDER BY sort_order ASC`
      );
      const restrictedList = defs.map((d) => ({
        id: 0,
        service_id: d.id,
        service_code: d.service_code,
        service_name: d.service_name,
        description: d.description,
        is_default: d.is_default,
        is_optional: d.is_optional,
        service_status: 'RESTRICTED' as const,
        restriction_reason:
          acctStatus === 'REJECTED'
            ? 'Registration was not approved.'
            : 'Registration is awaiting Admin approval.',
        manually_revoked: 0,
        granted_at: '',
        updated_at: '',
        granted_by_login_id: null,
        updated_by_login_id: null,
      }));
      res.json({
        student: {
          id: stuId || null,
          normalized_student_id: req.user!.student_code || req.user!.login_id,
          full_name: req.user!.full_name,
          entry_year: req.user!.entry_year,
          status: acctStatus,
        },
        services: restrictedList,
        summary: { active: 0, restricted: restrictedList.length, pending: 0, revoked: 0, total: restrictedList.length },
      });
      return;
    }
    const stu = queryOne<{ id: number; normalized_student_id: string; full_name: string; entry_year: number; status: string }>(
      `SELECT id, normalized_student_id, full_name, entry_year, status FROM students WHERE id = ?`,
      [stuId]
    );
    const services = getStudentServices(stuId);
    const summary = getStudentServiceSummary(stuId);
    res.json({ student: stu, services, summary });
  });

  app.get(
    '/api/student/accommodation',
    requireAuth,
    requireRole('student'),
    requireStudentService('DORM_BED_ACCESS'),
    (req: AuthedRequest, res: Response) => {
      const stuId = req.user!.student_db_id!;
      const accommodation = queryOne(
        `SELECT s.student_id, s.normalized_student_id, s.full_name, s.gender, s.entry_year,
                s.college, s.department, s.program, s.admission_status, s.status, s.registered_at,
                b.block_code, b.name AS block_name, b.gender AS block_gender,
                f.floor_number, r.room_number, bd.bed_number
         FROM students s
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN floors f ON f.id = s.floor_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN beds bd ON bd.id = s.bed_id
         WHERE s.id = ?`,
        [stuId]
      );
      res.json({ accommodation });
    }
  );

  app.get(
    '/api/student/attendance',
    requireAuth,
    requireRole('student'),
    requireStudentService('NIGHTLY_ATTENDANCE'),
    (req: AuthedRequest, res: Response) => {
      const stuId = req.user!.student_db_id!;
      const summary = computeAbsenceMetrics(stuId);
      const warningSettings = getWarningSettings();
      const history = queryAll(
        `SELECT attendance_date, session, status, remark, recorded_at
         FROM attendance_records
         WHERE student_id = ?
         ORDER BY attendance_date DESC`,
        [stuId]
      );
      const warnings = queryAll(
        `SELECT id, warning_type, absence_count, threshold_used, status, notice_ref, notice_issued_at, remarks, created_at
         FROM student_warnings
         WHERE student_id = ?
         ORDER BY id DESC`,
        [stuId]
      );
      res.json({ summary, warningSettings, history, warnings });
    }
  );

  app.get(
    '/api/student/map',
    requireAuth,
    requireRole('student'),
    requireStudentService('CAMPUS_MAP_GPS'),
    (req: AuthedRequest, res: Response) => {
      const stuId = req.user!.student_db_id!;
      const campus = queryOne(
        `SELECT campus_lat, campus_lng, campus_location_verified, geofence_radius_m, gps_verification_enabled
         FROM campus_settings WHERE id = 1`
      );
      const block = queryOne(
        `SELECT b.id, b.block_code, b.name, b.gender, b.latitude, b.longitude, b.location_verified,
                f.floor_number, r.room_number, bd.bed_number
         FROM students s
         LEFT JOIN blocks b ON b.id = s.block_id
         LEFT JOIN floors f ON f.id = s.floor_id
         LEFT JOIN rooms r ON r.id = s.room_id
         LEFT JOIN beds bd ON bd.id = s.bed_id
         WHERE s.id = ?`,
        [stuId]
      );
      res.json({ campus, assignedBlock: block });
    }
  );

  app.get(
    '/api/student/facility-reports',
    requireAuth,
    requireRole('student'),
    requireStudentService('FACILITY_DAMAGE_REPORT'),
    (req: AuthedRequest, res: Response) => {
      const stuId = req.user!.student_db_id!;
      const reports = queryAll(
        `SELECT fi.id, fi.category, fi.location_detail, fi.description, fi.priority,
                fi.status, fi.workflow_status, fi.report_date, fi.resolved_at, fi.updated_at,
                fi.review_note, fi.photo_data,
                b.block_code, f.floor_number, r.room_number
         FROM facility_issues fi
         JOIN blocks b ON b.id = fi.block_id
         LEFT JOIN floors f ON f.id = fi.floor_id
         LEFT JOIN rooms r ON r.id = fi.room_id
         WHERE fi.reported_by = ? OR fi.student_id = ?
         ORDER BY fi.id DESC`,
        [req.user!.id, stuId]
      );
      res.json({ reports });
    }
  );

  app.post(
    '/api/student/facility-reports',
    requireAuth,
    requireRole('student'),
    requireStudentService('FACILITY_DAMAGE_REPORT'),
    (req: AuthedRequest, res: Response) => {
      try {
        const stuId = req.user!.student_db_id!;
        const stu = queryOne<{
          id: number;
          normalized_student_id: string;
          block_id: number | null;
          floor_id: number | null;
          room_id: number | null;
          block_code: string | null;
          floor_number: number | null;
          room_number: string | null;
        }>(
          `SELECT s.id, s.normalized_student_id, s.block_id, s.floor_id, s.room_id,
                  b.block_code, f.floor_number, r.room_number
           FROM students s
           LEFT JOIN blocks b ON b.id = s.block_id
           LEFT JOIN floors f ON f.id = s.floor_id
           LEFT JOIN rooms r ON r.id = s.room_id
           WHERE s.id = ?`,
          [stuId]
        );
        if (!stu || !stu.block_id) {
          res.status(400).json({ error: 'You must have an assigned dormitory block before submitting a facility report.' });
          return;
        }

        const rawCategory = String(req.body?.category || '').trim();
        if (!STUDENT_FACILITY_CATEGORIES.has(rawCategory)) {
          res.status(400).json({ error: 'Please select a valid facility category.' });
          return;
        }
        const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 1000) : '';
        if (description.length < 5) {
          res.status(400).json({ error: 'Please describe the issue (at least 5 characters).' });
          return;
        }
        const customLocation = typeof req.body?.location_detail === 'string' ? req.body.location_detail.trim().slice(0, 180) : '';
        const locationDetail =
          customLocation ||
          `${stu.block_code || 'Block'} · Floor ${stu.floor_number ?? '-'} · ${stu.room_number || 'Dorm'}`;

        // Optional safe image validation (only base64 PNG/JPEG/WEBP up to ~1.5MB)
        let photoData = '';
        if (typeof req.body?.photo_data === 'string' && req.body.photo_data.trim()) {
          const raw = req.body.photo_data.trim();
          if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(raw)) {
            res.status(400).json({ error: 'Invalid image format. Only PNG, JPEG, or WebP images are allowed.' });
            return;
          }
          if (raw.length > 2_000_000) {
            res.status(400).json({ error: 'Attached image must be smaller than 1.5 MB.' });
            return;
          }
          photoData = raw;
        }

        const now = new Date().toISOString();
        const result = execute(
          `INSERT INTO facility_issues
             (category, block_id, floor_id, room_id, location_detail, description, priority, status, workflow_status, reported_by, student_id, photo_data, report_date, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'Medium', 'Open', 'Submitted', ?, ?, ?, ?, ?)`,
          [rawCategory, stu.block_id, stu.floor_id, stu.room_id, locationDetail, description, req.user!.id, stu.id, photoData, getTodayDate(), now]
        );

        logAudit({
          userId: req.user!.id,
          loginId: req.user!.login_id,
          action: 'STUDENT_FACILITY_REPORT_SUBMITTED',
          entityType: 'facility_issue',
          entityId: result.lastInsertRowid,
          ipAddress: getClientIp(req),
          description: `Student ${stu.normalized_student_id} reported ${rawCategory} issue at ${locationDetail}.`,
        });

        res.status(201).json({
          ok: true,
          id: result.lastInsertRowid,
          workflow_status: 'Submitted',
        });
      } catch (err) {
        console.error('[studentFacilityReport]', err);
        res.status(500).json({ error: 'Failed to submit facility damage report.' });
      }
    }
  );
}
