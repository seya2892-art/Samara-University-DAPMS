import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import * as XLSX from 'xlsx';
import {
  UserPlus,
  ScanLine,
  FileEdit,
  ArrowRightLeft,
  Upload,
  LayoutDashboard,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Printer,
  Copy,
  RefreshCw,
  Search,
  Download,
  BedDouble,
  Users,
  KeyRound,
  History,
  Settings,
} from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import { SU_DATA } from '../../shared/suData.ts';
import type { AdmissionStatusItem, CatalogCollege } from '../types.ts';
import { StudentIdScanner, type ConfirmedScanData } from './StudentIdScanner.tsx';
import { SamaraCrest } from './SamaraCrest.tsx';

type SubTab = 'register' | 'transfer' | 'import' | 'dashboard';
type RegMode = 'scan' | 'manual';

interface RegBlock {
  id: number;
  block_code: string;
  block_number: number;
  name: string;
  gender: 'Female' | 'Male';
  template_code: 'A' | 'B';
  total_dorms: number;
  total_beds: number;
  occupied_beds: number;
  available_beds: number;
}

interface RegDorm {
  room_id: number;
  room_number: string;
  floor_id: number;
  floor_number: number;
  capacity: number;
  occupied_beds: number;
  available_beds: number;
  is_full: boolean;
}

interface RegBed {
  bed_id: number;
  bed_number: number;
  occupied: boolean;
  maintenance: boolean;
  available: boolean;
}

interface IdCheckState {
  valid: boolean;
  duplicate: boolean;
  code?: string;
  normalizedId?: string;
  entryYear?: number;
  batchLabel?: string;
  message: string;
}

interface ServiceAccessItem {
  service_code: string;
  service_name: string;
  description: string;
  service_status: 'ACTIVE' | 'RESTRICTED' | 'PENDING' | 'REVOKED';
  restriction_reason?: string;
}

interface ActivatedStudentSummary {
  id: number;
  student_id: string;
  normalized_student_id: string;
  entry_year: number;
  batch_label: string;
  full_name: string;
  gender: 'Female' | 'Male';
  college: string;
  department: string;
  program?: string;
  admission_status: string;
  block_code: string;
  floor_number: number;
  dorm_number: string;
  bed_number: number;
  status: string;
  activation_method: string;
  registered_at: string;
  activation_token: string;
  activation_expires_at: string;
  services?: ServiceAccessItem[];
}

interface SimpleStudent {
  id: number;
  normalized_student_id: string;
  full_name: string;
  gender: 'Female' | 'Male';
  status: string;
  block_id: number | null;
  block_code: string | null;
  room_number: string | null;
  bed_number: number | null;
}

interface TransferLogRow {
  transfer_id: number;
  transfer_type: string;
  reason: string;
  transferred_at: string;
  normalized_student_id: string;
  full_name: string;
  prev_block_code: string | null;
  previous_dorm_number: string | null;
  previous_bed_number: number | null;
  new_block_code: string | null;
  new_dorm_number: string | null;
  new_bed_number: number | null;
  paired_student_code: string | null;
  admin_login_id: string | null;
}

interface DryRunRow {
  rowNumber: number;
  student_id_raw: string;
  normalized_student_id: string;
  entry_year: number | null;
  batch_label: string;
  full_name: string;
  gender: string;
  college: string;
  department: string;
  admission_status: string;
  block_code: string;
  room_number: string;
  bed_number: number;
  valid: boolean;
  error_codes: string[];
  errors: string[];
}

interface DryRunResult {
  import_id: number;
  fileName: string;
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  bedConflictCount: number;
  missingCount: number;
  rows: DryRunRow[];
}

interface ImportBatchSummary {
  import_id: number;
  original_file_name: string;
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  successful_rows: number;
  failed_rows: number;
  import_status: string;
  created_at: string;
  admin_login_id: string | null;
}

interface DashboardData {
  summary: {
    totalActive: number;
    totalBeds: number;
    occupiedBeds: number;
    availableBeds: number;
    pendingPasswordSetup: number;
  };
  byBatch: Array<{ entry_year: number; count: number }>;
  byGender: Array<{ gender: string; count: number }>;
  byCollege: Array<{ college: string; count: number }>;
  byDepartment: Array<{ college: string; department: string; count: number }>;
  byAdStatus: Array<{ admission_status: string; count: number }>;
  byBlock: Array<{ block_code: string; gender: string; total_beds: number; occupied: number }>;
  recentRegistrations: Array<{
    id: number;
    normalized_student_id: string;
    full_name: string;
    entry_year: number;
    gender: string;
    college: string;
    department: string;
    admission_status: string;
    activation_method: string;
    registered_at: string;
    block_code: string | null;
    room_number: string | null;
    bed_number: number | null;
    is_registered: number;
  }>;
  recentTransfers: TransferLogRow[];
  recentImports: ImportBatchSummary[];
}

interface AdminStudentRegistrationProps {
  onNavigate?: (tab: string) => void;
}

const IMPORT_FIELDS = [
  { key: 'full_name', label: 'Full Name *' },
  { key: 'student_id', label: 'Student ID *' },
  { key: 'gender', label: 'Gender *' },
  { key: 'college', label: 'College *' },
  { key: 'department', label: 'Department *' },
  { key: 'program', label: 'Program' },
  { key: 'admission_status', label: 'Ad. Status' },
  { key: 'block_code', label: 'Block *' },
  { key: 'dorm_number', label: 'Dorm Number *' },
  { key: 'bed_number', label: 'Bed Number *' },
] as const;

