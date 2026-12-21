import { queryAll, queryOne, execute } from './db.ts';

export interface WarningSettings {
  id: number;
  mode: 'total' | 'consecutive';
  threshold: number;
  academic_year: string;
  semester: string;
  university_name: string;
  office_name: string;
  updated_by: number | null;
  updated_at: string;
}

export function getWarningSettings(): WarningSettings {
  const row = queryOne<WarningSettings>(`SELECT * FROM warning_settings WHERE id = 1`);
  if (!row) {
    throw new Error('Warning settings not initialized.');
  }
  return row;
}

export function computeAbsenceMetrics(studentId: number): {
  totalAbsent: number;
  maxConsecutiveAbsent: number;
  present: number;
  permission: number;
  sick: number;
  late: number;
  totalDays: number;
} {
  const rows = queryAll<{ attendance_date: string; status: string }>(
    `SELECT attendance_date, status FROM attendance_records
     WHERE student_id = ?
     ORDER BY attendance_date ASC`,
    [studentId]
  );

  let totalAbsent = 0;
  let present = 0;
  let permission = 0;
  let sick = 0;
  let late = 0;
  let currentStreak = 0;
  let maxConsecutiveAbsent = 0;

  for (const r of rows) {
    if (r.status === 'Absent') {
      totalAbsent++;
      currentStreak++;
      if (currentStreak > maxConsecutiveAbsent) {
        maxConsecutiveAbsent = currentStreak;
      }
    } else {
      // Permission, Sick, Late, and Present strictly do NOT count as Absent
      currentStreak = 0;
      if (r.status === 'Present') present++;
      else if (r.status === 'Permission') permission++;
      else if (r.status === 'Sick') sick++;
      else if (r.status === 'Late') late++;
    }
  }

  return {
    totalAbsent,
    maxConsecutiveAbsent,
    present,
    permission,
    sick,
    late,
    totalDays: rows.length,
  };
}

function generateNoticeRef(): string {
  const year = new Date().getFullYear();
  const countRow = queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM student_warnings`);
  const next = (countRow?.cnt || 0) + 1;
  return `SU-WARN-${year}-${String(next).padStart(4, '0')}`;
}

/**
 * Evaluates a single student against the configured warning rule.
 * Default rule: Absent > 3 days (i.e., 4 or more absences).
 * Prevents duplicate active/issued warning records for the same threshold event.
 */
export function evaluateStudentWarning(studentId: number): { flagged: boolean; warningId?: number; absenceCount: number } {
  const settings = getWarningSettings();
  const metrics = computeAbsenceMetrics(studentId);
  const relevantCount = settings.mode === 'consecutive' ? metrics.maxConsecutiveAbsent : metrics.totalAbsent;

  if (relevantCount > settings.threshold) {
    const existing = queryOne<{ id: number; absence_count: number; status: string }>(
      `SELECT id, absence_count, status FROM student_warnings
       WHERE student_id = ? AND status IN ('Active', 'Notice Issued')
       ORDER BY id DESC LIMIT 1`,
      [studentId]
    );

    if (existing) {
      if (existing.absence_count !== relevantCount) {
        execute(
          `UPDATE student_warnings SET absence_count = ?, threshold_used = ? WHERE id = ?`,
          [relevantCount, settings.threshold, existing.id]
        );
      }
      return { flagged: true, warningId: existing.id, absenceCount: relevantCount };
    }

    const ref = generateNoticeRef();
    const label = settings.mode === 'consecutive' ? 'Consecutive Absence Warning' : 'Automatic Absence Warning';
    const result = execute(
      `INSERT INTO student_warnings (student_id, warning_type, absence_count, threshold_used, status, notice_ref, remarks, created_at)
       VALUES (?, ?, ?, ?, 'Active', ?, ?, ?)`,
      [
        studentId,
        label,
        relevantCount,
        settings.threshold,
        ref,
        `Automatically flagged: ${relevantCount} ${settings.mode === 'consecutive' ? 'consecutive' : 'total'} absent day(s) exceeded threshold of ${settings.threshold}.`,
        new Date().toISOString(),
      ]
    );
    return { flagged: true, warningId: result.lastInsertRowid, absenceCount: relevantCount };
  }

  return { flagged: false, absenceCount: relevantCount };
}

export function evaluateAllStudentWarnings(): { newlyFlagged: number; totalEvaluated: number } {
  const students = queryAll<{ id: number }>(`SELECT id FROM students WHERE status = 'Active'`);
  const before = queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM student_warnings`)?.cnt || 0;
  for (const s of students) {
    evaluateStudentWarning(s.id);
  }
  const after = queryOne<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM student_warnings`)?.cnt || 0;
  return { newlyFlagged: Math.max(0, after - before), totalEvaluated: students.length };
}
