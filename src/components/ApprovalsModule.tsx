import { useEffect, useState, type FormEvent } from 'react';
import {
  Search,
  CheckCircle2,
  XCircle,
  Eye,
  X,
  Clock,
  History,
  UserCheck,
  GraduationCap,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import { PendingStudentApprovalsTab } from './PendingStudentApprovalsTab.tsx';

interface ApprovalCounts {
  pendingStudents: number;
  approvedStudents: number;
  rejectedRequests: number;
  pendingProctors: number;
  activeProctors: number;
  inactiveAccounts: number;
}

interface RosterSnapshot {
  student_id?: string;
  full_name?: string;
  college?: string;
  department?: string;
  program?: string;
  gender?: string;
  admission_status?: string;
}

interface ApprovalRequestRow {
  id: number;
  user_id: number;
  role: 'student' | 'proctor';
  identifier: string;
  display_identifier: string;
  full_name: string;
  college: string;
  department: string;
  program: string;
  gender?: string;
  admission_status?: string;
  email: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  rejection_reason: string;
  mismatch_detected?: number;
  mismatched_fields?: string;
  mismatched_field_list?: string[];
  submitted_snapshot?: RosterSnapshot | null;
  official_snapshot?: RosterSnapshot | null;
  approved_snapshot?: RosterSnapshot | null;
  override_used?: number;
  override_reason?: string;
  requested_at: string;
  reviewed_at: string | null;
  reviewed_by_id: string | null;
  reviewed_by_name: string | null;
}

interface ApprovalHistoryRow {
  id: number;
  request_id: number;
  role: 'student' | 'proctor';
  identifier: string;
  action: 'REQUESTED' | 'APPROVED' | 'REJECTED';
  reason: string;
  acted_at: string;
  acted_by_id: string | null;
  acted_by_name: string | null;
}

interface ApprovalsModuleProps {
  onCountsChanged?: (pendingTotal: number) => void;
}

export function ApprovalsModule({ onCountsChanged }: ApprovalsModuleProps) {
  const [section, setSection] = useState<'self_reg' | 'legacy'>('self_reg');
  const [pendingSelfReg, setPendingSelfReg] = useState(0);
  const [pendingLegacy, setPendingLegacy] = useState(0);
  const [view, setView] = useState<'requests' | 'history'>('requests');
  const [counts, setCounts] = useState<ApprovalCounts>({
    pendingStudents: 0,
    approvedStudents: 0,
    rejectedRequests: 0,
    pendingProctors: 0,
    activeProctors: 0,
    inactiveAccounts: 0,
  });
  const [requests, setRequests] = useState<ApprovalRequestRow[]>([]);
  const [history, setHistory] = useState<ApprovalHistoryRow[]>([]);

  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [search, setSearch] = useState('');

  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [detailRow, setDetailRow] = useState<ApprovalRequestRow | null>(null);
  const [rejectRow, setRejectRow] = useState<ApprovalRequestRow | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectErr, setRejectErr] = useState<string | null>(null);
  const [overrideConfirmed, setOverrideConfirmed] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [editFields, setEditFields] = useState({
    full_name: '',
    college: '',
    department: '',
    program: '',
    admission_status: '',
  });
  const [approveErr, setApproveErr] = useState<string | null>(null);

  const openDetailModal = (row: ApprovalRequestRow) => {
    setDetailRow(row);
    setOverrideConfirmed(false);
    setOverrideReason('');
    setApproveErr(null);
    setEditFields({
      full_name: row.submitted_snapshot?.full_name || row.full_name || '',
      college: row.submitted_snapshot?.college || row.college || '',
      department: row.submitted_snapshot?.department || row.department || '',
      program: row.submitted_snapshot?.program || row.program || '',
      admission_status: row.submitted_snapshot?.admission_status || row.admission_status || '',
    });
  };

  const loadApprovals = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (roleFilter) params.set('role', roleFilter);
    if (statusFilter) params.set('status', statusFilter);
    if (deptFilter.trim()) params.set('department', deptFilter.trim());
    if (search.trim()) params.set('search', search.trim());

    apiRequest<{ counts: ApprovalCounts; requests: ApprovalRequestRow[]; history: ApprovalHistoryRow[] }>(
      `/api/admin/approvals?${params.toString()}`
    )
      .then((res) => {
        setCounts(res.counts);
        setRequests(res.requests);
        setHistory(res.history);
        const legCount = res.counts.pendingStudents + res.counts.pendingProctors;
        setPendingLegacy(legCount);
        onCountsChanged?.(pendingSelfReg + legCount);
      })
      .catch((err) => {
        setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load approval requests.' });
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadApprovals();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roleFilter, statusFilter, deptFilter, search]);

  const handleApprove = async (row: ApprovalRequestRow, fromModal = false) => {
    if (row.role === 'student' && row.mismatch_detected === 1 && !fromModal) {
      openDetailModal(row);
      return;
    }
    setFeedback(null);
    setApproveErr(null);

    const payload: Record<string, unknown> = {};
    if (row.role === 'student' && fromModal) {
      if (row.mismatch_detected === 1) {
        if (!overrideConfirmed) {
          setApproveErr('Please confirm the roster mismatch override checkbox before approving.');
          return;
        }
        if (overrideReason.trim().length < 5) {
          setApproveErr('Please enter a mandatory override reason (at least 5 characters).');
          return;
        }
        payload.overrideConfirmed = true;
        payload.overrideReason = overrideReason.trim();
      }
      if (editFields.full_name.trim()) payload.edited_full_name = editFields.full_name.trim();
      if (editFields.college.trim()) payload.edited_college = editFields.college.trim();
      if (editFields.department.trim()) payload.edited_department = editFields.department.trim();
      if (editFields.program.trim()) payload.edited_program = editFields.program.trim();
      if (editFields.admission_status.trim()) payload.edited_admission_status = editFields.admission_status.trim();
    }

    setBusyId(row.id);
    try {
      const res = await apiRequest<{ ok: boolean; overrideUsed?: boolean }>(`/api/admin/approvals/${row.id}/approve`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setFeedback({
        type: 'ok',
        text: res.overrideUsed
          ? `Approved ${row.display_identifier} with audited roster mismatch override. All 5 default services are now ACTIVE.`
          : `Approved ${row.role} account activation for ${row.display_identifier}. The user can now sign in.`,
      });
      setDetailRow(null);
      loadApprovals();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to approve request.';
      if (fromModal) setApproveErr(msg);
      else setFeedback({ type: 'err', text: msg });
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!rejectRow) return;
    setRejectErr(null);
    if (rejectReason.trim().length < 3) {
      setRejectErr('Please enter a rejection reason (at least 3 characters).');
      return;
    }
    setBusyId(rejectRow.id);
    try {
      await apiRequest(`/api/admin/approvals/${rejectRow.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason.trim() }),
      });
      setFeedback({
        type: 'ok',
        text: `Rejected ${rejectRow.role} activation request for ${rejectRow.display_identifier}.`,
      });
      setRejectRow(null);
      setRejectReason('');
      setDetailRow(null);
      loadApprovals();
    } catch (err) {
      setRejectErr(err instanceof Error ? err.message : 'Failed to reject request.');
    } finally {
      setBusyId(null);
    }
  };

  const kpiCards = [
    { label: 'Pending Student Approvals', value: counts.pendingStudents, tone: counts.pendingStudents > 0 ? 'text-amber-700' : 'text-slate-900' },
    { label: 'Approved Students', value: counts.approvedStudents, tone: 'text-emerald-700' },
    { label: 'Rejected Requests', value: counts.rejectedRequests, tone: counts.rejectedRequests > 0 ? 'text-rose-700' : 'text-slate-900' },
    { label: 'Pending Proctor Activations', value: counts.pendingProctors, tone: counts.pendingProctors > 0 ? 'text-amber-700' : 'text-slate-900' },
    { label: 'Active Proctors', value: counts.activeProctors, tone: 'text-blue-700' },
    { label: 'Inactive Accounts', value: counts.inactiveAccounts, tone: 'text-slate-700' },
  ];

  const statusTone = (status: string) =>
    status === 'APPROVED'
      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
      : status === 'REJECTED'
        ? 'text-rose-700 bg-rose-50 border-rose-200'
        : 'text-amber-700 bg-amber-50 border-amber-200';

  const handleSelfRegCounts = (count: number) => {
    setPendingSelfReg(count);
    onCountsChanged?.(count + pendingLegacy);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">
            Pending Student &amp; Proctor Approvals
          </h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Review self-registered student applications, allocate beds atomically, and manage proctor activation requests.
          </p>
        </div>

        <div className="inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 shrink-0">
          <button
            type="button"
            onClick={() => setSection('self_reg')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
              section === 'self_reg' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <GraduationCap className="h-3.5 w-3.5" />
            Pending Student Approvals
            {pendingSelfReg > 0 && (
              <span className="ml-1 rounded bg-amber-400 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-900">
                {pendingSelfReg}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setSection('legacy')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
              section === 'legacy' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <UserCheck className="h-3.5 w-3.5" />
            Proctor &amp; Legacy Requests
            {pendingLegacy > 0 && (
              <span className="ml-1 rounded bg-amber-400 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-900">
                {pendingLegacy}
              </span>
            )}
          </button>
        </div>
      </div>

      {section === 'self_reg' ? (
        <PendingStudentApprovalsTab onCountsChanged={handleSelfRegCounts} />
      ) : (
        <>
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Proctor &amp; Legacy Activation Requests
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Review authorized proctor activations and legacy activation requests.
              </p>
            </div>

            <div className="inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 shrink-0">
              <button
                type="button"
                onClick={() => setView('requests')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                  view === 'requests' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <UserCheck className="h-3.5 w-3.5" />
                Requests
              </button>
              <button
                type="button"
                onClick={() => setView('history')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                  view === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <History className="h-3.5 w-3.5" />
                Approval History
              </button>
            </div>
          </div>

      {/* 6 KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
        {kpiCards.map((c) => (
          <div key={c.label} className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-[11px] font-medium text-slate-500 leading-snug">{c.label}</p>
            <p className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${c.tone}`}>{c.value}</p>
          </div>
        ))}
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {view === 'requests' ? (
        <>
          {/* Filters */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ID, name, or department..."
                className="w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
              />
            </div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="">All Roles</option>
              <option value="student">Student</option>
              <option value="proctor">Proctor</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="">All Statuses</option>
              <option value="PENDING">Pending</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
            </select>
            <input
              type="text"
              value={deptFilter}
              onChange={(e) => setDeptFilter(e.target.value)}
              placeholder="Filter by department..."
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
            />
          </div>

          {/* Requests Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto table-scroll">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                    <th className="px-4 py-3">ID</th>
                    <th className="px-4 py-3">Role</th>
                    <th className="px-4 py-3">Full Name</th>
                    <th className="px-4 py-3">College / Department / Contact</th>
                    <th className="px-4 py-3">Requested</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-xs text-slate-500">
                        Loading activation requests...
                      </td>
                    </tr>
                  ) : requests.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-xs text-slate-500">
                        No activation requests match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    requests.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-mono text-xs font-semibold text-navy-900 whitespace-nowrap">
                          {r.display_identifier}
                        </td>
                        <td className="px-4 py-2.5 text-xs capitalize font-medium text-slate-700">
                          {r.role}
                        </td>
                        <td className="px-4 py-2.5 text-xs font-semibold text-slate-900">
                          {r.full_name}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-600">
                          {r.role === 'student' ? (
                            <>
                              <p className="text-slate-800">{r.department} · {r.program}</p>
                              <p className="text-[11px] text-slate-500">{r.college}</p>
                            </>
                          ) : (
                            <p>{r.email || '—'}</p>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap tabular-nums">
                          {r.requested_at.slice(0, 16).replace('T', ' ')}
                        </td>
                        <td className="px-4 py-2.5 space-y-1">
                          <span className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${statusTone(r.status)}`}>
                            {r.status}
                          </span>
                          {r.mismatch_detected === 1 && (
                            <span className="block w-fit rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                              {r.override_used === 1 ? 'OVERRIDE USED' : 'ROSTER MISMATCH'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => openDetailModal(r)}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" /> {r.mismatch_detected === 1 && r.status === 'PENDING' ? 'Review' : 'View'}
                          </button>
                          {r.status === 'PENDING' && (
                            <>
                              <button
                                type="button"
                                disabled={busyId === r.id}
                                onClick={() => handleApprove(r)}
                                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-60 cursor-pointer ${
                                  r.mismatch_detected === 1 ? 'bg-amber-600 hover:bg-amber-700' : 'bg-emerald-600 hover:bg-emerald-700'
                                }`}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" /> {r.mismatch_detected === 1 ? 'Review & Override' : 'Approve'}
                              </button>
                              <button
                                type="button"
                                disabled={busyId === r.id}
                                onClick={() => {
                                  setRejectRow(r);
                                  setRejectReason('');
                                  setRejectErr(null);
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-60 cursor-pointer"
                              >
                                <XCircle className="h-3.5 w-3.5" /> Reject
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
        </>
      ) : (
        /* Approval History Table */
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto table-scroll">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">ID</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Notes / Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-10 text-center text-xs text-slate-500">
                      No approval history recorded yet.
                    </td>
                  </tr>
                ) : (
                  history.map((h) => (
                    <tr key={h.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap tabular-nums">
                        {h.acted_at.slice(0, 16).replace('T', ' ')}
                      </td>
                      <td className="px-4 py-2.5 text-xs capitalize text-slate-700">{h.role}</td>
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold text-navy-900">{h.identifier}</td>
                      <td className="px-4 py-2.5 text-xs font-semibold">
                        <span
                          className={
                            h.action === 'APPROVED'
                              ? 'text-emerald-700'
                              : h.action === 'REJECTED'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }
                        >
                          {h.action}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">
                        {h.acted_by_id || 'System'}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700">{h.reason || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* View / Roster Mismatch Review Details Modal */}
      {detailRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl bg-white rounded-xl border border-slate-200 p-6 space-y-4 my-8">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-brand-blue">
                  {detailRow.role} Activation Request
                  {detailRow.mismatch_detected === 1 && (
                    <span className="ml-2 rounded bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                      Roster Mismatch Detected
                    </span>
                  )}
                </p>
                <h3 className="text-lg font-bold text-slate-900 mt-0.5">{detailRow.full_name}</h3>
                <p className="font-mono text-xs text-slate-500">{detailRow.display_identifier}</p>
              </div>
              <button
                type="button"
                onClick={() => setDetailRow(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {approveErr && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {approveErr}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 text-xs border-y border-slate-100 py-3">
              <div>
                <p className="text-slate-500">Status</p>
                <p className="font-semibold text-slate-900 mt-0.5 flex items-center gap-1">
                  {detailRow.status === 'PENDING' && <Clock className="h-3.5 w-3.5 text-amber-600" />}
                  {detailRow.status}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Submitted At</p>
                <p className="font-mono text-slate-800 mt-0.5">{detailRow.requested_at.slice(0, 16).replace('T', ' ')}</p>
              </div>
              {detailRow.role !== 'student' && (
                <div className="col-span-2">
                  <p className="text-slate-500">Email</p>
                  <p className="text-slate-900 mt-0.5">{detailRow.email || '—'}</p>
                </div>
              )}
              {detailRow.reviewed_at && (
                <>
                  <div>
                    <p className="text-slate-500">Reviewed By</p>
                    <p className="font-mono text-slate-800 mt-0.5">{detailRow.reviewed_by_id || 'Admin'}</p>
                  </div>
                  <div>
                    <p className="text-slate-500">Reviewed At</p>
                    <p className="font-mono text-slate-800 mt-0.5">{detailRow.reviewed_at.slice(0, 16).replace('T', ' ')}</p>
                  </div>
                </>
              )}
            </div>

            {/* Side-by-side Submitted vs Official Roster Comparison */}
            {detailRow.role === 'student' && (
              <div className="space-y-3">
                <p className="text-xs font-bold text-slate-800">
                  Submitted vs. Official University Roster Comparison
                </p>
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-600">
                        <th className="px-3 py-2">Field</th>
                        <th className="px-3 py-2">Student Submitted</th>
                        <th className="px-3 py-2">Official Roster</th>
                        <th className="px-3 py-2">Match</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(
                        [
                          ['full_name', 'Full Name', detailRow.submitted_snapshot?.full_name || detailRow.full_name, detailRow.official_snapshot?.full_name || '—'],
                          ['college', 'College', detailRow.submitted_snapshot?.college || detailRow.college, detailRow.official_snapshot?.college || '—'],
                          ['department', 'Department', detailRow.submitted_snapshot?.department || detailRow.department, detailRow.official_snapshot?.department || '—'],
                          ['program', 'Program', detailRow.submitted_snapshot?.program || detailRow.program, detailRow.official_snapshot?.program || '—'],
                          ['admission_status', 'Admission Status', detailRow.submitted_snapshot?.admission_status || detailRow.admission_status || '—', detailRow.official_snapshot?.admission_status || '—'],
                        ] as Array<[string, string, string, string]>
                      ).map(([key, label, subVal, offVal]) => {
                        const isMismatch = (detailRow.mismatched_field_list || []).includes(key);
                        return (
                          <tr key={key} className={isMismatch ? 'bg-amber-50/70' : ''}>
                            <td className="px-3 py-2 font-semibold text-slate-700">{label}</td>
                            <td className={`px-3 py-2 ${isMismatch ? 'font-bold text-rose-800' : 'text-slate-800'}`}>{subVal || '—'}</td>
                            <td className="px-3 py-2 text-slate-700">{offVal || '—'}</td>
                            <td className="px-3 py-2 font-semibold">
                              {isMismatch ? (
                                <span className="text-amber-800">Mismatch</span>
                              ) : (
                                <span className="text-emerald-700">Match</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {detailRow.status === 'PENDING' && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5 text-xs">
                    <p className="font-semibold text-slate-800">Optional: Correct Values Before Approving</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] text-slate-600 mb-0.5">Full Name</label>
                        <input
                          value={editFields.full_name}
                          onChange={(e) => setEditFields({ ...editFields, full_name: e.target.value })}
                          className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-600 mb-0.5">College</label>
                        <input
                          value={editFields.college}
                          onChange={(e) => setEditFields({ ...editFields, college: e.target.value })}
                          className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-600 mb-0.5">Department</label>
                        <input
                          value={editFields.department}
                          onChange={(e) => setEditFields({ ...editFields, department: e.target.value })}
                          className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-600 mb-0.5">Program</label>
                        <input
                          value={editFields.program}
                          onChange={(e) => setEditFields({ ...editFields, program: e.target.value })}
                          className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {detailRow.status === 'PENDING' && detailRow.mismatch_detected === 1 && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 space-y-2.5 text-xs">
                    <p className="font-bold text-amber-900">Mandatory Roster Mismatch Override Confirmation</p>
                    <p className="text-amber-800 leading-relaxed">
                      Overriding updates the official university student record and logs original, official, and approved values in the audit log. It never bypasses active batch (2014–2019 E.C.), Student ID format, duplicate ID, or accommodation constraints.
                    </p>
                    <label className="flex items-start gap-2 cursor-pointer font-semibold text-amber-950">
                      <input
                        type="checkbox"
                        checked={overrideConfirmed}
                        onChange={(e) => setOverrideConfirmed(e.target.checked)}
                        className="mt-0.5 rounded border-amber-400"
                      />
                      <span>I have verified this student&apos;s identity and authorize overriding the flagged roster mismatch.</span>
                    </label>
                    <div>
                      <label className="block font-semibold text-amber-950 mb-1">Override Reason (Mandatory) *</label>
                      <textarea
                        rows={2}
                        value={overrideReason}
                        onChange={(e) => setOverrideReason(e.target.value)}
                        placeholder="e.g., Official registrar letter confirmed department spelling update..."
                        className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>
                )}

                {detailRow.override_used === 1 && detailRow.override_reason && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                    <p className="font-semibold">Override Reason Recorded</p>
                    <p className="mt-0.5">{detailRow.override_reason}</p>
                  </div>
                )}
              </div>
            )}

            {detailRow.rejection_reason && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
                <p className="font-semibold">Rejection Reason</p>
                <p className="mt-0.5">{detailRow.rejection_reason}</p>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDetailRow(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Close
              </button>
              {detailRow.status === 'PENDING' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setRejectRow(detailRow);
                      setRejectReason('');
                      setRejectErr(null);
                    }}
                    className="rounded-lg border border-rose-300 bg-white px-4 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={busyId === detailRow.id}
                    onClick={() => handleApprove(detailRow, true)}
                    className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-60 cursor-pointer ${
                      detailRow.mismatch_detected === 1 ? 'bg-amber-600 hover:bg-amber-700' : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    {detailRow.mismatch_detected === 1 ? 'Override Mismatch & Approve' : 'Approve Account'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Reject Reason Modal */}
      {rejectRow && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900">Reject Activation Request</h3>
              <button
                type="button"
                onClick={() => setRejectRow(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600 mb-3">
              Rejecting <span className="font-semibold text-slate-900">{rejectRow.full_name}</span> (
              <span className="font-mono">{rejectRow.display_identifier}</span>). The user will not be permitted to sign in and will see the reason below when checking request status.
            </p>
            {rejectErr && (
              <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {rejectErr}
              </div>
            )}
            <form onSubmit={handleRejectSubmit} className="space-y-3">
              <div>
                <label htmlFor="reject-reason" className="block text-xs font-semibold text-slate-700 mb-1">
                  Mandatory Rejection Reason
                </label>
                <textarea
                  id="reject-reason"
                  rows={3}
                  required
                  minLength={3}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Explain why this activation request cannot be approved..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-rose-500 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRejectRow(null)}
                  className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyId === rejectRow.id}
                  className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
                >
                  Confirm Reject
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