export function AdminStudentRegistration({ onNavigate }: AdminStudentRegistrationProps) {
  const [subTab, setSubTab] = useState<SubTab>('register');
  const [regMode, setRegMode] = useState<RegMode>('manual');
  const [activationMethod, setActivationMethod] = useState<'ID_SCAN' | 'MANUAL_FORM'>('MANUAL_FORM');

  // Academic catalog
  const [catalog, setCatalog] = useState<CatalogCollege[]>([]);
  const [adStatuses, setAdStatuses] = useState<AdmissionStatusItem[]>([]);

  // Registration form
  const [fullName, setFullName] = useState('');
  const [studentIdInput, setStudentIdInput] = useState('');
  const [idCheck, setIdCheck] = useState<IdCheckState | null>(null);
  const [checkingId, setCheckingId] = useState(false);
  const [gender, setGender] = useState<'Female' | 'Male'>('Female');
  const [collegeId, setCollegeId] = useState('');
  const [collegeText, setCollegeText] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [departmentText, setDepartmentText] = useState('');
  const [programId, setProgramId] = useState('');
  const [programText, setProgramText] = useState<string>(SU_DATA.programs[0]);
  const [adStatusId, setAdStatusId] = useState('');
  const [adStatusText, setAdStatusText] = useState<string>(SU_DATA.admissionStatuses[0].name);

  // Cascading accommodation
  const [blocks, setBlocks] = useState<RegBlock[]>([]);
  const [loadingBlocks, setLoadingBlocks] = useState(false);
  const [blockId, setBlockId] = useState('');
  const [dorms, setDorms] = useState<RegDorm[]>([]);
  const [loadingDorms, setLoadingDorms] = useState(false);
  const [roomId, setRoomId] = useState('');
  const [beds, setBeds] = useState<RegBed[]>([]);
  const [loadingBeds, setLoadingBeds] = useState(false);
  const [bedsMessage, setBedsMessage] = useState<string | null>(null);
  const [bedId, setBedId] = useState('');

  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);
  const [activatedSummary, setActivatedSummary] = useState<ActivatedStudentSummary | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Transfer / Swap state
  const [studentsList, setStudentsList] = useState<SimpleStudent[]>([]);
  const [trStudentId, setTrStudentId] = useState('');
  const [trBlocks, setTrBlocks] = useState<RegBlock[]>([]);
  const [trBlockId, setTrBlockId] = useState('');
  const [trDorms, setTrDorms] = useState<RegDorm[]>([]);
  const [trRoomId, setTrRoomId] = useState('');
  const [trBeds, setTrBeds] = useState<RegBed[]>([]);
  const [trBedId, setTrBedId] = useState('');
  const [trReason, setTrReason] = useState('');
  const [swapAId, setSwapAId] = useState('');
  const [swapBId, setSwapBId] = useState('');
  const [swapReason, setSwapReason] = useState('');
  const [trMsg, setTrMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [transferLogs, setTransferLogs] = useState<TransferLogRow[]>([]);
  const [transferSearch, setTransferSearch] = useState('');

  // Bulk import state
  const [importFileName, setImportFileName] = useState('');
  const [importHeaders, setImportHeaders] = useState<string[]>([]);
  const [importRawRows, setImportRawRows] = useState<Array<Record<string, string>>>([]);
  const [columnMap, setColumnMap] = useState<Record<string, string>>({});
  const [dryRun, setDryRun] = useState<DryRunResult | null>(null);
  const [commitResult, setCommitResult] = useState<{
    import_id: number;
    status: string;
    totalRows: number;
    succeeded: number;
    failed: number;
    outcomes: Array<{ rowNumber: number; student_id: string; status: 'SUCCESS' | 'FAILED'; message: string }>;
  } | null>(null);
  const [importBatches, setImportBatches] = useState<ImportBatchSummary[]>([]);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  // Dashboard state
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);

  const loadCatalog = () => {
    apiRequest<{ colleges: CatalogCollege[]; admission_statuses?: AdmissionStatusItem[] }>('/api/admin/catalog')
      .then((res) => {
        setCatalog(res.colleges || []);
        const activeStatuses = (res.admission_statuses || []).filter((s) => s.is_active === 1);
        setAdStatuses(activeStatuses);
        if (!adStatusId && activeStatuses.length > 0) {
          setAdStatusId(String(activeStatuses[0].id));
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadCatalog();
  }, []);

  // Load blocks strictly for selected Gender (B1–B10 Female, B11–B25 Male)
  useEffect(() => {
    setBlockId('');
    setRoomId('');
    setBedId('');
    setDorms([]);
    setBeds([]);
    setBedsMessage(null);
    setLoadingBlocks(true);
    apiRequest<{ blocks: RegBlock[] }>(`/api/admin/registration/blocks?gender=${gender}`)
      .then((res) => setBlocks(res.blocks || []))
      .catch(() => setBlocks([]))
      .finally(() => setLoadingBlocks(false));
  }, [gender]);

  // Load dorms when block changes
  useEffect(() => {
    setRoomId('');
    setBedId('');
    setBeds([]);
    setBedsMessage(null);
    if (!blockId) {
      setDorms([]);
      return;
    }
    setLoadingDorms(true);
    apiRequest<{ dorms: RegDorm[] }>(`/api/admin/registration/blocks/${blockId}/dorms`)
      .then((res) => setDorms(res.dorms || []))
      .catch(() => setDorms([]))
      .finally(() => setLoadingDorms(false));
  }, [blockId]);

  // Load beds when dorm changes
  useEffect(() => {
    setBedId('');
    setBedsMessage(null);
    if (!roomId) {
      setBeds([]);
      return;
    }
    setLoadingBeds(true);
    apiRequest<{ beds: RegBed[]; message: string | null }>(`/api/admin/registration/dorms/${roomId}/beds`)
      .then((res) => {
        setBeds(res.beds || []);
        setBedsMessage(res.message);
      })
      .catch(() => setBeds([]))
      .finally(() => setLoadingBeds(false));
  }, [roomId]);

  // Live backend Student ID check (debounced)
  useEffect(() => {
    const raw = studentIdInput.trim();
    if (!raw) {
      setIdCheck(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setCheckingId(true);
      apiRequest<IdCheckState>(`/api/admin/registration/check-id?student_id=${encodeURIComponent(raw)}`)
        .then((res) => setIdCheck(res))
        .catch(() => setIdCheck(null))
        .finally(() => setCheckingId(false));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [studentIdInput]);

  // Load tab data lazily
  const loadTransferData = () => {
    apiRequest<{ students: SimpleStudent[] }>('/api/students?status=Active')
      .then((res) => setStudentsList((res.students || []).filter((s) => s.status === 'Active')))
      .catch(() => {});
    apiRequest<{ transfers: TransferLogRow[] }>(`/api/admin/transfers?search=${encodeURIComponent(transferSearch.trim())}`)
      .then((res) => setTransferLogs(res.transfers || []))
      .catch(() => {});
  };

  const loadImportBatches = () => {
    apiRequest<{ batches: ImportBatchSummary[] }>('/api/admin/students/import/batches')
      .then((res) => setImportBatches(res.batches || []))
      .catch(() => {});
  };

  const loadDashboard = () => {
    apiRequest<DashboardData>('/api/admin/registration/dashboard')
      .then((res) => setDashboard(res))
      .catch(() => {});
  };

  useEffect(() => {
    if (subTab === 'transfer') loadTransferData();
    if (subTab === 'import') loadImportBatches();
    if (subTab === 'dashboard') loadDashboard();
  }, [subTab]);

  // Transfer cascading blocks for selected student's gender
  const selectedTransferStudent = useMemo(
    () => studentsList.find((s) => String(s.id) === trStudentId) || null,
    [studentsList, trStudentId]
  );

  useEffect(() => {
    setTrBlockId('');
    setTrRoomId('');
    setTrBedId('');
    setTrDorms([]);
    setTrBeds([]);
    if (!selectedTransferStudent) {
      setTrBlocks([]);
      return;
    }
    apiRequest<{ blocks: RegBlock[] }>(`/api/admin/registration/blocks?gender=${selectedTransferStudent.gender}`)
      .then((res) => setTrBlocks(res.blocks || []))
      .catch(() => setTrBlocks([]));
  }, [selectedTransferStudent?.id, selectedTransferStudent?.gender]);

  useEffect(() => {
    setTrRoomId('');
    setTrBedId('');
    setTrBeds([]);
    if (!trBlockId) { setTrDorms([]); return; }
    apiRequest<{ dorms: RegDorm[] }>(`/api/admin/registration/blocks/${trBlockId}/dorms`)
      .then((res) => setTrDorms(res.dorms || []))
      .catch(() => setTrDorms([]));
  }, [trBlockId]);

  useEffect(() => {
    setTrBedId('');
    if (!trRoomId) { setTrBeds([]); return; }
    apiRequest<{ beds: RegBed[] }>(`/api/admin/registration/dorms/${trRoomId}/beds`)
      .then((res) => setTrBeds(res.beds || []))
      .catch(() => setTrBeds([]));
  }, [trRoomId]);

  const hasCatalog = catalog.length > 0;
  const collegeOptions = useMemo(() => {
    if (catalog.length > 0) return catalog;
    return SU_DATA.colleges.map((c, idx) => ({
      id: -(idx + 1),
      code: c.code,
      name: c.name,
      is_active: 1,
      departments: c.departments.map((d, di) => ({
        id: -((idx + 1) * 100 + di + 1),
        college_id: -(idx + 1),
        code: '',
        name: d,
        is_active: 1,
        programs: [],
      })),
    })) as CatalogCollege[];
  }, [catalog]);
  const selectedCollege = useMemo(() => collegeOptions.find((c) => String(c.id) === collegeId) || null, [collegeOptions, collegeId]);
  const availableDepts = useMemo(() => selectedCollege?.departments || [], [selectedCollege]);
  const selectedDept = useMemo(() => availableDepts.find((d) => String(d.id) === departmentId) || null, [availableDepts, departmentId]);
  const availablePrograms = useMemo(() => selectedDept?.programs || [], [selectedDept]);
  const selectedProgram = useMemo(() => availablePrograms.find((p) => String(p.id) === programId) || null, [availablePrograms, programId]);
  const selectedBlock = useMemo(() => blocks.find((b) => String(b.id) === blockId) || null, [blocks, blockId]);
  const selectedDorm = useMemo(() => dorms.find((d) => String(d.room_id) === roomId) || null, [dorms, roomId]);
  const selectedBed = useMemo(() => beds.find((b) => String(b.bed_id) === bedId) || null, [beds, bedId]);
  const selectedAdStatus = useMemo(() => adStatuses.find((s) => String(s.id) === adStatusId) || null, [adStatuses, adStatusId]);

  const handleScanConfirm = (data: ConfirmedScanData) => {
    setActivationMethod('ID_SCAN');
    if (data.studentId) setStudentIdInput(data.studentId);
    if (data.fullName) setFullName(data.fullName);
    if (data.gender === 'Female' || data.gender === 'Male') setGender(data.gender);
    if (data.college) {
      const matchedCol = catalog.find((c) => c.name.toLowerCase() === data.college!.toLowerCase() || c.code.toLowerCase() === data.college!.toLowerCase());
      if (matchedCol) {
        setCollegeId(String(matchedCol.id));
        if (data.department) {
          const matchedDept = matchedCol.departments.find((d) => d.name.toLowerCase() === data.department!.toLowerCase());
          if (matchedDept) setDepartmentId(String(matchedDept.id));
        }
      } else {
        setCollegeText(data.college);
      }
    }
    if (data.department && !hasCatalog) setDepartmentText(data.department);
    if (data.admissionStatus) {
      const matchedSt = adStatuses.find((s) => s.name.toLowerCase().includes(data.admissionStatus!.toLowerCase()));
      if (matchedSt) setAdStatusId(String(matchedSt.id));
    }
    setRegMode('manual');
  };

  const resetForm = () => {
    setFullName('');
    setStudentIdInput('');
    setIdCheck(null);
    setCollegeId('');
    setCollegeText('');
    setDepartmentId('');
    setDepartmentText('');
    setProgramId('');
    setProgramText('');
    setBlockId('');
    setRoomId('');
    setBedId('');
    setActivationMethod('MANUAL_FORM');
    setRegError(null);
    setActivatedSummary(null);
    setCopiedToken(false);
  };

  const handleOpenConfirm = (e: FormEvent) => {
    e.preventDefault();
    setRegError(null);
    if (!fullName.trim() || fullName.trim().length < 2) {
      setRegError('Full Name is required (at least 2 characters).');
      return;
    }
    if (!idCheck || !idCheck.valid) {
      setRegError(idCheck?.message || 'Please enter a valid Samara University Student ID.');
      return;
    }
    if (!collegeId) {
      setRegError('Please select a College.');
      return;
    }
    if (availableDepts.length > 0 && !departmentId) {
      setRegError('Please select a Department.');
      return;
    }
    if (availableDepts.length === 0 && !departmentText.trim()) {
      setRegError('Please enter a Department name for the selected College.');
      return;
    }
    if (!adStatusId && !adStatusText) {
      setRegError('Please select an Admission Status.');
      return;
    }
    if (!blockId || !roomId || !bedId) {
      setRegError('Please select a Block, Dorm, and available Bed.');
      return;
    }
    setShowConfirmModal(true);
  };

  const handleSaveAndActivate = async () => {
    setSubmitting(true);
    setRegError(null);
    try {
      const numericColId = Number(collegeId);
      const numericDeptId = Number(departmentId);
      const numericAdStatusId = Number(adStatusId);
      const res = await apiRequest<{ ok: boolean; message: string; student: ActivatedStudentSummary }>(
        '/api/admin/students/register',
        {
          method: 'POST',
          body: JSON.stringify({
            full_name: fullName.trim(),
            student_id: studentIdInput.trim(),
            gender,
            college_id: numericColId > 0 ? numericColId : undefined,
            department_id: availableDepts.length > 0 && numericDeptId > 0 ? numericDeptId : undefined,
            program_id: undefined,
            college: selectedCollege?.name || collegeText.trim(),
            department: availableDepts.length > 0 ? selectedDept?.name : departmentText.trim(),
            program: programText.trim() || SU_DATA.programs[0],
            ad_status_id: numericAdStatusId > 0 ? numericAdStatusId : undefined,
            admission_status: selectedAdStatus?.name || adStatusText,
            block_id: Number(blockId),
            room_id: Number(roomId),
            bed_id: Number(bedId),
            activation_method: activationMethod,
          }),
        }
      );
      setShowConfirmModal(false);
      setActivatedSummary(res.student);
      // Reload bed availability so UI stays accurate
      apiRequest<{ beds: RegBed[]; message: string | null }>(`/api/admin/registration/dorms/${roomId}/beds`)
        .then((b) => { setBeds(b.beds || []); setBedsMessage(b.message); })
        .catch(() => {});
    } catch (err) {
      setShowConfirmModal(false);
      setRegError(err instanceof Error ? err.message : 'Failed to register student.');
    } finally {
      setSubmitting(false);
    }
  };

  // Transfer submit
  const handleTransfer = async (e: FormEvent) => {
    e.preventDefault();
    setTrMsg(null);
    if (!trStudentId || !trBedId) {
      setTrMsg({ type: 'err', text: 'Select a student and an available destination bed.' });
      return;
    }
    try {
      const res = await apiRequest<{ transfer: { student_id: string; from: string; to: string } }>(
        `/api/admin/students/${trStudentId}/transfer`,
        { method: 'POST', body: JSON.stringify({ bed_id: Number(trBedId), reason: trReason.trim() }) }
      );
      setTrMsg({ type: 'ok', text: `Transferred ${res.transfer.student_id}: ${res.transfer.from} → ${res.transfer.to}` });
      setTrBlockId('');
      setTrRoomId('');
      setTrBedId('');
      setTrReason('');
      loadTransferData();
    } catch (err) {
      setTrMsg({ type: 'err', text: err instanceof Error ? err.message : 'Transfer failed.' });
    }
  };

  // Atomic Bed Swap submit
  const handleSwap = async (e: FormEvent) => {
    e.preventDefault();
    setTrMsg(null);
    if (!swapAId || !swapBId || swapAId === swapBId) {
      setTrMsg({ type: 'err', text: 'Select two different active students to swap accommodations.' });
      return;
    }
    try {
      const res = await apiRequest<{ swap: { studentA: { id: string; newLocation: string }; studentB: { id: string; newLocation: string } } }>(
        '/api/admin/students/swap',
        { method: 'POST', body: JSON.stringify({ studentAId: Number(swapAId), studentBId: Number(swapBId), reason: swapReason.trim() }) }
      );
      setTrMsg({
        type: 'ok',
        text: `Swapped atomically: ${res.swap.studentA.id} → ${res.swap.studentA.newLocation} | ${res.swap.studentB.id} → ${res.swap.studentB.newLocation}`,
      });
      setSwapAId('');
      setSwapBId('');
      setSwapReason('');
      loadTransferData();
    } catch (err) {
      setTrMsg({ type: 'err', text: err instanceof Error ? err.message : 'Swap failed and was rolled back.' });
    }
  };

  // Bulk Import Step 1: Parse uploaded CSV / Excel client-side for column mapping & preview
  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportErr(null);
    setDryRun(null);
    setCommitResult(null);
    if (file.size > 5 * 1024 * 1024) {
      setImportErr('File exceeds maximum allowed size (5 MB).');
      e.target.value = '';
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const firstSheet = wb.Sheets[wb.SheetNames[0]];
      const matrix = XLSX.utils.sheet_to_json<string[]>(firstSheet, { header: 1, defval: '' });
      if (matrix.length < 2) {
        setImportErr('Uploaded file must include a header row and at least one student row.');
        e.target.value = '';
        return;
      }
      const headers = matrix[0].map((h) => String(h || '').trim());
      const rows: Array<Record<string, string>> = [];
      for (let i = 1; i < matrix.length; i++) {
        const line = matrix[i];
        if (!line.some((c) => String(c || '').trim().length > 0)) continue;
        const obj: Record<string, string> = {};
        headers.forEach((h, idx) => { obj[h] = String(line[idx] ?? '').trim(); });
        rows.push(obj);
      }
      setImportFileName(file.name);
      setImportHeaders(headers);
      setImportRawRows(rows);

      // Auto-guess column mapping
      const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
      const guesses: Record<string, string[]> = {
        full_name: ['fullname', 'name', 'studentname'],
        student_id: ['studentid', 'id', 'idnumber', 'suid'],
        gender: ['gender', 'sex'],
        college: ['college', 'faculty'],
        department: ['department', 'dept'],
        program: ['program', 'degree', 'programme', 'track'],
        admission_status: ['adstatus', 'admissionstatus', 'programtype', 'status'],
        block_code: ['block', 'blockcode', 'dormblock'],
        dorm_number: ['dormnumber', 'dorm', 'roomnumber', 'room', 'dormitory'],
        bed_number: ['bednumber', 'bed', 'bedno'],
      };
      const autoMap: Record<string, string> = {};
      for (const f of IMPORT_FIELDS) {
        const aliases = guesses[f.key] || [];
        const match = headers.find((h) => aliases.includes(norm(h)));
        if (match) autoMap[f.key] = match;
      }
      setColumnMap(autoMap);
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Unable to parse uploaded spreadsheet.');
    } finally {
      e.target.value = '';
    }
  };

  const buildMappedPayloadRows = () =>
    importRawRows.map((row, idx) => ({
      rowNumber: idx + 2,
      full_name: row[columnMap.full_name || ''] || '',
      student_id: row[columnMap.student_id || ''] || '',
      gender: row[columnMap.gender || ''] || '',
      college: row[columnMap.college || ''] || '',
      department: row[columnMap.department || ''] || '',
      program: row[columnMap.program || ''] || '',
      admission_status: row[columnMap.admission_status || ''] || '',
      block_code: row[columnMap.block_code || ''] || '',
      dorm_number: row[columnMap.dorm_number || ''] || '',
      bed_number: row[columnMap.bed_number || ''] || '',
    }));

  const runDryRun = async () => {
    setImportErr(null);
    setCommitResult(null);
    setImportBusy(true);
    try {
      const res = await apiRequest<DryRunResult>('/api/admin/students/import/dry-run', {
        method: 'POST',
        body: JSON.stringify({ fileName: importFileName || 'upload.xlsx', rows: buildMappedPayloadRows() }),
      });
      setDryRun(res);
      loadImportBatches();
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Dry-run validation failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const commitValidImport = async () => {
    if (!dryRun) return;
    setImportErr(null);
    setImportBusy(true);
    try {
      const res = await apiRequest<{
        import_id: number;
        status: string;
        totalRows: number;
        succeeded: number;
        failed: number;
        outcomes: Array<{ rowNumber: number; student_id: string; status: 'SUCCESS' | 'FAILED'; message: string }>;
      }>('/api/admin/students/import/commit', {
        method: 'POST',
        body: JSON.stringify({
          import_id: dryRun.import_id,
          fileName: dryRun.fileName,
          rows: buildMappedPayloadRows(),
        }),
      });
      setCommitResult(res);
      loadImportBatches();
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Commit failed.');
    } finally {
      setImportBusy(false);
    }
  };

  const swapA = useMemo(() => studentsList.find((s) => String(s.id) === swapAId) || null, [studentsList, swapAId]);
  const swapB = useMemo(() => studentsList.find((s) => String(s.id) === swapBId) || null, [studentsList, swapBId]);

  const copyToken = async (tok: string) => {
    try {
      await navigator.clipboard.writeText(tok);
      setCopiedToken(true);
      window.setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      // clipboard blocked
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-2xl bg-gradient-to-r from-[#0f2140] via-[#133262] to-[#0891b2] p-6 text-white flex flex-wrap items-center justify-between gap-4 no-print">
        <div className="flex items-center gap-3.5">
          <div className="rounded-xl bg-white/15 p-2.5">
            <UserPlus className="h-6 w-6 text-cyan-200" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">Register &amp; Activate Students</h1>
            <p className="text-xs text-sky-100 mt-0.5">
              Admin-only immediate activation · Atomic bed allocation · Active campus batches: <span className="font-mono font-bold text-white">2014–2019 E.C.</span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {([
            { id: 'register', label: 'Register & Activate', icon: UserPlus },
            { id: 'transfer', label: 'Transfer / Swap', icon: ArrowRightLeft },
            { id: 'import', label: 'Bulk Import', icon: Upload },
            { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
          ] as const).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  subTab === t.id ? 'bg-white text-[#0f2140]' : 'bg-white/10 text-white hover:bg-white/20'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* =========================================================
          TAB 1: REGISTER & ACTIVATE STUDENT
      ========================================================= */}
      {subTab === 'register' && (
        <div className="space-y-5">
          {activatedSummary ? (
            <div className="bg-white border-2 border-emerald-300 rounded-2xl p-6 space-y-5">
              <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div className="flex items-center gap-3">
                  <SamaraCrest className="h-10 w-10 shrink-0" />
                  <div>
                    <p className="inline-flex items-center gap-1.5 text-sm font-bold text-emerald-700">
                      <CheckCircle2 className="h-5 w-5" />
                      Student Successfully Registered and Activated
                    </p>
                    <p className="text-xs text-slate-500">Samara University Dormitory Attendance &amp; Property Management System (DAPMS)</p>
                  </div>
                </div>
                <span className="rounded-lg bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-800 font-mono">ACTIVE</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                {[
                  ['Full Name', activatedSummary.full_name],
                  ['Student ID', activatedSummary.normalized_student_id],
                  ['Batch', activatedSummary.batch_label],
                  ['Gender', activatedSummary.gender],
                  ['College', activatedSummary.college],
                  ['Department', activatedSummary.department],
                  ['Program', activatedSummary.program || 'BSc/BA Degree'],
                  ['Ad. Status', activatedSummary.admission_status],
                  ['Block / Floor', `${activatedSummary.block_code} · Floor ${activatedSummary.floor_number}`],
                  ['Dorm / Bed', `${activatedSummary.dorm_number} · Bed ${activatedSummary.bed_number}`],
                  ['Registration Date', activatedSummary.registered_at],
                  ['Activation Method', activatedSummary.activation_method === 'ID_SCAN' ? 'ID Scan Registration' : 'Manual Form'],
                  ['Nightly Attendance', 'Immediately Eligible'],
                ].map(([label, val]) => (
                  <div key={label} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-[11px] text-slate-500">{label}</p>
                    <p className="font-semibold text-slate-900 mt-0.5 break-words">{val}</p>
                  </div>
                ))}
              </div>

              {activatedSummary.services && activatedSummary.services.length > 0 && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-[#0f2140]">
                      Your Service Access List ({activatedSummary.services.filter((s) => s.service_status === 'ACTIVE').length} of {activatedSummary.services.length} ACTIVE)
                    </p>
                    <span className="text-[11px] text-slate-500">Persisted in database</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {activatedSummary.services.map((svc) => (
                      <div key={svc.service_code} className="rounded-lg border border-emerald-200 bg-white px-3 py-2 flex items-start justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-slate-900">{svc.service_name}</p>
                          <p className="text-[10px] text-slate-500 leading-snug">{svc.description}</p>
                        </div>
                        <span className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold font-mono ${
                          svc.service_status === 'ACTIVE'
                            ? 'bg-emerald-100 text-emerald-800'
                            : svc.service_status === 'PENDING'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-100 text-rose-800'
                        }`}>
                          {svc.service_status}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2 no-print">
                <p className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-900">
                  <KeyRound className="h-4 w-4" />
                  Single-Use Student Portal Password Setup Token (Shown Once)
                </p>
                <p className="text-[11px] text-amber-800">
                  No shared default password was assigned. Provide this one-time token directly to the student so they can set their own password on the Student Portal sign-in screen (expires {new Date(activatedSummary.activation_expires_at).toLocaleString()}).
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <code className="flex-1 min-w-[200px] rounded-lg border border-amber-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 select-all">
                    {activatedSummary.activation_token}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyToken(activatedSummary.activation_token)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-700 cursor-pointer"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedToken ? 'Copied' : 'Copy Token'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-2.5 pt-2 no-print">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Printer className="h-4 w-4" />
                  Print Registration Summary
                </button>
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate('students')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#1d4ed8] px-4 py-2 text-xs font-semibold text-[#1d4ed8] hover:bg-blue-50 cursor-pointer"
                  >
                    <Users className="h-4 w-4" />
                    View Student Profile
                  </button>
                )}
                <button
                  type="button"
                  onClick={resetForm}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f2140] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e3a5f] cursor-pointer"
                >
                  <UserPlus className="h-4 w-4" />
                  Register Another Student
                </button>
              </div>
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
              {/* Mode Selector */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-base font-bold text-[#0f2140]">Choose Registration Mode</h2>
                  <p className="text-xs text-slate-500">Switching modes preserves your valid entered form fields.</p>
                </div>
                <div className="inline-flex rounded-xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setRegMode('scan')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer transition-colors ${
                      regMode === 'scan' ? 'bg-[#0f2140] text-white' : 'text-slate-700 hover:text-slate-900'
                    }`}
                  >
                    <ScanLine className="h-3.5 w-3.5" />
                    Mode A: ID Scan Registration
                  </button>
                  <button
                    type="button"
                    onClick={() => setRegMode('manual')}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold cursor-pointer transition-colors ${
                      regMode === 'manual' ? 'bg-[#0f2140] text-white' : 'text-slate-700 hover:text-slate-900'
                    }`}
                  >
                    <FileEdit className="h-3.5 w-3.5" />
                    Mode B: Full Manual Registration
                  </button>
                </div>
              </div>

              {regError && (
                <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{regError}</span>
                </div>
              )}

              {regMode === 'scan' && (
                <StudentIdScanner
                  inline
                  activeBatchOnly
                  onConfirm={handleScanConfirm}
                  onClose={() => setRegMode('manual')}
                />
              )}

              {/* Registration Form (visible in Manual mode, also kept populated after Scan confirm) */}
              <form onSubmit={handleOpenConfirm} className="space-y-6">
                {/* Section A: Student Information */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-slate-900">A. Student Information</h3>
                    {activationMethod === 'ID_SCAN' && (
                      <span className="rounded-lg bg-cyan-50 border border-cyan-200 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-800">
                        Populated from ID Scan — Review carefully
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Full Name *</label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder="Student full name"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                      />
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Student ID (2014–2019 E.C.) *</label>
                      <input
                        type="text"
                        required
                        value={studentIdInput}
                        onChange={(e) => setStudentIdInput(e.target.value)}
                        placeholder="e.g. SU1901277 or 1901277"
                        className={`w-full rounded-lg border px-3 py-2 font-mono text-sm uppercase focus:outline-none focus:ring-2 ${
                          idCheck
                            ? idCheck.valid
                              ? 'border-emerald-400 focus:ring-emerald-100'
                              : 'border-rose-400 focus:ring-rose-100'
                            : 'border-slate-300 focus:border-[#1d4ed8] focus:ring-blue-100'
                        }`}
                      />
                      {checkingId && <p className="mt-1 text-[11px] text-slate-500">Checking registry...</p>}
                      {!checkingId && idCheck && (
                        <p className={`mt-1 text-[11px] font-medium ${idCheck.valid ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {idCheck.message}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Batch (Auto-extracted, Read-only)</label>
                      <div className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono font-bold text-[#0f2140]">
                        {idCheck?.batchLabel ? idCheck.batchLabel : 'Enter valid Student ID'}
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Gender *</label>
                      <select
                        required
                        value={gender}
                        onChange={(e) => setGender(e.target.value as 'Female' | 'Male')}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none"
                      >
                        <option value="Female">Female (Blocks B1–B10)</option>
                        <option value="Male">Male (Blocks B11–B25)</option>
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">College *</label>
                      <select
                        required
                        value={collegeId}
                        onChange={(e) => {
                          setCollegeId(e.target.value);
                          const found = collegeOptions.find((c) => String(c.id) === e.target.value);
                          setCollegeText(found?.name || '');
                          setDepartmentId('');
                          setDepartmentText('');
                          setProgramId('');
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none"
                      >
                        <option value="">Select College...</option>
                        {collegeOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Department *</label>
                      {!collegeId ? (
                        <select
                          disabled
                          value=""
                          className="w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-400"
                        >
                          <option value="">Select College first</option>
                        </select>
                      ) : availableDepts.length > 0 ? (
                        <select
                          required
                          value={departmentId}
                          onChange={(e) => {
                            setDepartmentId(e.target.value);
                            const found = availableDepts.find((d) => String(d.id) === e.target.value);
                            setDepartmentText(found?.name || '');
                            setProgramId('');
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none"
                        >
                          <option value="">Select Department...</option>
                          {availableDepts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                        </select>
                      ) : (
                        <div className="space-y-1">
                          <input
                            type="text"
                            required
                            value={departmentText}
                            onChange={(e) => setDepartmentText(e.target.value)}
                            placeholder="Enter department name"
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none"
                          />
                          <p className="text-[10px] text-amber-700">
                            No departments seeded for this college yet.{' '}
                            {onNavigate && (
                              <button
                                type="button"
                                onClick={() => onNavigate('settings')}
                                className="inline-flex items-center gap-0.5 font-semibold text-[#1d4ed8] hover:underline cursor-pointer"
                              >
                                <Settings className="h-2.5 w-2.5" /> Add in Settings
                              </button>
                            )}
                          </p>
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Program *</label>
                      <select
                        required
                        value={programText}
                        onChange={(e) => setProgramText(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none"
                      >
                        <option value="">Select Program...</option>
                        {SU_DATA.programs.map((prog) => <option key={prog} value={prog}>{prog}</option>)}
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Ad. Status *</label>
                      {adStatuses.length > 0 ? (
                        <select
                          required
                          value={adStatusId}
                          onChange={(e) => {
                            setAdStatusId(e.target.value);
                            const found = adStatuses.find((st) => String(st.id) === e.target.value);
                            if (found) setAdStatusText(found.name);
                          }}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none"
                        >
                          <option value="">Select Ad. Status...</option>
                          {adStatuses.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                        </select>
                      ) : (
                        <select
                          required
                          value={adStatusText}
                          onChange={(e) => setAdStatusText(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-[#1d4ed8] focus:outline-none"
                        >
                          {SU_DATA.admissionStatuses.map((st) => <option key={st.code} value={st.name}>{st.name}</option>)}
                        </select>
                      )}
                    </div>
                  </div>
                </div>

                {/* Section B: Accommodation Allocation */}
                <div className="space-y-3 pt-4 border-t border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900">B. Accommodation Allocation ({gender === 'Female' ? 'Female: B1–B10' : 'Male: B11–B25'})</h3>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Block *</label>
                      <select
                        required
                        disabled={loadingBlocks}
                        value={blockId}
                        onChange={(e) => setBlockId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100 focus:border-[#1d4ed8] focus:outline-none"
                      >
                        <option value="">{loadingBlocks ? 'Loading blocks...' : 'Select Block...'}</option>
                        {blocks.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.block_code} · Type {b.template_code} • {b.total_dorms} dorms ({b.available_beds} beds free)
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Dorm *</label>
                      <select
                        required
                        disabled={!blockId || loadingDorms}
                        value={roomId}
                        onChange={(e) => setRoomId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-400 focus:border-[#1d4ed8] focus:outline-none"
                      >
                        <option value="">{loadingDorms ? 'Loading dorms...' : blockId ? `Select Dorm (1–${selectedBlock?.total_dorms || ''})...` : 'Select Block first'}</option>
                        {dorms.map((d) => (
                          <option key={d.room_id} value={d.room_id}>
                            {d.room_number} (Floor {d.floor_number}) — {d.is_full ? 'FULL' : `${d.available_beds} of 6 available`}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Bed *</label>
                      <select
                        required
                        disabled={!roomId || loadingBeds}
                        value={bedId}
                        onChange={(e) => setBedId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100 disabled:text-slate-400 focus:border-[#1d4ed8] focus:outline-none"
                      >
                        <option value="">{loadingBeds ? 'Loading beds...' : roomId ? 'Select Available Bed...' : 'Select Dorm first'}</option>
                        {beds.map((b) => (
                          <option key={b.bed_id} value={b.bed_id} disabled={!b.available}>
                            Bed {b.bed_number} — {b.available ? 'Available' : b.maintenance ? 'Maintenance' : 'Occupied'}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Live Bed Grid */}
                  {roomId && beds.length > 0 && (
                    <div className="space-y-2 pt-1">
                      {bedsMessage && (
                        <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
                          <AlertTriangle className="h-4 w-4 shrink-0" />
                          {bedsMessage}
                        </div>
                      )}
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
                        {beds.map((b) => {
                          const selected = String(b.bed_id) === bedId;
                          return (
                            <button
                              key={b.bed_id}
                              type="button"
                              disabled={!b.available}
                              onClick={() => setBedId(String(b.bed_id))}
                              className={`rounded-xl border px-3 py-2.5 text-center text-xs transition-all ${
                                !b.available
                                  ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                                  : selected
                                    ? 'border-[#1d4ed8] bg-blue-50 text-[#0f2140] ring-2 ring-blue-200 font-bold cursor-pointer'
                                    : 'border-emerald-200 bg-emerald-50/70 text-emerald-900 hover:bg-emerald-100 cursor-pointer'
                              }`}
                            >
                              <BedDouble className="h-4 w-4 mx-auto mb-1" />
                              <p className="font-bold">Bed {b.bed_number}</p>
                              <p className="text-[10px]">{b.available ? 'Available' : b.maintenance ? 'Maintenance' : 'Occupied'}</p>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                {/* Actions */}
                <div className="flex flex-wrap justify-end gap-2.5 pt-4 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={resetForm}
                    className="rounded-xl border border-slate-300 px-5 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel / Reset
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || !idCheck?.valid}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#0f2140] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#1d4ed8] disabled:opacity-50 cursor-pointer"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Review &amp; Activate Student
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-xl p-6 space-y-4">
            <h3 className="text-base font-bold text-[#0f2140]">Confirm Immediate Student Activation</h3>
            <p className="text-xs text-slate-600">
              This will atomically create the ACTIVE student account, lock the selected bed, log the allocation, and generate a single-use initial password setup token.
            </p>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-1.5">
              <p><strong>Full Name:</strong> {fullName}</p>
              <p><strong>Normalized ID:</strong> <span className="font-mono">{idCheck?.normalizedId}</span> ({idCheck?.batchLabel})</p>
              <p><strong>Gender:</strong> {gender}</p>
              <p><strong>College / Dept:</strong> {hasCatalog ? `${selectedCollege?.name} / ${selectedDept?.name}` : `${collegeText} / ${departmentText}`}</p>
              <p><strong>Ad. Status:</strong> {selectedAdStatus?.name}</p>
              <p><strong>Accommodation:</strong> {selectedBlock?.block_code} · {selectedDorm?.room_number} · Bed {selectedBed?.bed_number}</p>
              <p><strong>Method:</strong> {activationMethod === 'ID_SCAN' ? 'ID Scan Registration' : 'Manual Form'}</p>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setShowConfirmModal(false)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Back to Edit
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleSaveAndActivate}
                className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
              >
                {submitting ? 'Saving Transaction...' : 'Save & Activate Student'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================
          TAB 2: TRANSFER & ATOMIC BED SWAP
      ========================================================= */}
      {subTab === 'transfer' && (
        <div className="space-y-5">
          {trMsg && (
            <div role="alert" className={`rounded-xl border px-4 py-3 text-xs font-medium ${trMsg.type === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
              {trMsg.text}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Single Student Transfer */}
            <form onSubmit={handleTransfer} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 text-xs">
              <h3 className="text-sm font-bold text-[#0f2140] flex items-center gap-2">
                <ArrowRightLeft className="h-4 w-4 text-[#1d4ed8]" />
                Transfer Student to Available Bed
              </h3>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Active Student *</label>
                <select required value={trStudentId} onChange={(e) => setTrStudentId(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="">Select student...</option>
                  {studentsList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.normalized_student_id} — {s.full_name} ({s.gender} · {s.block_code ? `${s.block_code} ${s.room_number} Bed ${s.bed_number}` : 'Unassigned'})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select required disabled={!trStudentId} value={trBlockId} onChange={(e) => setTrBlockId(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 disabled:bg-slate-100">
                  <option value="">Block...</option>
                  {trBlocks.map((b) => <option key={b.id} value={b.id}>{b.block_code} (Type {b.template_code})</option>)}
                </select>
                <select required disabled={!trBlockId} value={trRoomId} onChange={(e) => setTrRoomId(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 disabled:bg-slate-100">
                  <option value="">Dorm...</option>
                  {trDorms.map((d) => <option key={d.room_id} value={d.room_id}>{d.room_number} ({d.available_beds} free)</option>)}
                </select>
                <select required disabled={!trRoomId} value={trBedId} onChange={(e) => setTrBedId(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 disabled:bg-slate-100">
                  <option value="">Bed...</option>
                  {trBeds.filter((b) => b.available).map((b) => <option key={b.bed_id} value={b.bed_id}>Bed {b.bed_number} (Free)</option>)}
                </select>
              </div>
              <input value={trReason} onChange={(e) => setTrReason(e.target.value)} placeholder="Transfer reason (optional)" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <button type="submit" className="w-full rounded-xl bg-[#0f2140] px-4 py-2.5 font-semibold text-white hover:bg-[#1d4ed8] cursor-pointer">
                Execute Transfer (Preserves History)
              </button>
            </form>

            {/* Atomic Two-Student Bed Swap */}
            <form onSubmit={handleSwap} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 text-xs">
              <h3 className="text-sm font-bold text-[#0f2140] flex items-center gap-2">
                <RefreshCw className="h-4 w-4 text-cyan-600" />
                Atomic Two-Student Bed Swap
              </h3>
              <div className="grid grid-cols-1 gap-2">
                <select required value={swapAId} onChange={(e) => setSwapAId(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="">Student A...</option>
                  {studentsList.filter((s) => s.block_code).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.normalized_student_id} — {s.full_name} ({s.gender} · {s.block_code} {s.room_number} Bed {s.bed_number})
                    </option>
                  ))}
                </select>
                <select required value={swapBId} onChange={(e) => setSwapBId(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="">Student B...</option>
                  {studentsList.filter((s) => s.block_code && String(s.id) !== swapAId).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.normalized_student_id} — {s.full_name} ({s.gender} · {s.block_code} {s.room_number} Bed {s.bed_number})
                    </option>
                  ))}
                </select>
              </div>
              {swapA && swapB && (
                <div className="rounded-lg border border-cyan-200 bg-cyan-50 p-2.5 text-[11px] text-cyan-900">
                  <strong>Preview:</strong> {swapA.normalized_student_id} moves to {swapB.block_code} {swapB.room_number} Bed {swapB.bed_number} · {swapB.normalized_student_id} moves to {swapA.block_code} {swapA.room_number} Bed {swapA.bed_number}.
                </div>
              )}
              <input value={swapReason} onChange={(e) => setSwapReason(e.target.value)} placeholder="Swap reason (optional)" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <button type="submit" className="w-full rounded-xl bg-cyan-700 px-4 py-2.5 font-semibold text-white hover:bg-cyan-800 cursor-pointer">
                Swap Beds Atomically
              </button>
            </form>
          </div>

          {/* Searchable Transfer Logs */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#0f2140] inline-flex items-center gap-2">
                <History className="h-4 w-4 text-slate-500" />
                Transfer &amp; Allocation History
              </h3>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="h-3.5 w-3.5 absolute left-2.5 top-2.5 text-slate-400" />
                  <input
                    value={transferSearch}
                    onChange={(e) => setTransferSearch(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && loadTransferData()}
                    placeholder="Search ID, name, reason..."
                    className="rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
                  />
                </div>
                <button type="button" onClick={loadTransferData} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold cursor-pointer">
                  Filter
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">Type</th>
                    <th className="py-2 pr-3">Student</th>
                    <th className="py-2 pr-3">Previous</th>
                    <th className="py-2 pr-3">New</th>
                    <th className="py-2 pr-3">Reason</th>
                    <th className="py-2 pr-3">Admin</th>
                    <th className="py-2">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {transferLogs.length === 0 ? (
                    <tr><td colSpan={7} className="py-6 text-center text-slate-400">No transfer or allocation logs recorded yet.</td></tr>
                  ) : transferLogs.map((l) => (
                    <tr key={l.transfer_id}>
                      <td className="py-2 pr-3 font-mono font-bold text-[#1d4ed8]">{l.transfer_type}</td>
                      <td className="py-2 pr-3"><span className="font-mono font-semibold">{l.normalized_student_id}</span> · {l.full_name}</td>
                      <td className="py-2 pr-3 text-slate-600">{l.prev_block_code ? `${l.prev_block_code} ${l.previous_dorm_number} B${l.previous_bed_number}` : '—'}</td>
                      <td className="py-2 pr-3 font-medium text-slate-900">{l.new_block_code ? `${l.new_block_code} ${l.new_dorm_number} B${l.new_bed_number}` : 'Released'}</td>
                      <td className="py-2 pr-3 text-slate-600">{l.reason || '—'}</td>
                      <td className="py-2 pr-3 font-mono">{l.admin_login_id || '—'}</td>
                      <td className="py-2 text-slate-500 whitespace-nowrap">{new Date(l.transferred_at).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================
          TAB 3: THREE-STEP BULK CSV / EXCEL IMPORT
      ========================================================= */}
      {subTab === 'import' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
            <div>
              <h2 className="text-base font-bold text-[#0f2140]">Bulk Student Registration (CSV / Excel)</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Mandatory 3-step pipeline: <strong>Step 1 Upload &amp; Map</strong> → <strong>Step 2 Dry-Run Validation (0 records created)</strong> → <strong>Step 3 Commit Valid Rows</strong>. Batch is always extracted from Student ID (2014–2019 E.C.).
              </p>
            </div>

            {importErr && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">{importErr}</div>
            )}

            {/* Step 1 */}
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold text-slate-800">Step 1 — Upload CSV / Excel &amp; Map Columns</p>
                <label className="inline-flex items-center gap-2 rounded-lg bg-[#0f2140] px-3.5 py-2 font-semibold text-white hover:bg-[#1d4ed8] cursor-pointer">
                  <Upload className="h-3.5 w-3.5" />
                  Select .csv / .xlsx / .xls
                  <input type="file" accept=".csv,.xlsx,.xls" onChange={handleImportFile} className="hidden" />
                </label>
              </div>
              {importFileName && (
                <p className="text-slate-600">
                  Loaded: <strong>{importFileName}</strong> · <strong>{importRawRows.length}</strong> row(s) · <strong>{importHeaders.length}</strong> columns detected.
                </p>
              )}
              {importHeaders.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-2">
                  {IMPORT_FIELDS.map((f) => (
                    <div key={f.key}>
                      <label className="block font-semibold text-slate-600 mb-0.5">{f.label}</label>
                      <select
                        value={columnMap[f.key] || ''}
                        onChange={(e) => setColumnMap({ ...columnMap, [f.key]: e.target.value })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      >
                        <option value="">-- Not mapped --</option>
                        {importHeaders.map((h) => <option key={h} value={h}>{h}</option>)}
                      </select>
                    </div>
                  ))}
                </div>
              )}
              {importRawRows.length > 0 && (
                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    disabled={importBusy}
                    onClick={runDryRun}
                    className="rounded-xl bg-[#1d4ed8] px-4 py-2 font-semibold text-white hover:bg-[#1e40af] disabled:opacity-60 cursor-pointer"
                  >
                    {importBusy ? 'Validating...' : 'Step 2: Run Dry-Run Validation'}
                  </button>
                </div>
              )}
            </div>

            {/* Step 2: Dry-run results */}
            {dryRun && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-center text-xs">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3"><p className="text-slate-500">Total Rows</p><p className="text-lg font-bold text-slate-900">{dryRun.totalRows}</p></div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3"><p className="text-emerald-700">Valid</p><p className="text-lg font-bold text-emerald-800">{dryRun.validCount}</p></div>
                  <div className="rounded-xl border border-rose-200 bg-rose-50 p-3"><p className="text-rose-700">Invalid</p><p className="text-lg font-bold text-rose-800">{dryRun.invalidCount}</p></div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3"><p className="text-amber-700">Duplicates</p><p className="text-lg font-bold text-amber-800">{dryRun.duplicateCount}</p></div>
                  <div className="rounded-xl border border-cyan-200 bg-cyan-50 p-3"><p className="text-cyan-700">Bed Conflicts</p><p className="text-lg font-bold text-cyan-800">{dryRun.bedConflictCount}</p></div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={dryRun.invalidCount === 0}
                    onClick={() => downloadAuthenticatedFile(`/api/admin/students/import/batches/${dryRun.import_id}/errors.csv`, `dapms_import_${dryRun.import_id}_errors.csv`)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-40 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download Error Report CSV
                  </button>
                  <button
                    type="button"
                    disabled={importBusy || dryRun.validCount === 0 || Boolean(commitResult)}
                    onClick={commitValidImport}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {importBusy ? 'Committing...' : `Step 3: Commit ${dryRun.validCount} Valid Row(s)`}
                  </button>
                </div>

                <div className="overflow-x-auto max-h-80 border border-slate-200 rounded-xl">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-50 sticky top-0 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="p-2">Row</th>
                        <th className="p-2">Student ID</th>
                        <th className="p-2">Batch</th>
                        <th className="p-2">Full Name</th>
                        <th className="p-2">Block / Dorm / Bed</th>
                        <th className="p-2">Status / Errors</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {dryRun.rows.map((r) => (
                        <tr key={r.rowNumber} className={r.valid ? '' : 'bg-rose-50/50'}>
                          <td className="p-2 font-mono">{r.rowNumber}</td>
                          <td className="p-2 font-mono">{r.normalized_student_id || r.student_id_raw}</td>
                          <td className="p-2 font-mono">{r.batch_label || '—'}</td>
                          <td className="p-2">{r.full_name}</td>
                          <td className="p-2">{r.block_code} · {r.room_number} · B{r.bed_number || '-'}</td>
                          <td className="p-2">
                            {r.valid ? (
                              <span className="font-semibold text-emerald-700">Valid</span>
                            ) : (
                              <span className="text-rose-700 font-medium">{r.errors.join(' · ')}</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Step 3 Result */}
            {commitResult && (
              <div className={`rounded-xl border p-4 text-xs space-y-1.5 ${commitResult.status === 'COMPLETED' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                <p className="font-bold">
                  Import Batch #{commitResult.import_id} — {commitResult.status}
                </p>
                <p>
                  Successfully activated: <strong>{commitResult.succeeded}</strong> · Failed / Skipped: <strong>{commitResult.failed}</strong> · Total Rows: <strong>{commitResult.totalRows}</strong>
                </p>
              </div>
            )}
          </div>

          {/* Import History */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-[#0f2140]">Recent Bulk Import Batches</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-3">ID</th>
                    <th className="py-2 pr-3">File</th>
                    <th className="py-2 pr-3">Total / Valid / Invalid</th>
                    <th className="py-2 pr-3">Committed / Failed</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2">Errors</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {importBatches.length === 0 ? (
                    <tr><td colSpan={6} className="py-4 text-center text-slate-400">No import batches recorded yet.</td></tr>
                  ) : importBatches.map((b) => (
                    <tr key={b.import_id}>
                      <td className="py-2 pr-3 font-mono">#{b.import_id}</td>
                      <td className="py-2 pr-3 font-medium">{b.original_file_name}</td>
                      <td className="py-2 pr-3 font-mono">{b.total_rows} / {b.valid_rows} / {b.invalid_rows}</td>
                      <td className="py-2 pr-3 font-mono">{b.successful_rows} / {b.failed_rows}</td>
                      <td className="py-2 pr-3 font-mono font-bold">{b.import_status}</td>
                      <td className="py-2">
                        {(b.invalid_rows > 0 || b.failed_rows > 0) && (
                          <button
                            type="button"
                            onClick={() => downloadAuthenticatedFile(`/api/admin/students/import/batches/${b.import_id}/errors.csv`, `dapms_import_${b.import_id}_errors.csv`)}
                            className="text-[#1d4ed8] font-semibold hover:underline cursor-pointer"
                          >
                            CSV
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================
          TAB 4: REGISTRATION DASHBOARD
      ========================================================= */}
      {subTab === 'dashboard' && (
        <div className="space-y-5">
          {!dashboard ? (
            <p className="text-xs text-slate-500">Loading registration dashboard...</p>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                {[
                  ['Active Students', dashboard.summary.totalActive, 'text-[#0f2140]'],
                  ['Total Beds', dashboard.summary.totalBeds, 'text-slate-800'],
                  ['Occupied Beds', dashboard.summary.occupiedBeds, 'text-[#1d4ed8]'],
                  ['Available Beds', dashboard.summary.availableBeds, 'text-emerald-700'],
                  ['Pending Password Setup', dashboard.summary.pendingPasswordSetup, 'text-amber-700'],
                ].map(([label, val, color]) => (
                  <div key={String(label)} className="bg-white border border-slate-200 rounded-2xl p-4">
                    <p className="text-[11px] font-medium text-slate-500">{label}</p>
                    <p className={`text-2xl font-bold mt-1 font-mono ${color}`}>{val}</p>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
                  <h4 className="font-bold text-[#0f2140]">By Batch (E.C.)</h4>
                  {dashboard.byBatch.length === 0 ? <p className="text-slate-400">No active students yet.</p> : dashboard.byBatch.map((b) => (
                    <div key={b.entry_year} className="flex justify-between"><span>{b.entry_year} E.C.</span><span className="font-mono font-bold">{b.count}</span></div>
                  ))}
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
                  <h4 className="font-bold text-[#0f2140]">By Gender</h4>
                  {dashboard.byGender.length === 0 ? <p className="text-slate-400">No active students yet.</p> : dashboard.byGender.map((g) => (
                    <div key={g.gender} className="flex justify-between"><span>{g.gender}</span><span className="font-mono font-bold">{g.count}</span></div>
                  ))}
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2">
                  <h4 className="font-bold text-[#0f2140]">By Ad. Status</h4>
                  {dashboard.byAdStatus.length === 0 ? <p className="text-slate-400">No active students yet.</p> : dashboard.byAdStatus.map((a) => (
                    <div key={a.admission_status} className="flex justify-between"><span>{a.admission_status}</span><span className="font-mono font-bold">{a.count}</span></div>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-2">
                <h4 className="text-sm font-bold text-[#0f2140]">Recent Registrations</h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-3">ID</th>
                        <th className="py-2 pr-3">Name</th>
                        <th className="py-2 pr-3">Batch</th>
                        <th className="py-2 pr-3">Location</th>
                        <th className="py-2 pr-3">Method</th>
                        <th className="py-2">Portal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {dashboard.recentRegistrations.length === 0 ? (
                        <tr><td colSpan={6} className="py-4 text-center text-slate-400">No students registered yet.</td></tr>
                      ) : dashboard.recentRegistrations.map((s) => (
                        <tr key={s.id}>
                          <td className="py-2 pr-3 font-mono font-semibold">{s.normalized_student_id}</td>
                          <td className="py-2 pr-3">{s.full_name}</td>
                          <td className="py-2 pr-3 font-mono">{s.entry_year} E.C.</td>
                          <td className="py-2 pr-3">{s.block_code ? `${s.block_code} ${s.room_number} B${s.bed_number}` : 'Unassigned'}</td>
                          <td className="py-2 pr-3 font-mono">{s.activation_method}</td>
                          <td className="py-2">{s.is_registered ? <span className="text-emerald-700 font-semibold">Ready</span> : <span className="text-amber-700 font-semibold">Pending Setup</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
