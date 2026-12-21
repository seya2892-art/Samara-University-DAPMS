import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  BedDouble,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  ScanLine,
  Upload,
  UserPlus,
  X,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import { SU_DATA, normalizeSUStudentIdClient } from '../../shared/suData.ts';
import type { AdmissionStatusItem, CatalogCollege } from '../types.ts';
import { StudentIdScanner, type ConfirmedScanData } from './StudentIdScanner.tsx';

interface PublicBlock {
  id: number;
  block_code: string;
  block_number: number;
  name: string;
  gender: 'Female' | 'Male';
  template_code: 'A' | 'B';
  total_dorms: number;
}

interface PublicDorm {
  room_id: number;
  room_number: string;
  floor_number: number;
  available_beds: number;
}

interface PublicBed {
  bed_id: number;
  bed_number: number;
  is_available: boolean;
}

interface SubmittedReceipt {
  application_ref: string;
  student_id: string;
  batch: string;
  submitted_at: string;
  application_status: string;
  message: string;
}

interface StudentSelfRegisterFormProps {
  onGoToLogin: (studentId: string) => void;
}

function previewBatch(raw: string): { valid: boolean; normalized?: string; batchLabel?: string; error?: string } | null {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase();
  if (!cleaned) return null;
  const res = normalizeSUStudentIdClient(cleaned);
  if (!res.valid) {
    return { valid: false, error: res.error };
  }
  return { valid: true, normalized: res.normalized, batchLabel: res.batchLabel };
}

