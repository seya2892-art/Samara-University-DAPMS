import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  BedDouble,
  CheckCircle2,
  Eye,
  FileImage,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest, getAuthToken } from '../api.ts';

interface QueueItem {
  application_id: number;
  application_ref: string;
  student_code: string;
  display_student_id: string;
  entry_year_ec: number;
  full_name: string;
  gender: 'Female' | 'Male';
  college: string;
  department: string;
  program: string;
  admission_status: string;
  requested_block_id: number | null;
  requested_block_code: string | null;
  requested_room_id: number | null;
  requested_dorm_number: string;
  requested_bed_id: number | null;
  requested_bed_number: number | null;
  requested_bed_available: boolean;
  registration_method: string;
  application_status: 'PENDING_APPROVAL' | 'CORRECTION_REQUESTED' | 'APPROVED' | 'REJECTED';
  mismatch_detected: number;
  mismatched_fields: string;
  rejection_reason: string;
  submitted_at: string;
  reviewed_at: string | null;
  approved_at: string | null;
  has_document: boolean;
}

interface QueueCounts {
  pending: number;
  correctionRequested: number;
  approved: number;
  rejected: number;
  total: number;
}

interface AppDetail extends QueueItem {
  admin_notes: string;
  requested_floor_number: number | null;
  requested_room_number: string | null;
  reviewed_by_login_id: string | null;
  reviewed_by_name: string | null;
  available_beds_in_requested_dorm: Array<{ bed_id: number; bed_number: number }>;
  submitted_snapshot: Record<string, unknown> | null;
  official_snapshot: Record<string, unknown> | null;
  mismatched_field_list: string[];
  services: Array<{ service_code: string; service_name: string; service_status: string }>;
  history: Array<{
    id: number;
    action: string;
    previous_status: string | null;
    new_status: string;
    acted_role: string;
    acted_by_login_id: string | null;
    reason: string;
    acted_at: string;
  }>;
}

interface ApprovalSuccess {
  message: string;
  summary: {
    application_ref: string;
    full_name: string;
    student_id: string;
    batch: string;
    block_code: string;
    floor_number: number;
    room_number: string;
    bed_number: number;
    approved_at: string;
    reviewed_by: string;
  };
}

interface BlockOpt { id: number; block_code: string; template_code: string; total_dorms: number }
interface DormOpt { room_id: number; room_number: string; floor_number: number; available_beds: number }
interface BedOpt { bed_id: number; bed_number: number; is_available: boolean }

function statusBadge(status: string): string {
  switch (status) {
    case 'APPROVED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'REJECTED':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    case 'CORRECTION_REQUESTED':
      return 'bg-amber-50 text-amber-800 border-amber-300';
    default:
      return 'bg-sky-50 text-sky-800 border-sky-200';
  }
}

