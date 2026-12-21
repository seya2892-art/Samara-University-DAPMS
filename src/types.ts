export type RoleName = 'admin' | 'proctor' | 'student';

export type AttendanceStatus = 'Present' | 'Absent' | 'Permission' | 'Sick' | 'Late';

export const ATTENDANCE_LABELS: Record<AttendanceStatus, { en: string; am: string; textClass: string; activeBg: string; borderClass: string }> = {
  Present: {
    en: 'Present',
    am: 'ተገኝቷል',
    textClass: 'text-emerald-700',
    activeBg: 'bg-emerald-600 text-white border-emerald-600',
    borderClass: 'border-emerald-200 bg-emerald-50/70',
  },
  Absent: {
    en: 'Absent',
    am: 'ቀርቷል',
    textClass: 'text-rose-700',
    activeBg: 'bg-rose-600 text-white border-rose-600',
    borderClass: 'border-rose-200 bg-rose-50/70',
  },
  Permission: {
    en: 'Permission',
    am: 'ፈቃድ',
    textClass: 'text-sky-700',
    activeBg: 'bg-sky-600 text-white border-sky-600',
    borderClass: 'border-sky-200 bg-sky-50/70',
  },
  Sick: {
    en: 'Sick',
    am: 'የታመመ',
    textClass: 'text-amber-700',
    activeBg: 'bg-amber-500 text-white border-amber-500',
    borderClass: 'border-amber-200 bg-amber-50/70',
  },
  Late: {
    en: 'Late',
    am: 'ዘግይቶ የገባ',
    textClass: 'text-indigo-700',
    activeBg: 'bg-indigo-600 text-white border-indigo-600',
    borderClass: 'border-indigo-200 bg-indigo-50/70',
  },
};

export interface AssignedBlockRef {
  id: number;
  block_code: string;
  name: string;
  gender: 'Female' | 'Male';
}

export interface AuthUser {
  id: number;
  login_id: string;
  role: RoleName;
  role_label: string;
  full_name: string;
  email: string;
  phone: string;
  must_change_password?: boolean;
  proctor_id: number | null;
  student_code: string | null;
  entry_year?: number | null;
  assigned_blocks: AssignedBlockRef[];
  account_status?: 'ACTIVE' | 'PENDING_APPROVAL' | 'REJECTED' | 'CORRECTION_REQUESTED';
  application_id?: number | null;
}

export interface NotificationItem {
  id: number;
  user_id: number | null;
  role_target: 'user' | 'admin';
  type: string;
  title: string;
  message: string;
  application_id: number | null;
  is_read: number;
  created_at: string;
}

export interface BlockSummary {
  id: number;
  block_code: string;
  block_number: number;
  name: string;
  gender: 'Female' | 'Male';
  template_code: 'A' | 'B';
  floors_count: number;
  total_dorms: number;
  total_beds: number;
  occupied_beds: number;
  available_beds: number;
  occupancy_rate: number;
  open_issues: number;
  active_warnings: number;
  recorded_today: number;
  proctors: string | null;
  latitude?: number | null;
  longitude?: number | null;
  location_verified?: number;
  location_updated_at?: string | null;
}

export interface CampusSettings {
  id: number;
  campus_lat: number;
  campus_lng: number;
  campus_location_verified: number;
  geofence_radius_m: number;
  gps_verification_enabled: number;
  updated_at?: string;
}

export interface CatalogProgram {
  id: number;
  department_id: number;
  name: string;
  degree_level: string;
  is_active: number;
}

export interface CatalogDepartment {
  id: number;
  college_id: number;
  code: string;
  name: string;
  is_active: number;
  programs: CatalogProgram[];
}

export interface CatalogCollege {
  id: number;
  code: string;
  name: string;
  is_active: number;
  departments: CatalogDepartment[];
}

export interface WarningSettings {
  id: number;
  mode: 'total' | 'consecutive';
  threshold: number;
  academic_year: string;
  semester: string;
  university_name: string;
  office_name: string;
}

export interface AdmissionStatusItem {
  id: number;
  code: string;
  name: string;
  description: string;
  is_active: number;
  sort_order: number;
}

