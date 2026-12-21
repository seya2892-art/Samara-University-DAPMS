/**
 * Samara University Student ID Validator, Normalizer & Entry-Year Extractor.
 *
 * Accepted formats: /^(SU)?\d{7}$/i
 *   - SU1501688  -> normalized: SU1501688, entry_year: 2015 (E.C.)
 *   - su1501688  -> normalized: SU1501688, entry_year: 2015 (E.C.)
 *   - SU1901277  -> normalized: SU1901277, entry_year: 2019 (E.C.)
 *   - 1901277    -> normalized: SU1901277, entry_year: 2019 (E.C.)
 */

export const STUDENT_ID_REGEX = /^(SU)?\d{7}$/i;
export const ACTIVE_BATCH_STUDENT_ID_REGEX = /^(?:SU)?(1[4-9])\d{5}$/i;
export const ACTIVE_BATCH_MIN_EC = 2014;
export const ACTIVE_BATCH_MAX_EC = 2019;

export const STUDENT_ID_MESSAGES = {
  INVALID_FORMAT: 'Please enter a valid Samara University Student ID.',
  OUT_OF_RANGE: 'Only active batches (2014–2019 E.C.) can be registered.',
  DUPLICATE: 'This Student ID is already registered in the system.',
} as const;

export interface ParsedStudentId {
  displayId: string;
  normalizedId: string;
  entryYear: number;
  batchDigits: string;
  batchLabel: string;
  sequence: string;
}

export type ActiveBatchValidationResult =
  | { ok: true; data: ParsedStudentId }
  | { ok: false; code: 'INVALID_FORMAT' | 'OUT_OF_RANGE'; message: string };

export function parseStudentId(rawInput: string): ParsedStudentId | null {
  const cleaned = rawInput.replace(/\s+/g, '').toUpperCase();
  if (!STUDENT_ID_REGEX.test(cleaned)) {
    return null;
  }
  const digits = cleaned.startsWith('SU') ? cleaned.slice(2) : cleaned;
  const batchDigits = digits.slice(0, 2);
  const twoDigitYear = Number(batchDigits);
  if (!Number.isInteger(twoDigitYear) || twoDigitYear < 0 || twoDigitYear > 99) {
    return null;
  }
  const entryYear = 2000 + twoDigitYear;
  const sequence = digits.slice(2);
  return {
    displayId: `SU${digits}`,
    normalizedId: `SU${digits}`,
    entryYear,
    batchDigits,
    batchLabel: `${entryYear} E.C.`,
    sequence,
  };
}

/**
 * Validates Student ID strictly against the active campus batch rule (2014–2019 E.C.):
 *   /^(?:SU)?(1[4-9])\d{5}$/i
 */
export function validateActiveBatchStudentId(rawInput: string): ActiveBatchValidationResult {
  const cleaned = String(rawInput ?? '').replace(/\s+/g, '').toUpperCase();
  if (!cleaned || !STUDENT_ID_REGEX.test(cleaned)) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message: STUDENT_ID_MESSAGES.INVALID_FORMAT,
    };
  }
  if (!ACTIVE_BATCH_STUDENT_ID_REGEX.test(cleaned)) {
    return {
      ok: false,
      code: 'OUT_OF_RANGE',
      message: STUDENT_ID_MESSAGES.OUT_OF_RANGE,
    };
  }
  const parsed = parseStudentId(cleaned);
  if (!parsed) {
    return {
      ok: false,
      code: 'INVALID_FORMAT',
      message: STUDENT_ID_MESSAGES.INVALID_FORMAT,
    };
  }
  return { ok: true, data: parsed };
}

/**
 * Normalizes any login ID for lookup:
 *   - Valid Student IDs (SU1901277, su1901277, 1901277) normalize to SU1901277
 *   - Staff IDs (ADM-001, PRC-001) normalize to uppercase
 */
export function normalizeLoginIdentifier(rawInput: string): { upper: string; normalizedStudentId: string | null } {
  const upper = rawInput.trim().toUpperCase();
  const parsed = parseStudentId(upper);
  return {
    upper,
    normalizedStudentId: parsed ? parsed.normalizedId : null,
  };
}

