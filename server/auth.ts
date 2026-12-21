import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { queryOne, queryAll, execute } from './db.ts';

export type RoleName = 'admin' | 'proctor' | 'student';
export const VALID_ROLES = new Set<RoleName>(['admin', 'proctor', 'student']);

export interface AuthUser {
  id: number;
  login_id: string;
  role: RoleName;
  role_label: string;
  full_name: string;
  email: string;
  phone: string;
  status: string;
  must_change_password: boolean;
  proctor_id: number | null;
  student_db_id: number | null;
  student_code: string | null;
  entry_year: number | null;
  assigned_block_ids: number[];
  assigned_block_codes: string[];
  account_status: 'ACTIVE' | 'PENDING_APPROVAL' | 'REJECTED' | 'CORRECTION_REQUESTED';
  application_id: number | null;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  tokenHash?: string;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSession(userId: number, ipAddress = 'local'): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const rawHours = Number(process.env.SESSION_TTL_HOURS || 8);
  const ttlHours = Number.isFinite(rawHours) ? Math.min(168, Math.max(1, rawHours)) : 8;
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000).toISOString();
  execute(
    `INSERT INTO user_sessions (token_hash, user_id, ip_address, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`,
    [tokenHash, userId, ipAddress, expiresAt, new Date().toISOString()]
  );
  return { token, expiresAt };
}

export function revokeSession(tokenHash: string): void {
  execute(`DELETE FROM user_sessions WHERE token_hash = ?`, [tokenHash]);
}

export function revokeAllUserSessions(userId: number): void {
  execute(`DELETE FROM user_sessions WHERE user_id = ?`, [userId]);
}

// Sliding window login rate limiter (10 failed attempts / 15 minutes per IP+loginId)
const failedAttempts = new Map<string, number[]>();
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED = 10;

export function getRateLimitKey(req: Request, loginId: string): string {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  return `${ip}::${loginId.toUpperCase()}`;
}

