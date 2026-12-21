import { useEffect, useState } from 'react';
import { ArrowRight, AlertTriangle, ClipboardCheck } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AuthUser } from '../types.ts';

interface ProctorDashboardData {
  today: string;
  statsDate: string;
  assignedBlocks: Array<{
    id: number;
    block_code: string;
    name: string;
    gender: string;
    template_code: string;
    total_dorms: number;
    total_beds: number;
    active_students: number;
    recorded_today: number;
  }>;
  totalStudents: number;
  recordedToday: number;
  completionRate: number;
  nightlyStats: {
    present: number;
    absent: number;
    permission: number;
    sick: number;
    late: number;
  };
  activeWarnings: number;
  openIssues: number;
  pendingRequests: number;
  mawcha?: {
    totalRequests: number;
    pendingRequests: number;
    issuedPasses: number;
    outsideCampus: number;
    returnedStudents: number;
    rejectedRequests: number;
    cancelledPasses: number;
    expiredPasses: number;
  };
  recentSubmissions: Array<{
    id: number;
    attendance_date: string;
    submitted_at: string;
    total_students: number;
    block_code: string;
    submitted_by_id: string;
    submitted_by_name: string;
  }>;
  recentNotes: Array<{
    id: number;
    note_type: string;
    title: string;
    content: string;
    created_at: string;
    block_code: string;
    author_name: string;
  }>;
  warningStudents: Array<{
    id: number;
    notice_ref: string;
    absence_count: number;
    status: string;
    student_id: string;
    full_name: string;
    department: string;
    block_code: string;
    room_number: string;
  }>;
}

interface ProctorDashboardProps {
  currentUser?: AuthUser | null;
  onNavigate: (tab: string, payload?: { blockId?: number }) => void;
  onOpenNotice: (warningId: number) => void;
}