export function StudentSelfRegisterForm({ onGoToLogin }: StudentSelfRegisterFormProps) {
  const [mode, setMode] = useState<'manual' | 'scan'>('manual');
  const [registrationMethod, setRegistrationMethod] = useState<'MANUAL_FORM' | 'ID_SCAN'>('MANUAL_FORM');

  const [catalog, setCatalog] = useState<CatalogCollege[]>([]);
  const [adStatuses, setAdStatuses] = useState<AdmissionStatusItem[]>([]);

  const [fullName, setFullName] = useState('');
  const [studentId, setStudentId] = useState('');
  const [gender, setGender] = useState<'Female' | 'Male'>('Female');
  const [collegeId, setCollegeId] = useState<number | ''>('');
  const [collegeText, setCollegeText] = useState('');
  const [departmentId, setDepartmentId] = useState<number | ''>('');
  const [departmentText, setDepartmentText] = useState('');
  const [programId, setProgramId] = useState<number | ''>('');
  const [programText, setProgramText] = useState<string>(SU_DATA.programs[0]);
  const [adStatusId, setAdStatusId] = useState<number | ''>('');
  const [adStatusText, setAdStatusText] = useState<string>(SU_DATA.admissionStatuses[0].name);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');

  // Accommodation request (NOT reserved until approved)
  const [blocks, setBlocks] = useState<PublicBlock[]>([]);
  const [loadingBlocks, setLoadingBlocks] = useState(false);
  const [blockId, setBlockId] = useState<number | ''>('');
  const [dorms, setDorms] = useState<PublicDorm[]>([]);
  const [loadingDorms, setLoadingDorms] = useState(false);
  const [roomId, setRoomId] = useState<number | ''>('');
  const [beds, setBeds] = useState<PublicBed[]>([]);
  const [loadingBeds, setLoadingBeds] = useState(false);
  const [bedId, setBedId] = useState<number | ''>('');

  // Optional uploaded ID image
  const [idImageDataUrl, setIdImageDataUrl] = useState('');
  const [idImageFileName, setIdImageFileName] = useState('');
  const [lowConfidenceReview, setLowConfidenceReview] = useState(false);

  // Credentials
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const [idCheckMsg, setIdCheckMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SubmittedReceipt | null>(null);

  useEffect(() => {
    apiRequest<{ colleges: CatalogCollege[]; admission_statuses?: AdmissionStatusItem[] }>('/api/public/catalog')
      .then((res) => {
        setCatalog(res.colleges || []);
        const statuses = res.admission_statuses || [];
        setAdStatuses(statuses);
        const reg = statuses.find((s) => s.code === 'REG' || s.name.toLowerCase() === 'regular');
        if (reg) {
          setAdStatusId(reg.id);
          setAdStatusText(reg.name);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setBlockId('');
    setDorms([]);
    setRoomId('');
    setBeds([]);
    setBedId('');
    setLoadingBlocks(true);
    apiRequest<{ blocks: PublicBlock[] }>(`/api/public/registration/blocks?gender=${gender}`)
      .then((res) => setBlocks(res.blocks || []))
      .catch(() => setBlocks([]))
      .finally(() => setLoadingBlocks(false));
  }, [gender]);

  useEffect(() => {
    setRoomId('');
    setBeds([]);
    setBedId('');
    if (!blockId) {
      setDorms([]);
      return;
    }
    setLoadingDorms(true);
    apiRequest<{ dorms: PublicDorm[] }>(`/api/public/registration/blocks/${blockId}/dorms`)
      .then((res) => setDorms(res.dorms || []))
      .catch(() => setDorms([]))
      .finally(() => setLoadingDorms(false));
  }, [blockId]);

  useEffect(() => {
    setBedId('');
    if (!roomId) {
      setBeds([]);
      return;
    }
    setLoadingBeds(true);
    apiRequest<{ beds: PublicBed[] }>(`/api/public/registration/dorms/${roomId}/beds`)
      .then((res) => setBeds(res.beds || []))
      .catch(() => setBeds([]))
      .finally(() => setLoadingBeds(false));
  }, [roomId]);

  const batchPreview = useMemo(() => previewBatch(studentId), [studentId]);

  useEffect(() => {
    const cleaned = studentId.replace(/\s+/g, '').toUpperCase();
    if (!cleaned || cleaned.length < 7) {
      setIdCheckMsg(null);
      return;
    }
    const timer = setTimeout(() => {
      apiRequest<{ valid: boolean; message: string }>(`/api/public/registration/check-id?student_id=${encodeURIComponent(cleaned)}`)
        .then((res) => setIdCheckMsg({ ok: res.valid, text: res.message }))
        .catch(() => setIdCheckMsg(null));
    }, 350);
    return () => clearTimeout(timer);
  }, [studentId]);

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
  const selectedCollege = useMemo(() => collegeOptions.find((c) => c.id === collegeId) || null, [collegeOptions, collegeId]);
  const departments = selectedCollege?.departments || [];
  const selectedDepartment = useMemo(() => departments.find((d) => d.id === departmentId) || null, [departments, departmentId]);
  const programs = SU_DATA.programs;

  const handleScanConfirmed = (data: ConfirmedScanData) => {
    setStudentId(data.studentId);
    if (data.fullName) setFullName(data.fullName);
    if (data.gender === 'Female' || data.gender === 'Male') setGender(data.gender);
    if (data.college) setCollegeText(data.college);
    if (data.department) setDepartmentText(data.department);
    if (data.program) setProgramText(data.program);
    if (data.admissionStatus) setAdStatusText(data.admissionStatus);
    if (data.imageDataUrl) {
      setIdImageDataUrl(data.imageDataUrl);
      setIdImageFileName(data.imageFileName || 'scanned_id.png');
    }
    setLowConfidenceReview(Boolean(data.lowConfidence));
    setRegistrationMethod('ID_SCAN');
    setMode('manual');
  };

  const handleIdUpload = (e: ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Only PNG, JPEG, or WebP images are allowed for ID card upload.');
      e.target.value = '';
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      setError('Uploaded ID image must be smaller than 3 MB.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setIdImageDataUrl(reader.result);
        setIdImageFileName(file.name);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!batchPreview?.valid) {
      setError(batchPreview?.error || 'Please enter a valid Samara University Student ID.');
      return;
    }
    if (!blockId || !roomId || !bedId) {
      setError('Please choose your requested Block, Dorm, and Bed.');
      return;
    }
    if (password.length < 8) {
      setError('Password/PIN must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Password/PIN and confirmation do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiRequest<SubmittedReceipt>('/api/public/student/register', {
        method: 'POST',
        body: JSON.stringify({
          studentId: studentId.trim(),
          fullName: fullName.trim(),
          gender,
          college: selectedCollege?.name || collegeText.trim(),
          college_id: selectedCollege && selectedCollege.id > 0 ? selectedCollege.id : null,
          department: selectedDepartment?.name || departmentText.trim(),
          department_id: selectedDepartment && selectedDepartment.id > 0 ? selectedDepartment.id : null,
          program: programText.trim() || SU_DATA.programs[0],
          program_id: null,
          admission_status: adStatuses.find((s) => s.id === adStatusId)?.name || adStatusText,
          ad_status_id: adStatusId && adStatusId > 0 ? adStatusId : null,
          block_id: blockId,
          room_id: roomId,
          bed_id: bedId,
          email: email.trim(),
          phone: phone.trim(),
          password,
          confirmPassword,
          registrationMethod,
          idImageDataUrl,
          idImageFileName,
        }),
      });
      setReceipt(res);
      setPassword('');
      setConfirmPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit registration.');
    } finally {
      setLoading(false);
    }
  };

  if (receipt) {
    return (
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-5 space-y-4">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="h-6 w-6 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-bold text-emerald-950">{receipt.message}</h3>
            <p className="text-xs text-emerald-800 mt-1">
              The University Administration will review your submitted details and accommodation request. Your requested bed is not reserved until approved.
            </p>
          </div>
        </div>
        <div className="bg-white border border-emerald-200 rounded-lg p-3.5 grid grid-cols-2 gap-3 text-xs">
          <div><p className="text-slate-500">Application Reference</p><p className="font-mono font-bold text-navy-900">{receipt.application_ref}</p></div>
          <div><p className="text-slate-500">Status</p><p className="font-bold text-amber-700">Pending Approval</p></div>
          <div><p className="text-slate-500">Student ID</p><p className="font-mono font-semibold">{receipt.student_id}</p></div>
          <div><p className="text-slate-500">Batch</p><p className="font-mono font-semibold">{receipt.batch}</p></div>
          <div className="col-span-2"><p className="text-slate-500">Submitted Date</p><p className="font-mono text-slate-800">{receipt.submitted_at.slice(0, 19).replace('T', ' ')}</p></div>
        </div>
        <button
          type="button"
          onClick={() => onGoToLogin(receipt.student_id)}
          className="w-full rounded-lg bg-navy-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer"
        >
          Sign In to Track Application Status
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-100 p-1 text-xs">
        <button
          type="button"
          onClick={() => setMode('scan')}
          className={`flex items-center justify-center gap-1.5 rounded-md py-2 font-semibold cursor-pointer ${
            mode === 'scan' ? 'bg-white text-navy-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <ScanLine className="h-3.5 w-3.5" /> Scan ID Card
        </button>
        <button
          type="button"
          onClick={() => setMode('manual')}
          className={`flex items-center justify-center gap-1.5 rounded-md py-2 font-semibold cursor-pointer ${
            mode === 'manual' ? 'bg-white text-navy-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <UserPlus className="h-3.5 w-3.5" /> Manual Entry
        </button>
      </div>

      {mode === 'scan' ? (
        <StudentIdScanner
          inline
          activeBatchOnly
          captureImage
          onConfirm={handleScanConfirmed}
          onClose={() => setMode('manual')}
        />
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          {lowConfidenceReview && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
              <span>Some fields were extracted with lower OCR confidence. Please carefully verify and edit every field before submitting.</span>
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-rose-800">
              {error}
            </div>
          )}

          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/50 p-3.5">
            <p className="font-bold text-slate-900">1. Student Information (2014–2019 E.C. only)</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Full Name *</label>
                <input
                  required
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Enter your full name"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Student ID *</label>
                <input
                  required
                  type="text"
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value)}
                  placeholder="SU1901277 or 1901277"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm uppercase"
                />
                {idCheckMsg ? (
                  <p className={`mt-1 text-[11px] font-medium ${idCheckMsg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {idCheckMsg.text}
                  </p>
                ) : batchPreview && !batchPreview.valid ? (
                  <p className="mt-1 text-[11px] font-medium text-rose-700">{batchPreview.error}</p>
                ) : null}
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Batch (Auto-extracted)</label>
                <input
                  readOnly
                  value={batchPreview?.valid ? `${batchPreview.batchLabel} (${batchPreview.normalized})` : '—'}
                  className="w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 font-mono text-sm text-slate-700"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Gender *</label>
                <select
                  value={gender}
                  onChange={(e) => setGender(e.target.value as 'Female' | 'Male')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="Female">Female (Blocks B1–B10)</option>
                  <option value="Male">Male (Blocks B11–B25)</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Ad. Status *</label>
                {adStatuses.length > 0 ? (
                  <select
                    required
                    value={adStatusId}
                    onChange={(e) => {
                      const id = Number(e.target.value);
                      setAdStatusId(id);
                      const found = adStatuses.find((s) => s.id === id);
                      if (found) setAdStatusText(found.name);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                  >
                    {adStatuses.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                ) : (
                  <select
                    required
                    value={adStatusText}
                    onChange={(e) => setAdStatusText(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                  >
                    {SU_DATA.admissionStatuses.map((s) => (
                      <option key={s.code} value={s.name}>{s.name}</option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">College *</label>
                <select
                  required
                  value={collegeId}
                  onChange={(e) => {
                    const nextId = Number(e.target.value) || '';
                    setCollegeId(nextId);
                    const found = collegeOptions.find((c) => c.id === nextId);
                    setCollegeText(found?.name || '');
                    setDepartmentId('');
                    setDepartmentText('');
                    setProgramId('');
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="">Select College...</option>
                  {collegeOptions.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Department *</label>
                {!collegeId ? (
                  <select
                    disabled
                    value=""
                    className="w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-slate-400"
                  >
                    <option value="">Select College first...</option>
                  </select>
                ) : departments.length > 0 ? (
                  <select
                    required
                    value={departmentId}
                    onChange={(e) => {
                      const nextDeptId = Number(e.target.value) || '';
                      setDepartmentId(nextDeptId);
                      const found = departments.find((d) => d.id === nextDeptId);
                      setDepartmentText(found?.name || '');
                      setProgramId('');
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                  >
                    <option value="">Select Department...</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                ) : (
                  <div className="space-y-1">
                    <input
                      required
                      type="text"
                      value={departmentText}
                      onChange={(e) => setDepartmentText(e.target.value)}
                      placeholder="Enter your department name"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                    />
                    <p className="text-[10px] text-amber-700">
                      No preset departments configured for this college yet. Enter your official department name.
                    </p>
                  </div>
                )}
              </div>

              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Program *</label>
                <select
                  required
                  value={programText}
                  onChange={(e) => setProgramText(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="">Select Program...</option>
                  {programs.map((prog) => (
                    <option key={prog} value={prog}>{prog}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Email (optional)</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="student@su.edu.et"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Phone (optional)</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+251..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                />
              </div>
            </div>
          </div>

          <div className="space-y-3 rounded-lg border border-sky-200 bg-sky-50/50 p-3.5">
            <div className="flex items-center gap-2">
              <BedDouble className="h-4 w-4 text-sky-700" />
              <p className="font-bold text-slate-900">2. Requested Accommodation Preference</p>
            </div>
            <p className="text-[11px] text-sky-900 leading-relaxed">
              Your requested accommodation will be checked by the University Administration. Your bed is not reserved until your registration is approved.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Block *</label>
                <select
                  required
                  disabled={loadingBlocks}
                  value={blockId}
                  onChange={(e) => setBlockId(Number(e.target.value) || '')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 disabled:bg-slate-100"
                >
                  <option value="">{loadingBlocks ? 'Loading blocks...' : 'Select Block...'}</option>
                  {blocks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.block_code} · Type {b.template_code} ({b.total_dorms} dorms)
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
                  onChange={(e) => setRoomId(Number(e.target.value) || '')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 disabled:bg-slate-100"
                >
                  <option value="">{loadingDorms ? 'Loading dorms...' : !blockId ? 'Select Block first' : 'Select Dorm...'}</option>
                  {dorms.map((d) => (
                    <option key={d.room_id} value={d.room_id}>
                      {d.room_number} (Floor {d.floor_number} · {d.available_beds} open)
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
                  onChange={(e) => setBedId(Number(e.target.value) || '')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 disabled:bg-slate-100"
                >
                  <option value="">{loadingBeds ? 'Loading beds...' : !roomId ? 'Select Dorm first' : 'Select Bed...'}</option>
                  {beds.map((b) => (
                    <option key={b.bed_id} value={b.bed_id}>
                      Bed {b.bed_number} ({b.is_available ? 'Available' : 'Occupied'})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3.5">
            <label className="block font-semibold text-slate-700">Student ID Image (optional, private to Admin reviewers · max 3 MB)</label>
            <div className="flex flex-wrap items-center gap-2.5">
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
                <Upload className="h-3.5 w-3.5" /> {idImageFileName ? 'Replace ID Image' : 'Upload ID Image'}
                <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleIdUpload} className="hidden" />
              </label>
              {idImageFileName && (
                <span className="inline-flex items-center gap-1.5 text-slate-600">
                  <span className="truncate max-w-[180px]">{idImageFileName}</span>
                  <button
                    type="button"
                    onClick={() => { setIdImageDataUrl(''); setIdImageFileName(''); }}
                    className="text-rose-600 hover:text-rose-800 cursor-pointer"
                    aria-label="Remove ID image"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </span>
              )}
            </div>
          </div>

          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/50 p-3.5">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-navy-900" />
              <p className="font-bold text-slate-900">3. Create Password / PIN</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Password / PIN (min 8 chars) *</label>
                <div className="relative">
                  <input
                    required
                    minLength={8}
                    type={showPwd ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 pr-9 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPwd((v) => !v)}
                    className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label="Toggle password visibility"
                  >
                    {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Confirm Password / PIN *</label>
                <div className="relative">
                  <input
                    required
                    minLength={8}
                    type={showConfirm ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 pr-9 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm((v) => !v)}
                    className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                    aria-label="Toggle confirm password visibility"
                  >
                    {showConfirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-navy-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-navy-800 disabled:opacity-60 cursor-pointer"
          >
            <UserPlus className="h-4 w-4" />
            {loading ? 'Submitting Registration...' : 'Submit Registration'}
          </button>
        </form>
      )}
    </div>
  );
}
