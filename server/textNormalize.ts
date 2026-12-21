/**
 * Shared text normalization & field-level roster comparison for Samara University DAPMS.
 * Used by Student Self-Registration and Admin Roster Mismatch Review.
 */

export interface RosterComparableFields {
  full_name: string;
  college: string;
  department: string;
  program: string;
  gender?: string;
  admission_status?: string;
}

export interface RosterFieldResult {
  field: keyof RosterComparableFields;
  label: string;
  submitted: string;
  official: string;
  normalizedSubmitted: string;
  normalizedOfficial: string;
  matches: boolean;
}

export interface RosterComparisonResult {
  allMatch: boolean;
  mismatchedFields: Array<keyof RosterComparableFields>;
  mismatchedLabels: string[];
  fieldResults: RosterFieldResult[];
}

export const ROSTER_FIELD_LABELS: Record<keyof RosterComparableFields, string> = {
  full_name: 'Full Name',
  college: 'College',
  department: 'Department',
  program: 'Program',
  gender: 'Gender',
  admission_status: 'Admission Status',
};

/**
 * Normalizes university roster text for tolerant, deterministic matching:
 * - trims leading/trailing whitespace
 * - converts "&" to " and "
 * - replaces hyphens, slashes, commas, periods, parentheses, and other minor punctuation with spaces
 * - lowercases
 * - collapses multiple whitespace characters into a single space
 */
export function normalizeRosterText(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/&/g, ' and ')
    .replace(/[\u2013\u2014\-/_,.;:()'"`]+/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes admission status aliases like "Regular" <-> "Regular / Degree"
 * only for matching equivalence without modifying stored official labels.
 */
export function normalizeAdmissionStatusForCompare(value: unknown): string {
  const norm = normalizeRosterText(value);
  if (norm === 'regular' || norm === 'regular degree') return 'regular degree';
  return norm;
}

/**
 * Performs field-by-field comparison between submitted student self-registration
 * values and the official university roster record.
 */
export function compareRosterFields(
  submitted: RosterComparableFields,
  official: RosterComparableFields
): RosterComparisonResult {
  const fields: Array<{ key: keyof RosterComparableFields; optional: boolean; statusField?: boolean }> = [
    { key: 'full_name', optional: false },
    { key: 'college', optional: false },
    { key: 'department', optional: false },
    { key: 'program', optional: false },
    { key: 'gender', optional: true },
    { key: 'admission_status', optional: true, statusField: true },
  ];

  const fieldResults: RosterFieldResult[] = [];
  const mismatchedFields: Array<keyof RosterComparableFields> = [];
  const mismatchedLabels: string[] = [];

  for (const { key, optional, statusField } of fields) {
    const subRaw = String(submitted[key] ?? '').trim();
    const offRaw = String(official[key] ?? '').trim();

    if (optional && !subRaw) {
      continue;
    }

    const normSub = statusField ? normalizeAdmissionStatusForCompare(subRaw) : normalizeRosterText(subRaw);
    const normOff = statusField ? normalizeAdmissionStatusForCompare(offRaw) : normalizeRosterText(offRaw);
    const matches = normSub === normOff;

    fieldResults.push({
      field: key,
      label: ROSTER_FIELD_LABELS[key],
      submitted: subRaw,
      official: offRaw,
      normalizedSubmitted: normSub,
      normalizedOfficial: normOff,
      matches,
    });

    if (!matches) {
      mismatchedFields.push(key);
      mismatchedLabels.push(ROSTER_FIELD_LABELS[key]);
    }
  }

  return {
    allMatch: mismatchedFields.length === 0,
    mismatchedFields,
    mismatchedLabels,
    fieldResults,
  };
}

export function buildMismatchMessage(mismatchedLabels: string[]): string {
  if (mismatchedLabels.length === 0) return '';
  if (mismatchedLabels.length === 1) {
    return `Your submitted ${mismatchedLabels[0]} does not match the official university roster. Please check your information or request Admin review.`;
  }
  const last = mismatchedLabels[mismatchedLabels.length - 1];
  const rest = mismatchedLabels.slice(0, -1).join(', ');
  return `Your submitted ${rest} and ${last} do not match the official university roster. Please check your information or request Admin review.`;
}