export function ProctorDashboard({ currentUser, onNavigate, onOpenNotice }: ProctorDashboardProps) {
  const [data, setData] = useState<ProctorDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<ProctorDashboardData>('/api/dashboard/proctor')
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load dashboard.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="h-64 rounded-xl bg-white border border-slate-200 animate-pulse" />;
  }
  if (error || !data) {
    return <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">{error}</div>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Proctor Operations Dashboard</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Signed in as <span className="font-medium text-slate-700">{currentUser?.full_name || 'Proctor'}</span> · Assigned blocks only · Nightly session date: <span className="font-mono text-slate-700">{data.today}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('attendance')}
          className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer self-start sm:self-auto"
        >
          <ClipboardCheck className="h-4 w-4" />
          Take Nightly Attendance
        </button>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Assigned Blocks</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">{data.assignedBlocks.length}</p>
          <p className="mt-1 text-xs text-slate-500">
            {data.assignedBlocks.map((b) => b.block_code).join(', ') || 'None assigned'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Students Under Supervision</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">{data.totalStudents}</p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">{data.recordedToday} recorded today ({data.completionRate}%)</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Active Warnings</p>
          <p className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${data.activeWarnings > 0 ? 'text-rose-700' : 'text-slate-900'}`}>
            {data.activeWarnings}
          </p>
          <p className="mt-1 text-xs text-slate-500">Exceeding absence rule</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <p className="text-xs font-medium text-slate-500">Facility Issues</p>
          <p className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${data.openIssues > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
            {data.openIssues}
          </p>
          <p className="mt-1 text-xs text-slate-500">{data.pendingRequests} leave request(s) pending</p>
        </div>
      </div>

      {/* Block-Scoped Mawcha Exit Passes (መውጫ) */}
      {data.mawcha && (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Mawcha Exit Passes (መውጫ) · Assigned Blocks</h3>
              <p className="text-xs text-slate-500 mt-0.5">Live counts for students inside your assigned blocks.</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('mawcha')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
            >
              Manage Mawcha <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3">
            {[
              { label: 'Pending Requests', value: data.mawcha.pendingRequests, tone: data.mawcha.pendingRequests > 0 ? 'text-amber-700' : 'text-slate-900' },
              { label: 'Issued Passes', value: data.mawcha.issuedPasses, tone: 'text-emerald-700' },
              { label: 'Outside Campus', value: data.mawcha.outsideCampus, tone: 'text-sky-700' },
              { label: 'Returned', value: data.mawcha.returnedStudents, tone: 'text-slate-700' },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => onNavigate('mawcha')}
                className="text-left rounded-lg border border-slate-100 bg-slate-50/70 hover:bg-blue-50/60 hover:border-blue-200 p-3 transition-colors cursor-pointer"
              >
                <p className="text-[11px] font-medium text-slate-500">{item.label}</p>
                <p className={`mt-1 font-mono text-xl font-semibold tabular-nums ${item.tone}`}>{item.value}</p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Nightly Status Strip */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <p className="text-sm font-semibold text-slate-900 pb-3 border-b border-slate-100">
          Latest Nightly Attendance Breakdown <span className="font-normal text-slate-500">· {data.statsDate}</span>
        </p>
        <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 pt-3">
          {[
            { label: 'Present (ተገኝቷል)', v: data.nightlyStats.present, c: 'text-emerald-700' },
            { label: 'Absent (ቀርቷል)', v: data.nightlyStats.absent, c: 'text-rose-700' },
            { label: 'Permission (ፈቃድ)', v: data.nightlyStats.permission, c: 'text-sky-700' },
            { label: 'Sick (የታመመ)', v: data.nightlyStats.sick, c: 'text-amber-700' },
            { label: 'Late (ዘግይቶ የገባ)', v: data.nightlyStats.late, c: 'text-indigo-700' },
          ].map((s) => (
            <div key={s.label} className="py-2 sm:py-0 sm:px-4 first:sm:pl-0">
              <p className="text-xs text-slate-500">{s.label}</p>
              <p className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${s.c}`}>{s.v}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Assigned Block Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {data.assignedBlocks.map((b) => {
          const pct = b.active_students > 0 ? Math.round((b.recorded_today / b.active_students) * 100) : 100;
          return (
            <div key={b.id} className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    <span className="font-mono">{b.block_code}</span> · {b.name}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {b.gender} · Type {b.template_code} · {b.total_dorms} dorms · {b.total_beds} beds
                  </p>
                </div>
                <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums">
                  {b.recorded_today}/{b.active_students}
                </span>
              </div>
              <div>
                <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
                  <span>Today&apos;s nightly completion</span>
                  <span className="font-mono tabular-nums">{pct}%</span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                  <div className={`h-full rounded-full ${pct === 100 ? 'bg-emerald-600' : 'bg-brand-blue'}`} style={{ width: `${pct}%` }} />
                </div>
              </div>
              <div className="flex items-center gap-4 pt-1 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => onNavigate('attendance', { blockId: b.id })}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
                >
                  Open Attendance <ArrowRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('blocks', { blockId: b.id })}
                  className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Explore Floors &amp; Dorms
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Warning Alerts & Recent Notes */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="flex items-center gap-2 px-5 py-4 border-b border-slate-200">
            <AlertTriangle className="h-4 w-4 text-rose-600" />
            <h3 className="text-sm font-semibold text-slate-900">Students with Active Warnings</h3>
          </div>
          <div className="divide-y divide-slate-100">
            {data.warningStudents.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">No students in your blocks currently exceed the warning threshold.</p>
            ) : (
              data.warningStudents.map((w) => (
                <div key={w.id} className="px-5 py-3 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-slate-900">{w.full_name}</p>
                    <p className="text-xs text-slate-500">
                      <span className="font-mono">{w.student_id}</span> · {w.block_code} {w.room_number} ·{' '}
                      <span className="font-semibold text-rose-700">{w.absence_count} absent</span>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenNotice(w.id)}
                    className="text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
                  >
                    Notice
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Recent Store &amp; Proctor Office Notes</h3>
            <button
              type="button"
              onClick={() => onNavigate('notes')}
              className="text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
            >
              Add note
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {data.recentNotes.length === 0 ? (
              <p className="px-5 py-6 text-sm text-slate-500">No store or office notes recorded yet.</p>
            ) : (
              data.recentNotes.map((n) => (
                <div key={n.id} className="px-5 py-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-sm font-semibold text-slate-900">{n.title}</p>
                    <span className="font-mono text-xs text-slate-500 shrink-0">{n.block_code} · {n.note_type}</span>
                  </div>
                  <p className="text-xs text-slate-600 mt-1 line-clamp-2">{n.content}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Recent Submissions */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Recent Attendance Submissions</h3>
        </div>
        <div className="overflow-x-auto table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="px-4 py-2.5">Block</th>
                <th className="px-4 py-2.5">Date</th>
                <th className="px-4 py-2.5 text-right">Students</th>
                <th className="px-4 py-2.5">Submitted By</th>
                <th className="px-4 py-2.5 text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.recentSubmissions.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{s.block_code}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{s.attendance_date}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{s.total_students}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-700">{s.submitted_by_name} ({s.submitted_by_id})</td>
                  <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-500 tabular-nums">
                    {s.submitted_at.slice(0, 16).replace('T', ' ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