export function PendingStudentApprovalsTab({ onCountsChanged }: { onCountsChanged?: (totalPending: number) => void }) {
  const [items, setItems] = useState<QueueItem[]>([]);
  const [counts, setCounts] = useState<QueueCounts>({ pending: 0, correctionRequested: 0, approved: 0, rejected: 0, total: 0 });
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState('');
  const [batchFilter, setBatchFilter] = useState('');
  const [genderFilter, setGenderFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [search, setSearch] = useState('');

  // Detail / Review Modal
  const [selected, setSelected] = useState<AppDetail | null>(null);
  const [docUrl, setDocUrl] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [modalMode, setModalMode] = useState<'review' | 'confirm-approve' | 'reject' | 'correction'>('review');

  // Editable details inside Review Modal
  const [editFullName, setEditFullName] = useState('');
  const [editGender, setEditGender] = useState<'Female' | 'Male'>('Female');
  const [editCollege, setEditCollege] = useState('');
  const [editDept, setEditDept] = useState('');
  const [editProgram, setEditProgram] = useState('');
  const [editAdStatus, setEditAdStatus] = useState('');
  const [adminNotes, setAdminNotes] = useState('');

  // Accommodation override selector
  const [blocks, setBlocks] = useState<BlockOpt[]>([]);
  const [dorms, setDorms] = useState<DormOpt[]>([]);
  const [beds, setBeds] = useState<BedOpt[]>([]);
  const [targetBlockId, setTargetBlockId] = useState<number | ''>('');
  const [targetRoomId, setTargetRoomId] = useState<number | ''>('');
  const [targetBedId, setTargetBedId] = useState<number | ''>('');

  // Reject / Correction inputs
  const [rejectReason, setRejectReason] = useState('');
  const [correctionMsg, setCorrectionMsg] = useState('');

  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [approvalSuccess, setApprovalSuccess] = useState<ApprovalSuccess | null>(null);

  const loadQueue = (targetPage = page) => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams();
    params.set('page', String(targetPage));
    params.set('limit', '20');
    if (statusFilter) params.set('status', statusFilter);
    if (batchFilter) params.set('batch', batchFilter);
    if (genderFilter) params.set('gender', genderFilter);
    if (dateFilter) params.set('date', dateFilter);
    if (search.trim()) params.set('search', search.trim());

    apiRequest<{ counts: QueueCounts; total: number; requests: QueueItem[] }>(`/api/admin/registration-requests?${params.toString()}`)
      .then((res) => {
        setItems(res.requests || []);
        setCounts(res.counts);
        setTotal(res.total);
        if (onCountsChanged) onCountsChanged(res.counts.pending);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load pending student approvals.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadQueue(1);
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, batchFilter, genderFilter, dateFilter]);

  const openDetail = (id: number) => {
    setDetailLoading(true);
    setActionError(null);
    setApprovalSuccess(null);
    setModalMode('review');
    setRejectReason('');
    setCorrectionMsg('');
    setAdminNotes('');

    apiRequest<{ application: AppDetail }>(`/api/admin/registration-requests/${id}`)
      .then((res) => {
        const a = res.application;
        setSelected(a);
        setEditFullName(a.full_name);
        setEditGender(a.gender);
        setEditCollege(a.college);
        setEditDept(a.department);
        setEditProgram(a.program);
        setEditAdStatus(a.admission_status);
        setTargetBlockId(a.requested_block_id || '');
        setTargetRoomId(a.requested_room_id || '');
        setTargetBedId(a.requested_bed_id || '');
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load application detail.'))
      .finally(() => setDetailLoading(false));
  };

  // Load private ID image securely via Authorization Bearer header
  useEffect(() => {
    let active = true;
    let url: string | null = null;
    if (!selected?.has_document) {
      setDocUrl(null);
      return;
    }
    const token = getAuthToken();
    fetch(`/api/admin/registration-requests/${selected.application_id}/document`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (!active || !blob) return;
        url = URL.createObjectURL(blob);
        setDocUrl(url);
      })
      .catch(() => {});
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [selected?.application_id, selected?.has_document]);

  useEffect(() => {
    if (!selected) return;
    apiRequest<{ blocks: BlockOpt[] }>(`/api/public/registration/blocks?gender=${editGender}`)
      .then((res) => setBlocks(res.blocks || []))
      .catch(() => setBlocks([]));
  }, [selected, editGender]);

  useEffect(() => {
    if (!selected || !targetBlockId) {
      setDorms([]);
      return;
    }
    apiRequest<{ dorms: DormOpt[] }>(`/api/public/registration/blocks/${targetBlockId}/dorms`)
      .then((res) => setDorms(res.dorms || []))
      .catch(() => setDorms([]));
  }, [selected, targetBlockId]);

  useEffect(() => {
    if (!selected || !targetRoomId) {
      setBeds([]);
      return;
    }
    apiRequest<{ beds: BedOpt[] }>(`/api/public/registration/dorms/${targetRoomId}/beds`)
      .then((res) => setBeds(res.beds || []))
      .catch(() => setBeds([]));
  }, [selected, targetRoomId]);

  const handleConfirmApprove = async () => {
    if (!selected) return;
    setActionBusy(true);
    setActionError(null);
    try {
      const res = await apiRequest<ApprovalSuccess>(`/api/admin/registration-requests/${selected.application_id}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          full_name: editFullName.trim(),
          gender: editGender,
          college: editCollege.trim(),
          department: editDept.trim(),
          program: editProgram.trim(),
          admission_status: editAdStatus.trim(),
          block_id: targetBlockId,
          room_id: targetRoomId,
          bed_id: targetBedId,
          adminNotes: adminNotes.trim(),
        }),
      });
      setApprovalSuccess(res);
      loadQueue(page);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Approval failed.');
      setModalMode('review');
    } finally {
      setActionBusy(false);
    }
  };

  const handleReject = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await apiRequest(`/api/admin/registration-requests/${selected.application_id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason.trim() }),
      });
      setSelected(null);
      loadQueue(page);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Rejection failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRequestCorrection = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setActionBusy(true);
    setActionError(null);
    try {
      await apiRequest(`/api/admin/registration-requests/${selected.application_id}/request-correction`, {
        method: 'POST',
        body: JSON.stringify({ message: correctionMsg.trim() }),
      });
      setSelected(null);
      loadQueue(page);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to send correction request.');
    } finally {
      setActionBusy(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / 20));
  const selectedBlockObj = blocks.find((b) => b.id === targetBlockId);
  const selectedDormObj = dorms.find((d) => d.room_id === targetRoomId);
  const selectedBedObj = beds.find((b) => b.bed_id === targetBedId);

  return (
    <div className="space-y-5">
      {/* Live Counts */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white border border-sky-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Pending Review</p>
          <p className="mt-1 font-mono text-2xl font-bold text-sky-700">{counts.pending}</p>
        </div>
        <div className="bg-white border border-amber-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Correction Requested</p>
          <p className="mt-1 font-mono text-2xl font-bold text-amber-700">{counts.correctionRequested}</p>
        </div>
        <div className="bg-white border border-emerald-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Approved</p>
          <p className="mt-1 font-mono text-2xl font-bold text-emerald-700">{counts.approved}</p>
        </div>
        <div className="bg-white border border-rose-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Rejected</p>
          <p className="mt-1 font-mono text-2xl font-bold text-rose-700">{counts.rejected}</p>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center gap-2.5 text-xs">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && loadQueue(1)}
            placeholder="Search Student ID, Name, App Ref, Department..."
            className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-2"
          />
        </div>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2">
          <option value="">All Statuses</option>
          <option value="PENDING_APPROVAL">Pending Approval</option>
          <option value="CORRECTION_REQUESTED">Correction Requested</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
        </select>
        <select value={batchFilter} onChange={(e) => setBatchFilter(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2">
          <option value="">All Batches</option>
          {[2014, 2015, 2016, 2017, 2018, 2019].map((y) => (
            <option key={y} value={y}>{y} E.C.</option>
          ))}
        </select>
        <select value={genderFilter} onChange={(e) => setGenderFilter(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2">
          <option value="">All Genders</option>
          <option value="Female">Female</option>
          <option value="Male">Male</option>
        </select>
        <input type="date" value={dateFilter} onChange={(e) => setDateFilter(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono" />
        <button
          type="button"
          onClick={() => loadQueue(1)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3 py-2 font-semibold text-white cursor-pointer"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">{error}</div>}

      {/* Queue Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto table-scroll">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left font-semibold text-slate-600">
                <th className="px-3.5 py-2.5 whitespace-nowrap">App ID</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Student ID</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Batch</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Full Name</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Gender</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">College / Dept / Program</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Ad. Status</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Requested Bed</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Submitted</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap">Status</th>
                <th className="px-3.5 py-2.5 whitespace-nowrap text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={11} className="px-4 py-8 text-center text-slate-500">Loading applications...</td></tr>
              ) : items.length === 0 ? (
                <tr><td colSpan={11} className="px-4 py-8 text-center text-slate-500">No student self-registration applications match your filters.</td></tr>
              ) : (
                items.map((r) => (
                  <tr key={r.application_id} className="hover:bg-slate-50/70">
                    <td className="px-3.5 py-2.5 font-mono font-semibold text-navy-900 whitespace-nowrap">
                      {r.application_ref}
                      {r.has_document && <FileImage className="inline h-3 w-3 ml-1 text-sky-600" aria-label="ID attached" />}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono font-semibold whitespace-nowrap">{r.student_code}</td>
                    <td className="px-3.5 py-2.5 font-mono whitespace-nowrap">{r.entry_year_ec} E.C.</td>
                    <td className="px-3.5 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                      {r.full_name}
                      {r.mismatch_detected === 1 && (
                        <span className="ml-1.5 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                          DIFF
                        </span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">{r.gender}</td>
                    <td className="px-3.5 py-2.5 min-w-[180px]">
                      <p className="font-medium text-slate-800 truncate">{r.college}</p>
                      <p className="text-[11px] text-slate-500 truncate">{r.department} · {r.program}</p>
                    </td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">{r.admission_status}</td>
                    <td className="px-3.5 py-2.5 font-mono whitespace-nowrap">
                      {r.requested_block_code || '—'} · {r.requested_dorm_number || '—'} · B{r.requested_bed_number ?? '—'}
                      {r.application_status === 'PENDING_APPROVAL' && !r.requested_bed_available && (
                        <span className="ml-1 text-[10px] font-sans font-bold text-rose-700">(Taken)</span>
                      )}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">{r.submitted_at.slice(0, 10)}</td>
                    <td className="px-3.5 py-2.5 whitespace-nowrap">
                      <span className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-bold ${statusBadge(r.application_status)}`}>
                        {r.application_status}
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openDetail(r.application_id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-navy-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-navy-800 cursor-pointer"
                      >
                        <Eye className="h-3 w-3" /> Review
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs">
            <span className="text-slate-500">Page {page} of {totalPages} ({total} total)</span>
            <div className="flex gap-1.5">
              <button type="button" disabled={page <= 1} onClick={() => { setPage(page - 1); loadQueue(page - 1); }} className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-40 cursor-pointer">Prev</button>
              <button type="button" disabled={page >= totalPages} onClick={() => { setPage(page + 1); loadQueue(page + 1); }} className="rounded border border-slate-300 px-2.5 py-1 disabled:opacity-40 cursor-pointer">Next</button>
            </div>
          </div>
        )}
      </div>

      {/* Review Modal */}
      {(selected || detailLoading) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="w-full max-w-4xl bg-white rounded-xl border border-slate-200 max-h-[92vh] overflow-y-auto p-6 space-y-5 text-xs">
            {detailLoading || !selected ? (
              <div className="py-10 text-center text-slate-500">Loading application details...</div>
            ) : approvalSuccess ? (
              <div className="space-y-4">
                <div className="flex items-start gap-3 rounded-xl border border-emerald-200 bg-emerald-50 p-5">
                  <CheckCircle2 className="h-6 w-6 text-emerald-600 shrink-0" />
                  <div>
                    <h3 className="text-base font-bold text-emerald-950">{approvalSuccess.message}</h3>
                    <p className="text-xs text-emerald-800 mt-1">
                      Account activated, official roster updated, bed locked atomically, and all 5 default services enabled. The student is now immediately available for nightly attendance.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-4">
                  <div><p className="text-slate-500">Student Name</p><p className="font-bold text-slate-900">{approvalSuccess.summary.full_name}</p></div>
                  <div><p className="text-slate-500">Student ID</p><p className="font-mono font-bold">{approvalSuccess.summary.student_id}</p></div>
                  <div><p className="text-slate-500">Batch</p><p className="font-mono font-semibold">{approvalSuccess.summary.batch}</p></div>
                  <div><p className="text-slate-500">Final Allocation</p><p className="font-mono font-bold text-navy-900">{approvalSuccess.summary.block_code} · F{approvalSuccess.summary.floor_number} · {approvalSuccess.summary.room_number} · Bed {approvalSuccess.summary.bed_number}</p></div>
                  <div><p className="text-slate-500">Approval Date</p><p className="font-mono">{approvalSuccess.summary.approved_at.slice(0, 19).replace('T', ' ')}</p></div>
                  <div><p className="text-slate-500">Reviewer</p><p className="font-semibold">{approvalSuccess.summary.reviewed_by}</p></div>
                </div>
                <div className="flex justify-end">
                  <button type="button" onClick={() => { setSelected(null); setApprovalSuccess(null); }} className="rounded-lg bg-navy-900 px-5 py-2 font-semibold text-white cursor-pointer">
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">{selected.full_name} — <span className="font-mono">{selected.student_code}</span></h3>
                    <p className="text-slate-500 font-mono mt-0.5">{selected.application_ref} · Batch {selected.entry_year_ec} E.C. · {selected.registration_method}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`rounded-md border px-2.5 py-1 text-[11px] font-bold ${statusBadge(selected.application_status)}`}>{selected.application_status}</span>
                    <button type="button" onClick={() => setSelected(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
                  </div>
                </div>

                {actionError && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-rose-800">{actionError}</div>}

                {/* Non-blocking Roster Comparison */}
                {selected.official_snapshot && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-4 space-y-2">
                    <p className="font-bold text-amber-950 flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 text-amber-600" />
                      Existing Official Roster Record Found (Review Aid — Non-Blocking)
                    </p>
                    <table className="w-full text-[11px] bg-white rounded-lg border border-amber-200 overflow-hidden">
                      <thead>
                        <tr className="bg-amber-100/60 text-left"><th className="px-2.5 py-1.5">Field</th><th className="px-2.5 py-1.5">Submitted</th><th className="px-2.5 py-1.5">Official Roster</th></tr>
                      </thead>
                      <tbody className="divide-y divide-amber-100">
                        {(['full_name', 'gender', 'college', 'department', 'program', 'admission_status'] as const).map((k) => {
                          const isDiff = selected.mismatched_field_list.includes(k);
                          return (
                            <tr key={k} className={isDiff ? 'bg-rose-50/60' : ''}>
                              <td className="px-2.5 py-1.5 font-semibold capitalize">{k.replace('_', ' ')}</td>
                              <td className="px-2.5 py-1.5">{String(selected.submitted_snapshot?.[k] ?? '—')}</td>
                              <td className="px-2.5 py-1.5">{String(selected.official_snapshot?.[k] ?? '—')}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {modalMode === 'confirm-approve' ? (
                  <div className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50/60 p-5">
                    <h4 className="text-sm font-bold text-emerald-950">Confirm Final Approval &amp; Atomic Bed Allocation</h4>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-white border border-emerald-200 rounded-lg p-3.5">
                      <div><p className="text-slate-500">Full Name</p><p className="font-bold">{editFullName}</p></div>
                      <div><p className="text-slate-500">Student ID</p><p className="font-mono font-bold">{selected.student_code}</p></div>
                      <div><p className="text-slate-500">Gender</p><p>{editGender}</p></div>
                      <div><p className="text-slate-500">College / Dept</p><p>{editCollege} / {editDept}</p></div>
                      <div><p className="text-slate-500">Program / Ad. Status</p><p>{editProgram} · {editAdStatus}</p></div>
                      <div>
                        <p className="text-slate-500">Confirmed Bed</p>
                        <p className="font-mono font-bold text-navy-900">
                          {selectedBlockObj?.block_code || selected.requested_block_code} · {selectedDormObj?.room_number || selected.requested_room_number} · Bed {selectedBedObj?.bed_number ?? selected.requested_bed_number}
                        </p>
                      </div>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Optional Admin Approval Note</label>
                      <input value={adminNotes} onChange={(e) => setAdminNotes(e.target.value)} placeholder="Optional verification note..." className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2" />
                    </div>
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setModalMode('review')} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-semibold cursor-pointer">Back</button>
                      <button type="button" disabled={actionBusy} onClick={handleConfirmApprove} className="rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 cursor-pointer">
                        {actionBusy ? 'Approving...' : 'Confirm & Activate Student'}
                      </button>
                    </div>
                  </div>
                ) : modalMode === 'reject' ? (
                  <form onSubmit={handleReject} className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/70 p-4">
                    <h4 className="text-sm font-bold text-rose-950">Reject Application (Reason Required)</h4>
                    <textarea
                      required
                      minLength={3}
                      rows={3}
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="e.g., Incorrect Student ID, Invalid academic details, Duplicate registration, Information requires correction..."
                      className="w-full rounded-lg border border-rose-300 bg-white px-3 py-2"
                    />
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setModalMode('review')} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                      <button type="submit" disabled={actionBusy} className="rounded-lg bg-rose-700 px-4 py-2 font-semibold text-white hover:bg-rose-800 disabled:opacity-60 cursor-pointer">
                        {actionBusy ? 'Rejecting...' : 'Confirm Rejection'}
                      </button>
                    </div>
                  </form>
                ) : modalMode === 'correction' ? (
                  <form onSubmit={handleRequestCorrection} className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                    <h4 className="text-sm font-bold text-amber-950">Request Corrections from Student</h4>
                    <textarea
                      required
                      minLength={3}
                      rows={3}
                      value={correctionMsg}
                      onChange={(e) => setCorrectionMsg(e.target.value)}
                      placeholder="Explain what the student must update before resubmitting..."
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2"
                    />
                    <div className="flex justify-end gap-2">
                      <button type="button" onClick={() => setModalMode('review')} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                      <button type="submit" disabled={actionBusy} className="rounded-lg bg-amber-600 px-4 py-2 font-semibold text-white hover:bg-amber-700 disabled:opacity-60 cursor-pointer">
                        {actionBusy ? 'Sending...' : 'Send Correction Request'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div className="space-y-3 rounded-xl border border-slate-200 p-4">
                      <h4 className="font-bold text-slate-900">Personal &amp; Academic Details (Editable before Approval)</h4>
                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="col-span-2">
                          <label className="block font-semibold text-slate-600 mb-1">Full Name</label>
                          <input disabled={selected.application_status !== 'PENDING_APPROVAL'} value={editFullName} onChange={(e) => setEditFullName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 disabled:bg-slate-50" />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-600 mb-1">Gender</label>
                          <select disabled={selected.application_status !== 'PENDING_APPROVAL'} value={editGender} onChange={(e) => setEditGender(e.target.value as 'Female' | 'Male')} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 disabled:bg-slate-50">
                            <option value="Female">Female</option>
                            <option value="Male">Male</option>
                          </select>
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-600 mb-1">Ad. Status</label>
                          <input disabled={selected.application_status !== 'PENDING_APPROVAL'} value={editAdStatus} onChange={(e) => setEditAdStatus(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 disabled:bg-slate-50" />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-600 mb-1">College</label>
                          <input disabled={selected.application_status !== 'PENDING_APPROVAL'} value={editCollege} onChange={(e) => setEditCollege(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 disabled:bg-slate-50" />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-600 mb-1">Department</label>
                          <input disabled={selected.application_status !== 'PENDING_APPROVAL'} value={editDept} onChange={(e) => setEditDept(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 disabled:bg-slate-50" />
                        </div>
                        <div className="col-span-2">
                          <label className="block font-semibold text-slate-600 mb-1">Program</label>
                          <input disabled={selected.application_status !== 'PENDING_APPROVAL'} value={editProgram} onChange={(e) => setEditProgram(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 disabled:bg-slate-50" />
                        </div>
                      </div>

                      {docUrl && (
                        <div className="pt-2 border-t border-slate-100">
                          <p className="font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5"><FileImage className="h-3.5 w-3.5" /> Uploaded Student ID (Private)</p>
                          <img src={docUrl} alt="Student ID" className="max-h-44 rounded-lg border border-slate-200 object-contain" />
                        </div>
                      )}
                    </div>

                    <div className="space-y-3">
                      <div className="rounded-xl border border-slate-200 p-4 space-y-2.5">
                        <h4 className="font-bold text-slate-900 flex items-center gap-1.5"><BedDouble className="h-4 w-4 text-navy-900" /> Accommodation Allocation</h4>
                        <p className="text-[11px] text-slate-600">
                          Requested: <strong className="font-mono">{selected.requested_block_code} · {selected.requested_room_number} · Bed {selected.requested_bed_number}</strong> —{' '}
                          <span className={selected.requested_bed_available ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                            {selected.requested_bed_available ? 'Currently Available' : 'Occupied — Select another bed'}
                          </span>
                        </p>
                        {selected.application_status === 'PENDING_APPROVAL' && (
                          <div className="grid grid-cols-3 gap-2">
                            <select value={targetBlockId} onChange={(e) => { setTargetBlockId(Number(e.target.value) || ''); setTargetRoomId(''); setTargetBedId(''); }} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5">
                              <option value="">Block...</option>
                              {blocks.map((b) => <option key={b.id} value={b.id}>{b.block_code}</option>)}
                            </select>
                            <select value={targetRoomId} onChange={(e) => { setTargetRoomId(Number(e.target.value) || ''); setTargetBedId(''); }} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5">
                              <option value="">Dorm...</option>
                              {dorms.map((d) => <option key={d.room_id} value={d.room_id}>{d.room_number} ({d.available_beds})</option>)}
                            </select>
                            <select value={targetBedId} onChange={(e) => setTargetBedId(Number(e.target.value) || '')} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5">
                              <option value="">Bed...</option>
                              {beds.map((b) => <option key={b.bed_id} value={b.bed_id} disabled={!b.is_available}>Bed {b.bed_number} {b.is_available ? '✓' : '(Taken)'}</option>)}
                            </select>
                          </div>
                        )}
                      </div>

                      <div className="rounded-xl border border-slate-200 p-4 space-y-2">
                        <h4 className="font-bold text-slate-900 flex items-center gap-1.5"><ShieldCheck className="h-4 w-4 text-navy-900" /> Service Access List</h4>
                        <div className="grid grid-cols-1 gap-1">
                          {(selected.services || []).map((svc) => (
                            <div key={svc.service_code} className="flex items-center justify-between text-[11px] bg-slate-50 px-2.5 py-1.5 rounded border border-slate-100">
                              <span>{svc.service_name}</span>
                              <span className={`font-bold ${svc.service_status === 'ACTIVE' ? 'text-emerald-700' : 'text-rose-700'}`}>{svc.service_status}</span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="rounded-xl border border-slate-200 p-4 space-y-2">
                        <h4 className="font-bold text-slate-900">Application History</h4>
                        <div className="space-y-1.5 max-h-36 overflow-y-auto text-[11px]">
                          {(selected.history || []).map((h) => (
                            <div key={h.id} className="border-l-2 border-slate-300 pl-2.5">
                              <p className="font-semibold">{h.action} · {h.acted_role} <span className="font-mono text-slate-400">{h.acted_at.slice(0, 16).replace('T', ' ')}</span></p>
                              {h.reason && <p className="text-slate-600">{h.reason}</p>}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {modalMode === 'review' && selected.application_status === 'PENDING_APPROVAL' && (
                  <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-100">
                    <button type="button" onClick={() => setModalMode('correction')} className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 font-semibold text-amber-900 hover:bg-amber-100 cursor-pointer">
                      Request Correction
                    </button>
                    <button type="button" onClick={() => setModalMode('reject')} className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3.5 py-2 font-semibold text-white hover:bg-rose-800 cursor-pointer">
                      <XCircle className="h-3.5 w-3.5" /> Reject
                    </button>
                    <button type="button" onClick={() => setModalMode('confirm-approve')} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 font-semibold text-white hover:bg-emerald-800 cursor-pointer">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
