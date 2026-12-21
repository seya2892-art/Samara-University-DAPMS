import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  Clock,
  FileImage,
  Lock,
  RefreshCw,
  Send,
  ShieldAlert,
  Upload,
  XCircle,
} from 'lucide-react';
import { apiRequest, getAuthToken } from '../api.ts';
import type { AdmissionStatusItem, CatalogCollege, NotificationItem } from '../types.ts';

interface ApplicationDetail {
  application_id: number;
  application_ref: string;
  student_code: string;
  display_student_id: string;
  entry_year_ec: number;
  full_name: string;
  gender: 'Female' | 'Male';
  college: string;
  college_id: number | null;
  department: string;
  department_id: number | null;
  program: string;
  program_id: number | null;
  admission_status: string;
  ad_status_id: number | null;
  requested_block_id: number | null;
  requested_block_code: string | null;
  requested_room_id: number | null;
  requested_room_number: string | null;
  requested_bed_id: number | null;
  requested_bed_number: number | null;
  requested_bed_available: boolean;
  application_status: 'PENDING_APPROVAL' | 'CORRECTION_REQUESTED' | 'APPROVED' | 'REJECTED';
  rejection_reason: string;
  admin_notes: string;
  submitted_at: string;
  reviewed_at: string | null;
  has_document: boolean;
  services: Array<{ service_code: string; service_name: string; service_status: string; restriction_reason: string }>;
  history: Array<{
    id: number;
    action: string;
    previous_status: string | null;
    new_status: string;
    acted_role: string;
    reason: string;
    acted_at: string;
  }>;
}