export function isRateLimited(key: string): boolean {
  const now = Date.now();
  const recent = (failedAttempts.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  failedAttempts.set(key, recent);
  return recent.length >= MAX_FAILED;
}

export function recordFailedLogin(key: string): void {
  const now = Date.now();
  const recent = (failedAttempts.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  recent.push(now);
  failedAttempts.set(key, recent);
}

export function clearFailedLogins(key: string): void {
  failedAttempts.delete(key);
}

export function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return (req.socket.remoteAddress || 'local').slice(0, 64);
}

export function logAudit(params: {
  userId: number | null;
  loginId: string;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  ipAddress?: string;
  description: string;
}): void {
  execute(
    `INSERT INTO audit_logs (user_id, login_id, action, entity_type, entity_id, ip_address, description, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.userId,
      params.loginId,
      params.action,
      params.entityType,
      params.entityId !== undefined && params.entityId !== null ? String(params.entityId) : null,
      params.ipAddress || 'local',
      params.description,
      new Date().toISOString(),
    ]
  );
}

function loadUserContext(userId: number): AuthUser | null {
  const row = queryOne<{
    id: number;
    login_id: string;
    role: RoleName;
    role_label: string;
    full_name: string;
    email: string;
    phone: string;
    status: string;
    must_change_password: number;
  }>(
    `SELECT u.id, u.login_id, r.name AS role, r.label AS role_label, u.full_name, u.email, u.phone, u.status, u.must_change_password
     FROM users u
     JOIN roles r ON r.id = u.role_id
     WHERE u.id = ?`,
    [userId]
  );
  if (!row || row.status !== 'Active') return null;
  if (!VALID_ROLES.has(row.role)) return null;

  let proctorId: number | null = null;
  let assignedBlockIds: number[] = [];
  let assignedBlockCodes: string[] = [];
  let studentDbId: number | null = null;
  let studentCode: string | null = null;
  let entryYear: number | null = null;

  let accountStatus: AuthUser['account_status'] = 'ACTIVE';
  let applicationId: number | null = null;

  if (row.role === 'proctor') {
    const proctor = queryOne<{ id: number }>(`SELECT id FROM proctors WHERE user_id = ?`, [row.id]);
    if (proctor) {
      proctorId = proctor.id;
      const blocks = queryAll<{ id: number; block_code: string }>(
        `SELECT b.id, b.block_code
         FROM block_proctor_assignments bpa
         JOIN blocks b ON b.id = bpa.block_id
         WHERE bpa.proctor_id = ? AND bpa.is_active = 1
         ORDER BY b.block_number ASC`,
        [proctor.id]
      );
      assignedBlockIds = blocks.map((b) => b.id);
      assignedBlockCodes = blocks.map((b) => b.block_code);
    }
  } else if (row.role === 'student') {
    const stu = queryOne<{ id: number; student_id: string; entry_year: number }>(
      `SELECT id, student_id, entry_year FROM students WHERE user_id = ?`,
      [row.id]
    );
    if (stu) {
      studentDbId = stu.id;
      studentCode = stu.student_id;
      entryYear = stu.entry_year;
    }
    const appRow = queryOne<{ application_id: number; application_status: string; student_code: string; entry_year_ec: number }>(
      `SELECT application_id, application_status, student_code, entry_year_ec
       FROM student_registration_requests
       WHERE user_id = ?
       ORDER BY application_id DESC LIMIT 1`,
      [row.id]
    );
    if (appRow) {
      applicationId = appRow.application_id;
      if (!studentCode) studentCode = appRow.student_code;
      if (!entryYear) entryYear = appRow.entry_year_ec;
      if (
        appRow.application_status === 'PENDING_APPROVAL' ||
        appRow.application_status === 'REJECTED' ||
        appRow.application_status === 'CORRECTION_REQUESTED'
      ) {
        accountStatus = appRow.application_status;
      }
    }
  }

  return {
    id: row.id,
    login_id: row.login_id,
    role: row.role,
    role_label: row.role_label,
    full_name: row.full_name,
    email: row.email,
    phone: row.phone,
    status: row.status,
    must_change_password: Boolean(row.must_change_password),
    proctor_id: proctorId,
    student_db_id: studentDbId,
    student_code: studentCode,
    entry_year: entryYear,
    assigned_block_ids: assignedBlockIds,
    assigned_block_codes: assignedBlockCodes,
    account_status: accountStatus,
    application_id: applicationId,
  };
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token || token.length < 32) {
    res.status(401).json({ error: 'Invalid session token.' });
    return;
  }
  const tokenHash = hashToken(token);
  const sess = queryOne<{ user_id: number; expires_at: string }>(
    `SELECT user_id, expires_at FROM user_sessions WHERE token_hash = ?`,
    [tokenHash]
  );
  if (!sess) {
    res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    return;
  }
  if (new Date(sess.expires_at).getTime() < Date.now()) {
    execute(`DELETE FROM user_sessions WHERE token_hash = ?`, [tokenHash]);
    res.status(401).json({ error: 'Session expired. Please sign in again.' });
    return;
  }
  const user = loadUserContext(sess.user_id);
  if (!user) {
    res.status(401).json({ error: 'Account is inactive or unavailable.' });
    return;
  }
  req.user = user;
  req.tokenHash = tokenHash;

  // Enforce forced password change on first login / after Admin reset
  const allowedWhenForced =
    req.path === '/api/auth/change-password' ||
    req.path === '/api/auth/logout' ||
    req.path === '/api/auth/me';
  if (user.must_change_password && !allowedWhenForced) {
    res.status(403).json({
      error: 'Password change required before accessing this resource.',
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    return;
  }

  // Enforce strict server-side restriction for PENDING_APPROVAL / REJECTED / CORRECTION_REQUESTED students
  if (user.role === 'student' && user.account_status !== 'ACTIVE') {
    const p = req.path;
    const allowedPendingRoute =
      p === '/api/auth/me' ||
      p === '/api/auth/logout' ||
      p === '/api/auth/change-password' ||
      p === '/api/student/application' ||
      p === '/api/student/application/document' ||
      p === '/api/student/application/resubmit' ||
      p === '/api/student/services' ||
      p === '/api/notifications' ||
      p === '/api/notifications/read-all' ||
      /^\/api\/notifications\/\d+\/read$/.test(p) ||
      p.startsWith('/api/public/');
    if (!allowedPendingRoute) {
      res.status(403).json({
        error:
          user.account_status === 'REJECTED'
            ? 'Your registration was not approved. Please review the Admin feedback and resubmit before accessing Student Portal services.'
            : 'Access to this service is currently restricted until your registration is approved by the University Administration.',
        code: `STUDENT_${user.account_status}`,
      });
      return;
    }
  }

  next();
}

export function requireRole(...roles: RoleName[]) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'You do not have permission to perform this action.' });
      return;
    }
    next();
  };
}

export function canAccessBlock(user: AuthUser, blockId: number): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'proctor') return user.assigned_block_ids.includes(blockId);
  return false;
}
