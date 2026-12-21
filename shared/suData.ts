/**
 * Samara University DAPMS — Centralized Shared Configuration (SU_DATA)
 *
 * Single source of truth used by BOTH frontend forms (Admin Register Student,
 * Student Self-Registration, Pending Resubmission) and backend validation/seeding.
 */

export interface SUCollegeConfig {
  code: string;
  name: string;
  /** Verified departments only. Non-Engineering colleges start empty until Admin configures them. */
  departments: string[];
}

export const SU_DATA = {
  universityName: 'Samara University',
  universityTimezone: 'Africa/Addis_Ababa',
  activeBatchMin: 2014,
  activeBatchMax: 2019,
  studentIdRegex: /^(?:SU)?(1[4-9])\d{5}$/i,
  studentIdFormatRegex: /^(?:SU)?\d{7}$/i,
  batchErrorMessage: 'Only active batches (2014–2019 E.C.) can be registered.',

  colleges: [
    {
      code: 'ENG',
      name: 'Engineering & Technology',
      departments: [
        'Computer Science',
        'Information Technology',
        'Software Engineering',
        'Civil Engineering',
        'Electrical & Computer Engineering',
        'Mechanical Engineering',
      ],
    },
    {
      code: 'NCS',
      name: 'Natural & Computational Sciences',
      departments: [],
    },
    {
      code: 'BUS',
      name: 'Business & Economics',
      departments: [],
    },
    {
      code: 'MED',
      name: 'Medicine & Health Sciences',
      departments: [],
    },
    {
      code: 'AGR',
      name: 'Agriculture & Natural Resources',
      departments: [],
    },
    {
      code: 'SSH',
      name: 'Social Sciences & Humanities',
      departments: [],
    },
    {
      code: 'VET',
      name: 'Veterinary Medicine',
      departments: [],
    },
  ] as SUCollegeConfig[],

  programs: [
    'BSc/BA Degree',
    'MSc/MA',
    'Diploma / TVET',
    'Remediation',
  ] as const,

  admissionStatuses: [
    { code: 'REG', name: 'Regular', description: 'Full-time regular undergraduate or degree student' },
    { code: 'EXT', name: 'Extension', description: 'Evening or extension program student' },
    { code: 'SUM', name: 'Summer', description: 'Summer in-service program student' },
    { code: 'WKD', name: 'Weekend', description: 'Weekend program student' },
    { code: 'REM', name: 'Remediation', description: 'Remedial program student' },
  ] as const,

  genderBlocks: {
    Female: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10'],
    Male: [
      'B11', 'B12', 'B13', 'B14', 'B15', 'B16', 'B17', 'B18',
      'B19', 'B20', 'B21', 'B22', 'B23', 'B24', 'B25',
    ],
  } as const,

  blockTypes: {
    A: {
      blocks: ['B1', 'B2', 'B3', 'B4', 'B9', 'B10', 'B11', 'B12', 'B13', 'B14'],
      totalDorms: 51,
      floors: [
        { floor: 1, name: 'Ground Floor', start: 1, end: 15 },
        { floor: 2, name: 'Second Floor', start: 16, end: 33 },
        { floor: 3, name: 'Third Floor', start: 34, end: 51 },
      ],
    },
    B: {
      blocks: ['B5', 'B6', 'B7', 'B8', 'B15', 'B16', 'B17', 'B18', 'B19', 'B20', 'B21', 'B22', 'B23', 'B24', 'B25'],
      totalDorms: 69,
      floors: [
        { floor: 1, name: 'Ground Floor', start: 1, end: 21 },
        { floor: 2, name: 'Second Floor', start: 22, end: 45 },
        { floor: 3, name: 'Third Floor', start: 46, end: 69 },
      ],
    },
  } as const,

  bedNumbers: [1, 2, 3, 4, 5, 6] as const,

  mawchaReasons: [
    'Semester Break',
    'Vacation',
    'Family',
    'Health',
    'Emergency',
    'End of Semester',
    'Other',
  ] as const,

  propertyClearanceItems: ['Bed', 'Locker', 'Key', 'Switch', 'Table'] as const,
} as const;

export type SUProgram = (typeof SU_DATA.programs)[number];
export type SUAdmissionStatusName = (typeof SU_DATA.admissionStatuses)[number]['name'];
export type SUGender = 'Female' | 'Male';
export type MawchaReason = (typeof SU_DATA.mawchaReasons)[number];
export type PropertyClearanceItemName = (typeof SU_DATA.propertyClearanceItems)[number];

export interface SUFloorSpec {
  readonly floor: number;
  readonly name: string;
  readonly start: number;
  readonly end: number;
}

export function isBlockAllowedForGender(gender: SUGender, blockCode: string): boolean {
  const allowed: readonly string[] = SU_DATA.genderBlocks[gender];
  return allowed.includes(blockCode.trim().toUpperCase());
}

export function getBlockTypeForCode(blockCode: string): 'A' | 'B' | null {
  const code = blockCode.trim().toUpperCase();
  if ((SU_DATA.blockTypes.A.blocks as readonly string[]).includes(code)) return 'A';
  if ((SU_DATA.blockTypes.B.blocks as readonly string[]).includes(code)) return 'B';
  return null;
}

export function getFloorSpecsForBlock(blockCode: string): readonly SUFloorSpec[] | null {
  const type = getBlockTypeForCode(blockCode);
  if (!type) return null;
  return SU_DATA.blockTypes[type].floors;
}

export function getFloorSpec(blockCode: string, floorNumber: number): SUFloorSpec | null {
  const specs = getFloorSpecsForBlock(blockCode);
  if (!specs) return null;
  return specs.find((f) => f.floor === floorNumber) || null;
}

export function getFloorForDorm(blockCode: string, dormNumber: number): number | null {
  const specs = getFloorSpecsForBlock(blockCode);
  if (!specs || !Number.isInteger(dormNumber) || dormNumber < 1) return null;
  const match = specs.find((f) => dormNumber >= f.start && dormNumber <= f.end);
  return match ? match.floor : null;
}

export function validateDormInFloor(blockCode: string, floorNumber: number, dormNumber: number): boolean {
  const spec = getFloorSpec(blockCode, floorNumber);
  if (!spec || !Number.isInteger(dormNumber)) return false;
  return dormNumber >= spec.start && dormNumber <= spec.end;
}

export function isValidSUProgram(program: string): boolean {
  return (SU_DATA.programs as readonly string[]).includes(program.trim());
}

export function isValidSUAdmissionStatus(status: string): boolean {
  return SU_DATA.admissionStatuses.some((s) => s.name.toLowerCase() === status.trim().toLowerCase());
}

export function normalizeSUStudentIdClient(raw: string): {
  valid: boolean;
  normalized?: string;
  entryYear?: number;
  batchLabel?: string;
  error?: string;
} {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase();
  if (!cleaned) return { valid: false, error: 'Student ID is required.' };
  if (!SU_DATA.studentIdFormatRegex.test(cleaned)) {
    return { valid: false, error: 'Please enter a valid Samara University Student ID (SU + 7 digits or 7 digits).' };
  }
  const match = cleaned.match(SU_DATA.studentIdRegex);
  if (!match) {
    return { valid: false, error: SU_DATA.batchErrorMessage };
  }
  const digits = cleaned.startsWith('SU') ? cleaned.slice(2) : cleaned;
  const year = 2000 + Number(digits.slice(0, 2));
  return {
    valid: true,
    normalized: `SU${digits}`,
    entryYear: year,
    batchLabel: `${year} E.C.`,
  };
}