interface PublicBlock {
  id: number;
  block_code: string;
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

export function PendingStudentPortal() {
  const [appData, setAppData] = useState<ApplicationDetail | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [docUrl, setDocUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [catalog, setCatalog] = useState<CatalogCollege[]>([]);
  const [adStatuses, setAdStatuses] = useState<AdmissionStatusItem[]>([]);
  const [blocks, setBlocks] = useState<PublicBlock[]>([]);
  const [dorms, setDorms] = useState<PublicDorm[]>([]);
  const [beds, setBeds] = useState<PublicBed[]>([]);

  const [form, setForm] = useState({
    fullName: '',
    gender: 'Female' as 'Female' | 'Male',
    college: '',
    college_id: '' as number | '',
    department: '',
    department_id: '' as number | '',
    program: '',
    program_id: '' as number | '',
    admission_status: 'Regular / Degree',
    ad_status_id: '' as number | '',
    block_id: '' as number | '',
    room_id: '' as number | '',
    bed_id: '' as number | '',
    idImageDataUrl: '',
    idImageFileName: '',
  });

  const load = () => {
    setLoading(true);
    setError(null);
    apiRequest<{ application: ApplicationDetail; notifications: NotificationItem[] }>('/api/student/application')
      .then((res) => {
        setAppData(res.application);
        setNotifications(res.notifications || []);
        setForm({
          fullName: res.application.full_name,
          gender: res.application.gender,
          college: res.application.college,
          college_id: res.application.college_id || '',
          department: res.application.department,
          department_id: res.application.department_id || '',
          program: res.application.program,
          program_id: res.application.program_id || '',
          admission_status: res.application.admission_status,
          ad_status_id: res.application.ad_status_id || '',
          block_id: res.application.requested_block_id || '',
          room_id: res.application.requested_room_id || '',
          bed_id: res.application.requested_bed_id || '',
          idImageDataUrl: '',
          idImageFileName: '',
        });
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load your application.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    apiRequest<{ colleges: CatalogCollege[]; admission_statuses?: AdmissionStatusItem[] }>('/api/public/catalog')
      .then((res) => {
        setCatalog(res.colleges || []);
        setAdStatuses(res.admission_statuses || []);
      })
      .catch(() => {});
  }, []);

  // Fetch uploaded ID image securely with Authorization header into a local blob URL
  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    if (!appData?.has_document) {
      setDocUrl(null);
      return;
    }
    const token = getAuthToken();
    fetch('/api/student/application/document', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (!active || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setDocUrl(objectUrl);
      })
      .catch(() => {});
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [appData?.application_id, appData?.has_document, appData?.submitted_at]);

  useEffect(() => {
    if (!editing) return;
    apiRequest<{ blocks: PublicBlock[] }>(`/api/public/registration/blocks?gender=${form.gender}`)
      .then((res) => setBlocks(res.blocks || []))
      .catch(() => setBlocks([]));
  }, [editing, form.gender]);

  useEffect(() => {
    if (!editing || !form.block_id) {
      setDorms([]);
      return;
    }
    apiRequest<{ dorms: PublicDorm[] }>(`/api/public/registration/blocks/${form.block_id}/dorms`)
      .then((res) => setDorms(res.dorms || []))
      .catch(() => setDorms([]));
  }, [editing, form.block_id]);

  useEffect(() => {
    if (!editing || !form.room_id) {
      setBeds([]);
      return;
    }
    apiRequest<{ beds: PublicBed[] }>(`/api/public/registration/dorms/${form.room_id}/beds`)
      .then((res) => setBeds(res.beds || []))
      .catch(() => setBeds([]));
  }, [editing, form.room_id]);

  const handlePhotoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 3 * 1024 * 1024) {
      setError('Please upload a PNG, JPEG, or WebP image smaller than 3 MB.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setForm((prev) => ({ ...prev, idImageDataUrl: reader.result as string, idImageFileName: file.name }));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleResubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const col = catalog.find((c) => c.id === form.college_id);
      const dept = col?.departments.find((d) => d.id === form.department_id);
      const prog = dept?.programs.find((p) => p.id === form.program_id);
      const adSt = adStatuses.find((s) => s.id === form.ad_status_id);

      const res = await apiRequest<{ ok: boolean; message: string }>('/api/student/application/resubmit', {
        method: 'PUT',
        body: JSON.stringify({
          fullName: form.fullName.trim(),
          gender: form.gender,
          college: col?.name || form.college.trim(),
          college_id: col?.id || null,
          department: dept?.name || form.department.trim(),
          department_id: dept?.id || null,
          program: prog?.name || form.program.trim(),
          program_id: prog?.id || null,
          admission_status: adSt?.name || form.admission_status,
          ad_status_id: adSt?.id || null,
          block_id: form.block_id,
          room_id: form.room_id,
          bed_id: form.bed_id,
          idImageDataUrl: form.idImageDataUrl,
          idImageFileName: form.idImageFileName,
        }),
      });
      setEditing(false);
      setFeedback(res.message);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to resubmit registration.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="h-64 rounded-xl bg-white border border-slate-200 animate-pulse" />;
  if (error && !appData) return <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">{error}</div>;
  if (!appData) return null;

  const isRejected = appData.application_status === 'REJECTED';
  const isCorrection = appData.application_status === 'CORRECTION_REQUESTED';
  const canEdit = isRejected || isCorrection;

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Student Registration Application</h2>
          <p className="text-xs text-slate-500 mt-0.5 font-mono">
            {appData.application_ref} · {appData.student_code} · Batch {appData.entry_year_ec} E.C.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`rounded-md border px-3 py-1.5 text-xs font-bold ${
              isRejected
                ? 'bg-rose-50 text-rose-800 border-rose-200'
                : isCorrection
                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                  : 'bg-sky-50 text-sky-800 border-sky-200'
            }`}
          >
            {appData.application_status}
          </span>
          <button
            type="button"
            onClick={load}
            className="rounded-lg border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-50 cursor-pointer"
            title="Refresh application status"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{feedback}</div>
      )}
      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>
      )}

      {isRejected ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 space-y-3">
          <div className="flex items-start gap-3">
            <XCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="text-sm font-bold text-rose-950">
                Your registration was not approved. Please review the Admin&apos;s feedback and correct your information before resubmitting.
              </p>
              <p className="text-xs text-rose-900">
                <strong>Rejection Reason:</strong> {appData.rejection_reason || 'No reason recorded.'}
              </p>
              <p className="text-[11px] text-rose-700 font-mono">
                Ref: {appData.application_ref} · Reviewed: {appData.reviewed_at ? appData.reviewed_at.slice(0, 19).replace('T', ' ') : '—'}
              </p>
            </div>
          </div>
          {!editing && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="rounded-lg bg-navy-900 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer"
            >
              Resubmit Registration
            </button>
          )}
        </div>
      ) : isCorrection ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 space-y-3">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="text-sm font-bold text-amber-950">Admin requested corrections to your registration.</p>
              <p className="text-xs text-amber-900"><strong>Admin Message:</strong> {appData.admin_notes}</p>
            </div>
          </div>
          {!editing && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="rounded-lg bg-navy-900 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer"
            >
              Edit &amp; Resubmit Application
            </button>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-sky-200 bg-sky-50 p-5 flex items-start gap-3">
          <Clock className="h-5 w-5 text-sky-700 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-bold text-sky-950">Waiting for Admin Approval</p>
            <p className="text-xs text-sky-900 mt-0.5">
              Your application was submitted on <span className="font-mono">{appData.submitted_at.slice(0, 19).replace('T', ' ')}</span>. Your requested bed is not reserved and Student Portal services remain restricted until an Administrator approves your registration.
            </p>
          </div>
        </div>
      )}

      {editing && canEdit && (
        <form onSubmit={handleResubmit} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 text-xs">
          <h3 className="text-sm font-bold text-slate-900">Correct &amp; Resubmit Registration</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Full Name *</label>
              <input required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Gender *</label>
              <select
                value={form.gender}
                onChange={(e) => setForm({ ...form, gender: e.target.value as 'Female' | 'Male', block_id: '', room_id: '', bed_id: '' })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="Female">Female (B1–B10)</option>
                <option value="Male">Male (B11–B25)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">College *</label>
              {catalog.length > 0 ? (
                <select
                  value={form.college_id}
                  onChange={(e) => setForm({ ...form, college_id: Number(e.target.value) || '', department_id: '', program_id: '' })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="">Select College...</option>
                  {catalog.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              ) : (
                <input required value={form.college} onChange={(e) => setForm({ ...form, college: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              )}
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Department *</label>
              <input required value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Program *</label>
              <input required value={form.program} onChange={(e) => setForm({ ...form, program: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Ad. Status *</label>
              <input required value={form.admission_status} onChange={(e) => setForm({ ...form, admission_status: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Requested Block *</label>
              <select
                required
                value={form.block_id}
                onChange={(e) => setForm({ ...form, block_id: Number(e.target.value) || '', room_id: '', bed_id: '' })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="">Select Block...</option>
                {blocks.map((b) => <option key={b.id} value={b.id}>{b.block_code} · Type {b.template_code}</option>)}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Requested Dorm *</label>
              <select
                required
                value={form.room_id}
                onChange={(e) => setForm({ ...form, room_id: Number(e.target.value) || '', bed_id: '' })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="">Select Dorm...</option>
                {dorms.map((d) => <option key={d.room_id} value={d.room_id}>{d.room_number} ({d.available_beds} open)</option>)}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Requested Bed *</label>
              <select
                required
                value={form.bed_id}
                onChange={(e) => setForm({ ...form, bed_id: Number(e.target.value) || '' })}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="">Select Bed...</option>
                {beds.map((b) => <option key={b.bed_id} value={b.bed_id}>Bed {b.bed_number} ({b.is_available ? 'Available' : 'Occupied'})</option>)}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Replace ID Image (optional)</label>
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 font-semibold text-slate-700 cursor-pointer">
                <Upload className="h-3.5 w-3.5" /> {form.idImageFileName || 'Upload PNG/JPEG/WebP'}
                <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handlePhotoUpload} className="hidden" />
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setEditing(false)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
            <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white cursor-pointer">
              <Send className="h-3.5 w-3.5" /> {saving ? 'Resubmitting...' : 'Resubmit Application'}
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">Submitted Registration Details</h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            <div><p className="text-slate-500">Full Name</p><p className="font-semibold">{appData.full_name}</p></div>
            <div><p className="text-slate-500">Student ID</p><p className="font-mono font-semibold">{appData.student_code}</p></div>
            <div><p className="text-slate-500">Batch</p><p className="font-mono font-semibold">{appData.entry_year_ec} E.C.</p></div>
            <div><p className="text-slate-500">Gender</p><p>{appData.gender}</p></div>
            <div><p className="text-slate-500">College</p><p>{appData.college}</p></div>
            <div><p className="text-slate-500">Department</p><p>{appData.department}</p></div>
            <div><p className="text-slate-500">Program</p><p>{appData.program}</p></div>
            <div><p className="text-slate-500">Ad. Status</p><p>{appData.admission_status}</p></div>
            <div>
              <p className="text-slate-500">Requested Bed (Not Reserved)</p>
              <p className="font-mono font-semibold text-slate-700">
                {appData.requested_block_code || '—'} · {appData.requested_room_number || '—'} · Bed {appData.requested_bed_number ?? '—'}
              </p>
            </div>
          </div>

          {docUrl && (
            <div className="border-t border-slate-100 pt-3">
              <p className="text-xs font-semibold text-slate-700 flex items-center gap-1.5 mb-2">
                <FileImage className="h-3.5 w-3.5" /> Uploaded Student ID Image (Private)
              </p>
              <img src={docUrl} alt="Uploaded Student ID" className="max-h-48 rounded-lg border border-slate-200 object-contain" />
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-rose-700" /> Service Access List
          </h3>
          <p className="text-[11px] text-slate-500">All services remain restricted until Admin approves your registration.</p>
          <div className="space-y-2">
            {(appData.services || []).map((svc) => (
              <div key={svc.service_code} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-slate-800 truncate">{svc.service_name}</span>
                <span className="shrink-0 inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                  <Lock className="h-2.5 w-2.5" /> {svc.service_status}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900">Application Review History</h3>
          <div className="space-y-2 text-xs">
            {(appData.history || []).map((h) => (
              <div key={h.id} className="border-l-2 border-navy-900 pl-3 py-1">
                <p className="font-semibold text-slate-900">{h.action} <span className="font-mono text-[10px] text-slate-500">({h.acted_at.slice(0, 19).replace('T', ' ')})</span></p>
                {h.reason && <p className="text-slate-600 mt-0.5">{h.reason}</p>}
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Bell className="h-4 w-4 text-navy-900" /> Notifications
          </h3>
          <div className="space-y-2 text-xs">
            {notifications.length === 0 ? (
              <p className="text-slate-500">No notifications yet.</p>
            ) : (
              notifications.map((n) => (
                <div key={n.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <p className="font-semibold text-slate-900">{n.title}</p>
                  <p className="text-slate-600 mt-0.5">{n.message}</p>
                  <p className="text-[10px] text-slate-400 font-mono mt-1">{n.created_at.slice(0, 19).replace('T', ' ')}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
