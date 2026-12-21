import { useEffect, useState, type FormEvent } from 'react';
import * as XLSX from 'xlsx';
import { Search, UserPlus, Upload, X, ArrowRightLeft, Eye, Download, KeyRound, Edit3 } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import type { BlockSummary, RoleName } from '../types.ts';

const STUDENT_ID_REGEX = /^(?:SU)?(1[4-9])\d{5}$/i;

function previewStudentId(raw: string): { displayId: string; normalizedId: string; entryYear: number } | null {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase();
  if (!STUDENT_ID_REGEX.test(cleaned)) return null;
  const digits = cleaned.startsWith('SU') ? cleaned.slice(2) : cleaned;
  return { displayId: `SU${digits}`, normalizedId: `SU${digits}`, entryYear: 2000 + Number(digits.slice(0, 2)) };
}

interface StudentRow {
  id: number;
  student_id: string;
  normalized_student_id: string;
  entry_year: number;
  full_name: string;
  gender: 'Female' | 'Male';
  college: string;
  department: string;
  program?: string;
  admission_status: string;
  status: string;
  is_activated?: number;
  block_id: number | null;
  block_code: string | null;
  floor_number: number | null;
  room_number: string | null;
  bed_number: number | null;
  total_absent: number;
  total_present: number;
  warning_status: string | null;
  service_active_count?: number;
  service_restricted_count?: number;
  service_total_count?: number;
}

interface AvailableBed {
  bed_id: number;
  bed_number: number;
  room_id: number;
  room_number: string;
  floor_number: number;
}

interface ImportPreviewRow {
  rowNumber: number;
  student_id: string;
  normalized_student_id: string;
  entry_year: number | null;
  full_name: string;
  gender: string;
  college: string;
  department: string;
  block_code: string;
  room_number: string;
  bed_number: number;
  valid: boolean;
  errors: string[];
}

export function StudentsModule({ role }: { role: RoleName }) {
  const isAdmin = role === 'admin';
  const [students, setStudents] = useState<StudentRow[]>([]);
  const [blocks, setBlocks] = useState<BlockSummary[]>([]);
  const [colleges, setColleges] = useState<string[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [batches, setBatches] = useState<number[]>([]);

  const [search, setSearch] = useState('');
  const [gender, setGender] = useState('');
  const [college, setCollege] = useState('');
  const [department, setDepartment] = useState('');
  const [admission, setAdmission] = useState('');
  const [batchYear, setBatchYear] = useState('');
  const [blockId, setBlockId] = useState('');
  const [warningOnly, setWarningOnly] = useState(false);

  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Modals
  const [showRegister, setShowRegister] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [detailStudentId, setDetailStudentId] = useState<number | null>(null);
  const [transferStudent, setTransferStudent] = useState<StudentRow | null>(null);
  const [resetStudent, setResetStudent] = useState<StudentRow | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetErr, setResetErr] = useState<string | null>(null);

  // Register state
  const [regForm, setRegForm] = useState({
    student_id: '',
    full_name: '',
    gender: 'Female' as 'Female' | 'Male',
    college: '',
    department: '',
    program: 'BSc/BA Degree',
    admission_status: 'Regular / Degree',
    block_id: '',
    bed_id: '',
  });
  const [regBeds, setRegBeds] = useState<AvailableBed[]>([]);
  const [regFloor, setRegFloor] = useState('');
  const [regDorm, setRegDorm] = useState('');
  const [regErr, setRegErr] = useState<string | null>(null);

  // Transfer state
  const [trBlockId, setTrBlockId] = useState('');
  const [trFloor, setTrFloor] = useState('');
  const [trDorm, setTrDorm] = useState('');
  const [trBedId, setTrBedId] = useState('');
  const [trReason, setTrReason] = useState('');
  const [trBeds, setTrBeds] = useState<AvailableBed[]>([]);
  const [trErr, setTrErr] = useState<string | null>(null);

  // Edit / Eligibility modal state
  const [editStudent, setEditStudent] = useState<StudentRow | null>(null);
  const [editForm, setEditForm] = useState({
    full_name: '',
    college: '',
    department: '',
    program: '',
    admission_status: 'Regular',
    status: 'Active' as 'Active' | 'Inactive',
  });
  const [editErr, setEditErr] = useState<string | null>(null);

  // Detail state
  const [detailData, setDetailData] = useState<{
    student: Record<string, unknown>;
    metrics: Record<string, number>;
    attendance: Array<{ attendance_date: string; status: string; remark: string }>;
    roomHistory: Array<{ id: number; from_block: string; from_room: string; from_bed: number; to_block: string; to_room: string; to_bed: number; reason: string; changed_at: string }>;
    services?: Array<{
      id: number;
      service_code: string;
      service_name: string;
      description: string;
      service_status: 'ACTIVE' | 'RESTRICTED' | 'PENDING' | 'REVOKED';
      restriction_reason: string;
      updated_at: string;
      updated_by_login_id: string | null;
    }>;
  } | null>(null);
  const [detailTab, setDetailTab] = useState<'overview' | 'services'>('overview');
  const [svcReason, setSvcReason] = useState('');
  const [svcErr, setSvcErr] = useState<string | null>(null);
  const [svcBusyCode, setSvcBusyCode] = useState<string | null>(null);
  const [reactivateReason, setReactivateReason] = useState('');
  const [reactivating, setReactivating] = useState(false);

  // CSV Import state
  const [csvText, setCsvText] = useState(
    `student_id,full_name,gender,college,department,admission_status,block_code,room_number,bed_number`
  );
  const [preview, setPreview] = useState<{ totalRows: number; validCount: number; errorCount: number; rows: ImportPreviewRow[] } | null>(null);
  const [importErr, setImportErr] = useState<string | null>(null);

  const loadStudents = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (gender) params.set('gender', gender);
    if (college) params.set('college', college);
    if (department) params.set('department', department);
    if (admission) params.set('admission_status', admission);
    if (batchYear) params.set('entry_year', batchYear);
    if (blockId) params.set('block_id', blockId);
    if (warningOnly) params.set('warning_status', 'Warning');

    apiRequest<{ students: StudentRow[]; filters: { colleges: string[]; departments: string[]; batches: number[] } }>(
      `/api/students?${params.toString()}`
    )
      .then((res) => {
        setStudents(res.students);
        setColleges(res.filters.colleges);
        setDepartments(res.filters.departments);
        setBatches(res.filters.batches || []);
      })
      .catch((err) => setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load students.' }))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    apiRequest<{ blocks: BlockSummary[] }>('/api/blocks')
      .then((res) => setBlocks(res.blocks))
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadStudents();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, gender, college, department, admission, batchYear, blockId, warningOnly]);

  useEffect(() => {
    if (!regForm.block_id) {
      setRegBeds([]);
      return;
    }
    apiRequest<{ beds: AvailableBed[] }>(`/api/blocks/${regForm.block_id}/available-beds`)
      .then((res) => setRegBeds(res.beds))
      .catch(() => setRegBeds([]));
  }, [regForm.block_id]);

  useEffect(() => {
    if (!trBlockId) {
      setTrBeds([]);
      return;
    }
    apiRequest<{ beds: AvailableBed[] }>(`/api/blocks/${trBlockId}/available-beds`)
      .then((res) => setTrBeds(res.beds))
      .catch(() => setTrBeds([]));
  }, [trBlockId]);

  useEffect(() => {
    if (!detailStudentId) {
      setDetailData(null);
      return;
    }
    apiRequest(`/api/students/${detailStudentId}`)
      .then((res) => setDetailData(res as typeof detailData))
      .catch(() => setDetailStudentId(null));
  }, [detailStudentId]);

  const handleRegister = async (e: FormEvent) => {
    e.preventDefault();
    setRegErr(null);
    try {
      await apiRequest('/api/students', {
        method: 'POST',
        body: JSON.stringify({
          ...regForm,
          block_id: regForm.block_id ? Number(regForm.block_id) : null,
          bed_id: regForm.bed_id ? Number(regForm.bed_id) : null,
        }),
      });
      setShowRegister(false);
      setRegForm({ ...regForm, student_id: '', full_name: '', block_id: '', bed_id: '' });
      setFeedback({ type: 'ok', text: `Student ${regForm.student_id} registered successfully.` });
      loadStudents();
    } catch (err) {
      setRegErr(err instanceof Error ? err.message : 'Registration failed.');
    }
  };

  const handleTransfer = async (e: FormEvent) => {
    e.preventDefault();
    if (!transferStudent) return;
    setTrErr(null);
    try {
      await apiRequest(`/api/students/${transferStudent.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          bed_id: trBedId ? Number(trBedId) : null,
          transfer_reason: trReason || 'Administrative room transfer',
        }),
      });
      setTransferStudent(null);
      setTrBlockId('');
      setTrFloor('');
      setTrDorm('');
      setTrBedId('');
      setTrReason('');
      setFeedback({ type: 'ok', text: `Room assignment updated for ${transferStudent.student_id}. Previous assignment preserved in history.` });
      loadStudents();
    } catch (err) {
      setTrErr(err instanceof Error ? err.message : 'Transfer failed.');
    }
  };

  const handleEditSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editStudent) return;
    setEditErr(null);
    try {
      await apiRequest(`/api/students/${editStudent.id}`, {
        method: 'PUT',
        body: JSON.stringify(editForm),
      });
      setFeedback({ type: 'ok', text: `Updated record and eligibility for ${editStudent.student_id}.` });
      setEditStudent(null);
      loadStudents();
    } catch (err) {
      setEditErr(err instanceof Error ? err.message : 'Failed to update student record.');
    }
  };

  const handlePreviewCsv = async () => {
    setImportErr(null);
    try {
      const res = await apiRequest<typeof preview>('/api/students/import/preview', {
        method: 'POST',
        body: JSON.stringify({ csv: csvText }),
      });
      setPreview(res);
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Failed to validate CSV.');
    }
  };

  const handleCommitImport = async () => {
    setImportErr(null);
    try {
      const res = await apiRequest<{ imported: number; skipped: number }>('/api/students/import/commit', {
        method: 'POST',
        body: JSON.stringify({ csv: csvText }),
      });
      setShowImport(false);
      setPreview(null);
      setFeedback({ type: 'ok', text: `Bulk import complete: ${res.imported} student(s) imported, ${res.skipped} skipped.` });
      loadStudents();
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Import failed.');
    }
  };

  const handleResetStudentPwd = async (e: FormEvent) => {
    e.preventDefault();
    if (!resetStudent) return;
    setResetErr(null);
    if (resetPassword.trim().length > 0 && resetPassword.trim().length < 8) {
      setResetErr('Temporary password must be at least 8 characters long.');
      return;
    }
    try {
      await apiRequest(`/api/students/${resetStudent.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify(resetPassword.trim() ? { new_password: resetPassword.trim() } : {}),
      });
      setFeedback({
        type: 'ok',
        text: `Password reset for ${resetStudent.student_id}. Student will be forced to change it on next login.`,
      });
      setResetStudent(null);
      setResetPassword('');
    } catch (err) {
      setResetErr(err instanceof Error ? err.message : 'Password reset failed.');
    }
  };

  const refreshDetail = (studentId: number) => {
    apiRequest<NonNullable<typeof detailData>>(`/api/students/${studentId}`)
      .then((res) => setDetailData(res))
      .catch(() => {});
  };

  const handleUpdateServiceStatus = async (
    studentId: number,
    serviceCode: string,
    newStatus: 'ACTIVE' | 'RESTRICTED' | 'REVOKED'
  ) => {
    setSvcErr(null);
    if ((newStatus === 'RESTRICTED' || newStatus === 'REVOKED') && svcReason.trim().length < 3) {
      setSvcErr('Please enter a reason (at least 3 characters) before restricting or revoking a service.');
      return;
    }
    setSvcBusyCode(serviceCode);
    try {
      await apiRequest(`/api/admin/students/${studentId}/services/${serviceCode}`, {
        method: 'PUT',
        body: JSON.stringify({
          service_status: newStatus,
          reason: newStatus === 'ACTIVE' ? (svcReason.trim() || 'Restored by Admin') : svcReason.trim(),
        }),
      });
      setSvcReason('');
      refreshDetail(studentId);
      loadStudents();
    } catch (err) {
      setSvcErr(err instanceof Error ? err.message : 'Failed to update service access.');
    } finally {
      setSvcBusyCode(null);
    }
  };

  const handleReactivateStudent = async (studentId: number) => {
    setSvcErr(null);
    if (reactivateReason.trim().length < 3) {
      setSvcErr('Please provide a clear reactivation reason (at least 3 characters).');
      return;
    }
    setReactivating(true);
    try {
      await apiRequest(`/api/admin/students/${studentId}/reactivate`, {
        method: 'POST',
        body: JSON.stringify({ reason: reactivateReason.trim() }),
      });
      setReactivateReason('');
      setFeedback({ type: 'ok', text: 'Student reactivated and eligible service entitlements recalculated.' });
      refreshDetail(studentId);
      loadStudents();
    } catch (err) {
      setSvcErr(err instanceof Error ? err.message : 'Failed to reactivate student.');
    } finally {
      setReactivating(false);
    }
  };

  const compatibleRegBlocks = blocks.filter((b) => b.gender === regForm.gender);
  const compatibleTrBlocks = transferStudent ? blocks.filter((b) => b.gender === transferStudent.gender) : [];
  const regFloors = Array.from(new Set(regBeds.map((b) => String(b.floor_number)))).sort();
  const regDorms = Array.from(
    new Set(regBeds.filter((b) => !regFloor || String(b.floor_number) === regFloor).map((b) => b.room_number))
  ).sort((a, b) => Number(a.replace(/\D+/g, '')) - Number(b.replace(/\D+/g, '')));
  const filteredRegBeds = regBeds.filter(
    (b) => (!regFloor || String(b.floor_number) === regFloor) && (!regDorm || b.room_number === regDorm)
  );
  const trFloors = Array.from(new Set(trBeds.map((b) => String(b.floor_number)))).sort();
  const trDorms = Array.from(
    new Set(trBeds.filter((b) => !trFloor || String(b.floor_number) === trFloor).map((b) => b.room_number))
  ).sort((a, b) => Number(a.replace(/\D+/g, '')) - Number(b.replace(/\D+/g, '')));
  const filteredTrBeds = trBeds.filter(
    (b) => (!trFloor || String(b.floor_number) === trFloor) && (!trDorm || b.room_number === trDorm)
  );
  const regIdPreview = previewStudentId(regForm.student_id);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Student Directory &amp; Room Assignments</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            {students.length} student(s) matched · Female B1–B10 · Male B11–B25 · Max 6 students/dorm
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              downloadAuthenticatedFile(
                `/api/export/students?format=csv${batchYear ? `&entry_year=${batchYear}` : ''}`,
                'students.csv'
              ).catch(() => {})
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" /> Export CSV
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => { setShowImport(true); setPreview(null); setImportErr(null); }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" /> Bulk CSV Import
              </button>
              <button
                type="button"
                onClick={() => { setShowRegister(true); setRegErr(null); }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer"
              >
                <UserPlus className="h-3.5 w-3.5" /> Register Student
              </button>
            </>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-8 gap-2.5">
        <div className="relative lg:col-span-2">
          <Search className="h-4 w-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search Student ID or full name..."
            className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
          />
        </div>
        <select value={batchYear} onChange={(e) => setBatchYear(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono">
          <option value="">All Batches</option>
          {batches.map((y) => <option key={y} value={y}>{y} E.C.</option>)}
        </select>
        <select value={gender} onChange={(e) => setGender(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
          <option value="">All Genders</option>
          <option value="Female">Female</option>
          <option value="Male">Male</option>
        </select>
        <select value={college} onChange={(e) => setCollege(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
          <option value="">All Colleges</option>
          {colleges.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select value={department} onChange={(e) => setDepartment(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
          <option value="">All Departments</option>
          {departments.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <select value={admission} onChange={(e) => setAdmission(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
          <option value="">All AD.STATUS</option>
          <option value="Regular">Regular</option>
          <option value="Extension">Extension</option>
          <option value="Summer">Summer</option>
          <option value="Remediation">Remediation</option>
        </select>
        <select value={blockId} onChange={(e) => setBlockId(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs">
          <option value="">All Blocks</option>
          {blocks.map((b) => <option key={b.id} value={b.id}>{b.block_code} ({b.gender})</option>)}
        </select>
        <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 lg:col-span-8 pt-1 cursor-pointer">
          <input type="checkbox" checked={warningOnly} onChange={(e) => setWarningOnly(e.target.checked)} className="rounded border-slate-300" />
          Show students with active warnings only
        </label>
      </div>

      {feedback && (
        <div className={`rounded-lg border px-4 py-3 text-sm ${feedback.type === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
          {feedback.text}
        </div>
      )}

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="px-4 py-3">Student</th>
                <th className="px-4 py-3">Entry Year</th>
                <th className="px-4 py-3">Gender</th>
                <th className="px-4 py-3">College / Department</th>
                <th className="px-4 py-3">AD.STATUS</th>
                <th className="px-4 py-3">Assignment</th>
                <th className="px-4 py-3 text-right">Absent</th>
                <th className="px-4 py-3">Services</th>
                <th className="px-4 py-3">Warning</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={10} className="px-4 py-8 text-center text-xs text-slate-500">Loading student records...</td></tr>
              ) : students.length === 0 ? (
                <tr><td colSpan={10} className="px-4 py-8 text-center text-xs text-slate-500">No students match the selected filters.</td></tr>
              ) : (
                students.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      <p className="font-medium text-slate-900">{s.full_name}</p>
                      <p className="font-mono text-xs text-slate-500">
                        {s.student_id}
                        {s.is_activated === 0 && <span className="ml-1.5 font-sans text-[11px] text-amber-700">· Pending activation</span>}
                      </p>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-700 whitespace-nowrap tabular-nums">{s.entry_year} E.C.</td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">{s.gender}</td>
                    <td className="px-4 py-2.5 text-xs">
                      <p className="text-slate-800">{s.department}</p>
                      <p className="text-slate-500">{s.college}</p>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">{s.admission_status}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-800 whitespace-nowrap">
                      {s.block_code ? `${s.block_code} · F${s.floor_number} · ${s.room_number} · Bed ${s.bed_number}` : 'Unassigned'}
                    </td>
                    <td className={`px-4 py-2.5 text-right font-mono text-xs tabular-nums ${s.total_absent > 3 ? 'font-bold text-rose-700' : 'text-slate-700'}`}>
                      {s.total_absent}
                    </td>
                    <td className="px-4 py-2.5 text-xs whitespace-nowrap">
                      {typeof s.service_total_count === 'number' && s.service_total_count > 0 ? (
                        <span className={`font-mono font-semibold ${
                          (s.service_restricted_count || 0) > 0 ? 'text-amber-700' : 'text-emerald-700'
                        }`}>
                          {s.service_active_count || 0}/{s.service_total_count} Active
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-medium">
                      {s.warning_status ? (
                        <span className="text-rose-700">{s.warning_status}</span>
                      ) : (
                        <span className="text-slate-400">Normal</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => { setDetailTab('overview'); setSvcErr(null); setDetailStudentId(s.id); }}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
                      >
                        <Eye className="h-3.5 w-3.5" /> View
                      </button>
                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditStudent(s);
                              setEditForm({
                                full_name: s.full_name,
                                college: s.college,
                                department: s.department,
                                program: s.program || 'BSc/BA Degree',
                                admission_status: s.admission_status,
                                status: s.status === 'Inactive' ? 'Inactive' : 'Active',
                              });
                              setEditErr(null);
                            }}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-navy-900 cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" /> Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTransferStudent(s);
                              setTrBlockId(s.block_id ? String(s.block_id) : '');
                              setTrFloor('');
                              setTrDorm('');
                              setTrBedId('');
                              setTrReason('');
                              setTrErr(null);
                            }}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-navy-900 cursor-pointer"
                          >
                            <ArrowRightLeft className="h-3.5 w-3.5" /> Transfer
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setResetStudent(s);
                              setResetPassword('');
                              setResetErr(null);
                            }}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 hover:underline cursor-pointer"
                            title="Reset student password"
                          >
                            <KeyRound className="h-3.5 w-3.5" /> Reset
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Register Student Modal */}
      {showRegister && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="w-full max-w-lg bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900">Register New Student</h3>
              <button type="button" onClick={() => setShowRegister(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            {regErr && <div className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{regErr}</div>}
            <form onSubmit={handleRegister} className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Student ID (optional SU + 7 digits)</label>
                  <input
                    required
                    value={regForm.student_id}
                    onChange={(e) => setRegForm({ ...regForm, student_id: e.target.value })}
                    placeholder="SU1901277 or 1901277"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
                  />
                  {regForm.student_id.trim() && (
                    <p className={`mt-1 text-[11px] font-mono ${regIdPreview ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {regIdPreview
                        ? `Normalized: ${regIdPreview.normalizedId} · Entry Year: ${regIdPreview.entryYear} E.C.`
                        : 'Format must be 7 digits with optional SU prefix.'}
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Gender</label>
                  <select value={regForm.gender} onChange={(e) => setRegForm({ ...regForm, gender: e.target.value as 'Female' | 'Male', block_id: '', bed_id: '' })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                    <option value="Male">Male (B11–B25)</option>
                    <option value="Female">Female (B1–B10)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
                <input required value={regForm.full_name} onChange={(e) => setRegForm({ ...regForm, full_name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">College</label>
                  <input required value={regForm.college} onChange={(e) => setRegForm({ ...regForm, college: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Department</label>
                  <input required value={regForm.department} onChange={(e) => setRegForm({ ...regForm, department: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Program</label>
                  <input required value={regForm.program} onChange={(e) => setRegForm({ ...regForm, program: e.target.value })} placeholder="BSc/BA Degree" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Admission Status</label>
                  <select value={regForm.admission_status} onChange={(e) => setRegForm({ ...regForm, admission_status: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                    <option value="Regular">Regular</option>
                    <option value="Extension">Extension</option>
                    <option value="Summer">Summer</option>
                    <option value="Remediation">Remediation</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Block ({regForm.gender === 'Female' ? 'B1–B10' : 'B11–B25'})</label>
                <select value={regForm.block_id} onChange={(e) => { setRegForm({ ...regForm, block_id: e.target.value, bed_id: '' }); setRegFloor(''); setRegDorm(''); }} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                  <option value="">Assign later</option>
                  {compatibleRegBlocks.map((b) => <option key={b.id} value={b.id}>{b.block_code} ({b.available_beds} free)</option>)}
                </select>
              </div>
              {regForm.block_id && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Floor</label>
                    <select value={regFloor} onChange={(e) => { setRegFloor(e.target.value); setRegDorm(''); setRegForm({ ...regForm, bed_id: '' }); }} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                      <option value="">All Floors</option>
                      {regFloors.map((f) => <option key={f} value={f}>Floor {f}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Dormitory</label>
                    <select value={regDorm} onChange={(e) => { setRegDorm(e.target.value); setRegForm({ ...regForm, bed_id: '' }); }} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono">
                      <option value="">All Dorms</option>
                      {regDorms.map((d) => <option key={d} value={d}>{d}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Available Bed</label>
                    <select required value={regForm.bed_id} onChange={(e) => setRegForm({ ...regForm, bed_id: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono">
                      <option value="">Select bed...</option>
                      {filteredRegBeds.map((bd) => (
                        <option key={bd.bed_id} value={bd.bed_id}>
                          {regDorm ? `Bed ${bd.bed_number}` : `F${bd.floor_number} · ${bd.room_number} · Bed ${bd.bed_number}`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-3">
                <button type="button" onClick={() => setShowRegister(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer">Save Student</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Room Transfer Modal */}
      {transferStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900">Transfer Dormitory Assignment</h3>
              <button type="button" onClick={() => setTransferStudent(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <p className="text-xs text-slate-600 mb-4">
              {transferStudent.full_name} (<span className="font-mono">{transferStudent.student_id}</span>) · {transferStudent.gender} · Currently {transferStudent.block_code} {transferStudent.room_number} Bed {transferStudent.bed_number}
            </p>
            {trErr && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{trErr}</div>}
            <form onSubmit={handleTransfer} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Target Block ({transferStudent.gender} only)</label>
                <select required value={trBlockId} onChange={(e) => { setTrBlockId(e.target.value); setTrFloor(''); setTrDorm(''); setTrBedId(''); }} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                  <option value="">Select block...</option>
                  {compatibleTrBlocks.map((b) => <option key={b.id} value={b.id}>{b.block_code} — {b.available_beds} free beds</option>)}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Floor</label>
                  <select value={trFloor} onChange={(e) => { setTrFloor(e.target.value); setTrDorm(''); setTrBedId(''); }} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs">
                    <option value="">All Floors</option>
                    {trFloors.map((f) => <option key={f} value={f}>Floor {f}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Dormitory</label>
                  <select value={trDorm} onChange={(e) => { setTrDorm(e.target.value); setTrBedId(''); }} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono">
                    <option value="">All Dorms</option>
                    {trDorms.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Target Available Bed</label>
                <select required value={trBedId} onChange={(e) => setTrBedId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono">
                  <option value="">Select bed...</option>
                  {filteredTrBeds.map((bd) => (
                    <option key={bd.bed_id} value={bd.bed_id}>
                      {trDorm ? `Bed ${bd.bed_number}` : `Floor ${bd.floor_number} · ${bd.room_number} · Bed ${bd.bed_number}`}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Reason for Transfer</label>
                <input value={trReason} onChange={(e) => setTrReason(e.target.value)} placeholder="e.g. Medical accommodation or roommate request" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setTransferStudent(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 text-xs font-semibold text-white cursor-pointer">Confirm Transfer</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV Bulk Import Modal */}
      {showImport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl bg-white rounded-xl border border-slate-200 p-6 my-8">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Bulk Student CSV Import</h3>
                <p className="text-xs text-slate-500">Validates required columns, duplicate IDs, gender/block rules, dorm capacity, and bed conflicts before committing.</p>
              </div>
              <button type="button" onClick={() => setShowImport(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            {importErr && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{importErr}</div>}

            <div className="mb-3">
              <label className="block text-xs font-semibold text-slate-700 mb-1">Upload .csv or Excel (.xlsx) file, or edit CSV below</label>
              <input
                type="file"
                accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setImportErr(null);
                  setPreview(null);
                  if (/\.(xlsx|xls)$/i.test(file.name)) {
                    file.arrayBuffer().then((buf) => {
                      const wb = XLSX.read(buf, { type: 'array' });
                      const first = wb.SheetNames[0];
                      if (!first) {
                        setImportErr('Workbook contains no sheets.');
                        return;
                      }
                      const csvOut = XLSX.utils.sheet_to_csv(wb.Sheets[first]);
                      setCsvText(csvOut);
                    }).catch(() => setImportErr('Failed to read Excel file. Please ensure it is a valid .xlsx spreadsheet.'));
                  } else {
                    file.text().then((txt) => { setCsvText(txt); });
                  }
                }}
                className="block text-xs text-slate-600 mb-2"
              />
              <textarea
                rows={5}
                value={csvText}
                onChange={(e) => { setCsvText(e.target.value); setPreview(null); }}
                className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs focus:border-brand-blue focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-between gap-2 mb-4">
              <button type="button" onClick={handlePreviewCsv} className="rounded-lg border border-brand-blue text-brand-blue px-4 py-2 text-xs font-semibold hover:bg-blue-50 cursor-pointer">
                Validate &amp; Preview Rows
              </button>
              {preview && (
                <p className="text-xs font-medium text-slate-700 tabular-nums">
                  Total: {preview.totalRows} · <span className="text-emerald-700">{preview.validCount} valid</span> ·{' '}
                  <span className="text-rose-700">{preview.errorCount} with errors</span>
                </p>
              )}
            </div>

            {preview && (
              <>
                <div className="max-h-60 overflow-y-auto table-scroll border border-slate-200 rounded-lg mb-4">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-left font-semibold text-slate-600">
                        <th className="px-3 py-2">Row</th>
                        <th className="px-3 py-2">Student ID</th>
                        <th className="px-3 py-2">Entry Year</th>
                        <th className="px-3 py-2">Name / Gender</th>
                        <th className="px-3 py-2">Target</th>
                        <th className="px-3 py-2">Validation Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {preview.rows.map((r) => (
                        <tr key={r.rowNumber} className={r.valid ? '' : 'bg-rose-50/60'}>
                          <td className="px-3 py-2 font-mono">{r.rowNumber}</td>
                          <td className="px-3 py-2 font-mono">
                            <p>{r.student_id}</p>
                            {r.normalized_student_id && r.normalized_student_id !== r.student_id && (
                              <p className="text-[10px] text-slate-500">→ {r.normalized_student_id}</p>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono">{r.entry_year ? `${r.entry_year} E.C.` : '—'}</td>
                          <td className="px-3 py-2">{r.full_name} ({r.gender})</td>
                          <td className="px-3 py-2 font-mono">{r.block_code} · {r.room_number} · B{r.bed_number}</td>
                          <td className="px-3 py-2">
                            {r.valid ? <span className="text-emerald-700 font-semibold">Valid</span> : <span className="text-rose-700">{r.errors.join(' ')}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowImport(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold cursor-pointer">Cancel</button>
                  <button
                    type="button"
                    disabled={preview.validCount === 0}
                    onClick={handleCommitImport}
                    className="rounded-lg bg-navy-900 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-800 disabled:opacity-50 cursor-pointer"
                  >
                    Commit {preview.validCount} Valid Student(s)
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Student Detail Drawer */}
      {detailStudentId && detailData && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40">
          <div className="w-full max-w-xl bg-white h-full overflow-y-auto p-6 border-l border-slate-200 space-y-5">
            <div className="flex items-start justify-between">
              <div>
                <p className="font-mono text-xs text-brand-blue">
                  {String(detailData.student.student_id)} · Entry Year: {String(detailData.student.entry_year)} E.C. · {String(detailData.student.status)}
                </p>
                <h3 className="text-lg font-bold text-slate-900">{String(detailData.student.full_name)}</h3>
                <p className="text-xs text-slate-500">
                  {String(detailData.student.gender)} · {String(detailData.student.college)} · {String(detailData.student.department)}
                </p>
              </div>
              <button type="button" onClick={() => setDetailStudentId(null)} className="text-slate-400 hover:text-slate-800 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>

            <div className="flex border-b border-slate-200 gap-4 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setDetailTab('overview')}
                className={`pb-2 border-b-2 cursor-pointer ${detailTab === 'overview' ? 'border-brand-blue text-brand-blue' : 'border-transparent text-slate-500'}`}
              >
                Overview &amp; History
              </button>
              <button
                type="button"
                onClick={() => setDetailTab('services')}
                className={`pb-2 border-b-2 cursor-pointer ${detailTab === 'services' ? 'border-brand-blue text-brand-blue' : 'border-transparent text-slate-500'}`}
              >
                Service Access ({(detailData.services || []).filter((sv) => sv.service_status === 'ACTIVE').length}/{(detailData.services || []).length})
              </button>
            </div>

            {detailTab === 'overview' ? (
              <>
                <div className="grid grid-cols-5 gap-2 border-b border-slate-200 pb-4 text-center text-xs">
                  <div><p className="text-slate-500">Present</p><p className="font-mono text-lg font-semibold text-emerald-700">{detailData.metrics.present}</p></div>
                  <div><p className="text-slate-500">Absent</p><p className="font-mono text-lg font-semibold text-rose-700">{detailData.metrics.totalAbsent}</p></div>
                  <div><p className="text-slate-500">Permission</p><p className="font-mono text-lg font-semibold text-sky-700">{detailData.metrics.permission}</p></div>
                  <div><p className="text-slate-500">Sick</p><p className="font-mono text-lg font-semibold text-amber-700">{detailData.metrics.sick}</p></div>
                  <div><p className="text-slate-500">Late</p><p className="font-mono text-lg font-semibold text-indigo-700">{detailData.metrics.late}</p></div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold text-slate-700 mb-2">Room Assignment History</h4>
                  <div className="space-y-2 text-xs">
                    {detailData.roomHistory.length === 0 ? (
                      <p className="text-slate-400">No room history recorded yet.</p>
                    ) : detailData.roomHistory.map((h) => (
                      <div key={h.id} className="rounded-lg border border-slate-200 p-3">
                        <p className="font-mono text-slate-800">
                          {h.from_block ? `${h.from_block} ${h.from_room} B${h.from_bed} → ` : 'Initial → '}
                          {h.to_block} {h.to_room} B{h.to_bed}
                        </p>
                        <p className="text-slate-500 mt-0.5">{h.reason} · {h.changed_at.slice(0, 10)}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h4 className="text-xs font-semibold text-slate-700 mb-2">Recent Attendance History</h4>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                    {detailData.attendance.length === 0 ? (
                      <div className="px-3 py-4 text-center text-slate-400">No attendance recorded yet.</div>
                    ) : detailData.attendance.map((a) => (
                      <div key={a.attendance_date} className="px-3 py-2 flex items-center justify-between">
                        <span className="font-mono text-slate-700">{a.attendance_date}</span>
                        <span className={a.status === 'Absent' ? 'font-bold text-rose-700' : 'text-slate-800'}>{a.status}</span>
                        <span className="text-slate-500 truncate max-w-[200px]">{a.remark || '—'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="space-y-4 text-xs">
                {svcErr && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{svcErr}</div>
                )}

                {isAdmin && String(detailData.student.status) !== 'Active' && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 space-y-2">
                    <p className="font-bold text-amber-900">Student Account Deactivated</p>
                    <p className="text-amber-800">
                      Protected portal services are restricted while inactive. Provide an authorized reason to reactivate and recalculate eligible services.
                    </p>
                    <input
                      type="text"
                      value={reactivateReason}
                      onChange={(e) => setReactivateReason(e.target.value)}
                      placeholder="Reactivation reason (required)..."
                      className="w-full rounded border border-amber-300 bg-white px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      disabled={reactivating}
                      onClick={() => handleReactivateStudent(detailStudentId)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                    >
                      {reactivating ? 'Reactivating...' : 'Reactivate Student & Recalculate Services'}
                    </button>
                  </div>
                )}

                {isAdmin && String(detailData.student.status) === 'Active' && (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Reason (mandatory when restricting or revoking a service)
                    </label>
                    <input
                      type="text"
                      value={svcReason}
                      onChange={(e) => setSvcReason(e.target.value)}
                      placeholder="e.g., Temporary disciplinary hold pending review..."
                      className="w-full rounded-lg border border-slate-300 px-3 py-2"
                    />
                  </div>
                )}

                <div className="space-y-2.5">
                  {(detailData.services || []).map((sv) => (
                    <div key={sv.service_code} className="rounded-lg border border-slate-200 p-3.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold text-slate-900">{sv.service_name}</p>
                          <p className="text-[11px] text-slate-500">{sv.description}</p>
                        </div>
                        <span className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold font-mono ${
                          sv.service_status === 'ACTIVE'
                            ? 'bg-emerald-100 text-emerald-800'
                            : sv.service_status === 'PENDING'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-100 text-rose-800'
                        }`}>
                          {sv.service_status}
                        </span>
                      </div>
                      {sv.restriction_reason && sv.service_status !== 'ACTIVE' && (
                        <p className="text-[11px] text-rose-700">Reason: {sv.restriction_reason}</p>
                      )}
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-[10px] text-slate-400 font-mono">
                          Updated {sv.updated_at?.slice(0, 16).replace('T', ' ')} {sv.updated_by_login_id ? `by ${sv.updated_by_login_id}` : ''}
                        </span>
                        {isAdmin && String(detailData.student.status) === 'Active' && (
                          <div className="flex gap-1.5">
                            {sv.service_status !== 'ACTIVE' ? (
                              <button
                                type="button"
                                disabled={svcBusyCode === sv.service_code}
                                onClick={() => handleUpdateServiceStatus(detailStudentId, sv.service_code, 'ACTIVE')}
                                className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                              >
                                Restore
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={svcBusyCode === sv.service_code}
                                  onClick={() => handleUpdateServiceStatus(detailStudentId, sv.service_code, 'RESTRICTED')}
                                  className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-60 cursor-pointer"
                                >
                                  Restrict
                                </button>
                                <button
                                  type="button"
                                  disabled={svcBusyCode === sv.service_code}
                                  onClick={() => handleUpdateServiceStatus(detailStudentId, sv.service_code, 'REVOKED')}
                                  className="rounded border border-rose-300 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-60 cursor-pointer"
                                >
                                  Revoke
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Admin Reset Student Password Modal */}
      {resetStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-sm bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900">Reset Student Password</h3>
              <button type="button" onClick={() => setResetStudent(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <p className="text-xs text-slate-600 mb-3">
              {resetStudent.full_name} (<span className="font-mono">{resetStudent.student_id}</span>). Active sessions will be revoked and the student must set a new password on next sign-in.
            </p>
            {resetErr && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{resetErr}</div>}
            <form onSubmit={handleResetStudentPwd} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Temporary Password (optional, min 8 chars)</label>
                <input
                  type="password"
                  value={resetPassword}
                  onChange={(e) => setResetPassword(e.target.value)}
                  placeholder="Leave blank to use default reset password"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setResetStudent(null)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white cursor-pointer">Reset Password</button>
              </div>
            </form>
          </div>
        </div>
      )}
      {editStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900">Edit Student Record &amp; Eligibility</h3>
              <button type="button" onClick={() => setEditStudent(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <p className="text-xs font-mono text-slate-500 mb-4">{editStudent.student_id} · Entry Year: {editStudent.entry_year} E.C.</p>
            {editErr && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{editErr}</div>}
            <form onSubmit={handleEditSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Full Name</label>
                <input required value={editForm.full_name} onChange={(e) => setEditForm({ ...editForm, full_name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">College</label>
                  <input required value={editForm.college} onChange={(e) => setEditForm({ ...editForm, college: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Department</label>
                  <input required value={editForm.department} onChange={(e) => setEditForm({ ...editForm, department: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Program</label>
                  <input required value={editForm.program} onChange={(e) => setEditForm({ ...editForm, program: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Admission Status</label>
                  <select value={editForm.admission_status} onChange={(e) => setEditForm({ ...editForm, admission_status: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                    <option value="Regular">Regular</option>
                    <option value="Extension">Extension</option>
                    <option value="Summer">Summer</option>
                    <option value="Remediation">Remediation</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Account / Eligibility Status</label>
                <select value={editForm.status} onChange={(e) => setEditForm({ ...editForm, status: e.target.value as 'Active' | 'Inactive' })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                  <option value="Active">Active (Eligible)</option>
                  <option value="Inactive">Inactive (Deactivated)</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setEditStudent(null)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white cursor-pointer">Save Changes</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
