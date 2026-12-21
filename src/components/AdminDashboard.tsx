import { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { AlertTriangle, ArrowRight, FileText } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AuthUser } from '../types.ts';

interface AdminDashboardData {
  today: string;
  statsDate: string;
  kpis: {
    totalBlocks: number;
    femaleBlocks: number;
    maleBlocks: number;
    typeABlocks: number;
    typeBBlocks: number;
    totalStaff: number;
    proctorsOnly: number;
    totalStudents: number;
    totalDorms: number;
    totalBeds: number;
    occupiedBeds: number;
    availableBeds: number;
    occupancyRate: number;
    activeWarnings: number;
    openIssues: number;
    pendingRequests: number;
  };
  approvals: {
    pendingStudents: number;
    approvedStudents: number;
    rejectedRequests: number;
    pendingProctors: number;
    activeProctors: number;
    inactiveAccounts: number;
  };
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
  nightlyStats: {
    date: string;
    present: number;
    absent: number;
    permission: number;
    sick: number;
    late: number;
    total: number;
  };
  charts: {
    trend: Array<Record<string, string | number>>;
    blockAttendance: Array<Record<string, string | number>>;
    genderOccupancy: Array<{ gender: string; capacity: number; occupied: number }>;
    typeComparison: Array<{ type: string; blocks: number; dorms: number; beds: number }>;
    damageStats: Array<{ item: string; damaged: number; missing: number; total: number }>;
  };
  incompleteBlocks: Array<{
    id: number;
    block_code: string;
    name: string;
    gender: string;
    active_students: number;
    recorded_today: number;
  }>;
  warningStudents: Array<{
    id: number;
    notice_ref: string;
    absence_count: number;
    threshold_used: number;
    status: string;
    student_id: string;
    full_name: string;
    department: string;
    block_code: string;
    room_number: string;
  }>;
  recentActivity: Array<{
    id: number;
    login_id: string;
    action: string;
    entity_type: string;
    description: string;
    created_at: string;
  }>;
}

interface AdminDashboardProps {
  currentUser?: AuthUser | null;
  onNavigate: (tab: string, payload?: { blockId?: number }) => void;
  onOpenNotice: (warningId: number) => void;
}

export function AdminDashboard({ currentUser, onNavigate, onOpenNotice }: AdminDashboardProps) {
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<AdminDashboardData>('/api/dashboard/admin')
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load dashboard.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-white border border-slate-200 animate-pulse" />
          ))}
        </div>
        <div className="h-72 rounded-xl bg-white border border-slate-200 animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">
        {error || 'Failed to load dashboard data.'}
      </div>
    );
  }

  const { kpis, nightlyStats, charts } = data;

  const primaryKpis = [
    { label: 'Total Blocks', value: kpis.totalBlocks, sub: `${kpis.femaleBlocks} Female · ${kpis.maleBlocks} Male` },
    { label: 'Block Templates', value: `${kpis.typeABlocks} / ${kpis.typeBBlocks}`, sub: `Type A (51) · Type B (69)` },
    { label: 'Total Dorm Rooms', value: kpis.totalDorms.toLocaleString(), sub: `Special rooms excluded` },
    { label: 'Total Bed Capacity', value: kpis.totalBeds.toLocaleString(), sub: `${kpis.occupiedBeds} occupied · ${kpis.availableBeds.toLocaleString()} free` },
    { label: 'Active Students', value: kpis.totalStudents.toLocaleString(), sub: `Occupancy rate ${kpis.occupancyRate}%` },
    { label: 'Staff Accounts', value: kpis.totalStaff, sub: `${kpis.proctorsOnly} Proctors + 1 Admin` },
    { label: 'Active Warnings', value: kpis.activeWarnings, sub: 'Exceeding absence threshold', alert: kpis.activeWarnings > 0 },
    { label: 'Facility Issues', value: kpis.openIssues, sub: `${kpis.pendingRequests} pending leave requests`, warn: kpis.openIssues > 0 },
  ];

  const nightlyCards = [
    { label: 'Present', am: 'ተገኝቷል', value: nightlyStats.present, tone: 'text-emerald-700' },
    { label: 'Absent', am: 'ቀርቷል', value: nightlyStats.absent, tone: 'text-rose-700' },
    { label: 'Permission', am: 'ፈቃድ', value: nightlyStats.permission, tone: 'text-sky-700' },
    { label: 'Sick', am: 'የታመመ', value: nightlyStats.sick, tone: 'text-amber-700' },
    { label: 'Late', am: 'ዘግይቶ የገባ', value: nightlyStats.late, tone: 'text-indigo-700' },
  ];

  return (
    <div className="space-y-6">
      {/* Header strip */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">University Residence Overview</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Signed in as <span className="font-medium text-slate-700">{currentUser?.full_name || 'Administrator'}</span> · Live database metrics across all 25 blocks · Date: <span className="font-mono text-slate-700">{nightlyStats.date}</span>
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('attendance')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-navy-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Take Nightly Attendance
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Export Reports
          </button>
        </div>
      </div>

      {/* Main KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {primaryKpis.map((item) => (
          <div key={item.label} className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
            <p className="text-xs font-medium text-slate-500">{item.label}</p>
            <p
              className={`mt-2 font-mono text-2xl font-semibold tabular-nums tracking-tight ${
                item.alert ? 'text-rose-700' : item.warn ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {item.value}
            </p>
            <p className="mt-1 text-xs text-slate-500">{item.sub}</p>
          </div>
        ))}
      </div>

      {/* Account Approvals & Registry Status */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-100">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Account Approvals &amp; Registry Status</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              All student registrations and proctor activations require Admin approval before sign-in.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('approvals')}
            className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
          >
            Review Approvals <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pt-4">
          {[
            { label: 'Pending Student Approvals', value: data.approvals.pendingStudents, tone: data.approvals.pendingStudents > 0 ? 'text-amber-700' : 'text-slate-900' },
            { label: 'Approved Students', value: data.approvals.approvedStudents, tone: 'text-emerald-700' },
            { label: 'Rejected Requests', value: data.approvals.rejectedRequests, tone: data.approvals.rejectedRequests > 0 ? 'text-rose-700' : 'text-slate-900' },
            { label: 'Pending Proctor Activations', value: data.approvals.pendingProctors, tone: data.approvals.pendingProctors > 0 ? 'text-amber-700' : 'text-slate-900' },
            { label: 'Active Proctors', value: data.approvals.activeProctors, tone: 'text-blue-700' },
            { label: 'Inactive Accounts', value: data.approvals.inactiveAccounts, tone: 'text-slate-700' },
          ].map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => onNavigate('approvals')}
              className="text-left rounded-lg border border-slate-100 bg-slate-50/70 hover:bg-blue-50/60 hover:border-blue-200 p-3 transition-colors cursor-pointer"
            >
              <p className="text-[11px] font-medium text-slate-500 leading-snug">{item.label}</p>
              <p className={`mt-1.5 font-mono text-xl font-semibold tabular-nums ${item.tone}`}>{item.value}</p>
            </button>
          ))}
        </div>
      </div>

      {/* Mawcha Exit Pass (መውጫ) Live Overview */}
      {data.mawcha && (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-slate-100">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Mawcha Exit Passes (መውጫ)</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Live counts from requests, property-cleared issued passes, recorded exits, and dormitory returns.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('mawcha')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
            >
              Open Mawcha <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 pt-4">
            {[
              { label: 'Total Requests', value: data.mawcha.totalRequests, tone: 'text-slate-900' },
              { label: 'Pending', value: data.mawcha.pendingRequests, tone: data.mawcha.pendingRequests > 0 ? 'text-amber-700' : 'text-slate-900' },
              { label: 'Issued', value: data.mawcha.issuedPasses, tone: 'text-emerald-700' },
              { label: 'Outside Campus', value: data.mawcha.outsideCampus, tone: 'text-sky-700' },
              { label: 'Returned', value: data.mawcha.returnedStudents, tone: 'text-slate-700' },
              { label: 'Rejected', value: data.mawcha.rejectedRequests, tone: 'text-rose-700' },
              { label: 'Cancelled', value: data.mawcha.cancelledPasses, tone: 'text-rose-600' },
              { label: 'Expired', value: data.mawcha.expiredPasses, tone: 'text-amber-600' },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => onNavigate('mawcha')}
                className="text-left rounded-lg border border-slate-100 bg-slate-50/70 hover:bg-blue-50/60 hover:border-blue-200 p-3 transition-colors cursor-pointer"
              >
                <p className="text-[10px] font-medium text-slate-500 leading-snug truncate">{item.label}</p>
                <p className={`mt-1.5 font-mono text-xl font-semibold tabular-nums ${item.tone}`}>{item.value}</p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Nightly Attendance Breakdown */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-4 border-b border-slate-100">
          <h3 className="text-sm font-semibold text-slate-900">
            Nightly Attendance Snapshot <span className="font-normal text-slate-500">· {nightlyStats.date} ({nightlyStats.total} recorded)</span>
          </h3>
          <button
            type="button"
            onClick={() => onNavigate('blocks')}
            className="text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
          >
            Explore all 25 blocks
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 pt-4">
          {nightlyCards.map((c) => (
            <div key={c.label} className="py-2 sm:py-0 sm:px-4 first:sm:pl-0 last:sm:pr-0">
              <p className="text-xs text-slate-500">
                {c.label} <span className="text-slate-400">({c.am})</span>
              </p>
              <p className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${c.tone}`}>{c.value}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Charts Row 1 */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">Nightly Attendance Trend</h3>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={charts.trend} margin={{ top: 5, right: 12, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#64748b' }} tickFormatter={(v) => String(v).slice(5)} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#cbd5e1' }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="Present" stroke="#059669" strokeWidth={2} dot={{ r: 2.5 }} />
                <Line type="monotone" dataKey="Absent" stroke="#dc2626" strokeWidth={2} dot={{ r: 2.5 }} />
                <Line type="monotone" dataKey="Late" stroke="#4f46e5" strokeWidth={1.75} dot={false} />
                <Line type="monotone" dataKey="Permission" stroke="#0284c7" strokeWidth={1.75} dot={false} />
                <Line type="monotone" dataKey="Sick" stroke="#d97706" strokeWidth={1.75} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">Attendance by Block (Latest Full Session)</h3>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.blockAttendance} margin={{ top: 5, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="block" tick={{ fontSize: 10, fill: '#64748b' }} interval={1} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#cbd5e1' }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="Present" stackId="a" fill="#0f2140" />
                <Bar dataKey="ExcusedOrLate" name="Permission/Sick/Late" stackId="a" fill="#0891b2" />
                <Bar dataKey="Absent" stackId="a" fill="#dc2626" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Charts Row 2: Occupancy & Damage */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">Female vs Male Bed Capacity</h3>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.genderOccupancy} margin={{ top: 5, right: 8, left: -10, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="gender" tick={{ fontSize: 11, fill: '#475569' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#cbd5e1' }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="capacity" name="Total Capacity" fill="#cbd5e1" radius={[4, 4, 0, 0]} />
                <Bar dataKey="occupied" name="Occupied Beds" fill="#1d4ed8" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">Type A vs Type B Structure</h3>
          <div className="space-y-4 pt-2">
            {charts.typeComparison.map((t) => (
              <div key={t.type} className="pb-4 border-b border-slate-100 last:border-b-0 last:pb-0">
                <div className="flex items-baseline justify-between">
                  <p className="text-sm font-semibold text-slate-900">Block Type {t.type}</p>
                  <span className="font-mono text-xs text-slate-600 tabular-nums">{t.blocks} blocks</span>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-4 text-xs">
                  <div>
                    <p className="text-slate-500">Dorm Rooms</p>
                    <p className="font-mono text-base font-semibold text-slate-900 tabular-nums">{Number(t.dorms).toLocaleString()}</p>
                  </div>
                  <div>
                    <p className="text-slate-500">Bed Capacity</p>
                    <p className="font-mono text-base font-semibold text-navy-900 tabular-nums">{Number(t.beds).toLocaleString()}</p>
                  </div>
                </div>
                <p className="mt-1.5 text-xs text-slate-500">
                  {t.type === 'A' ? '17 dorms/floor · 5 toilets · 3 showers · 1 table/dorm' : '23 dorms/floor · 6 toilets · 6 showers · 2 tables/dorm'}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">Property Damage &amp; Missing Counts</h3>
          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={charts.damageStats} margin={{ top: 5, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="item" tick={{ fontSize: 10, fill: '#475569' }} tickFormatter={(v) => String(v).split(' ')[0]} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} allowDecimals={false} />
                <Tooltip contentStyle={{ fontSize: 12, borderRadius: 8, borderColor: '#cbd5e1' }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar dataKey="damaged" name="Damaged" fill="#d97706" radius={[4, 4, 0, 0]} />
                <Bar dataKey="missing" name="Missing" fill="#dc2626" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Tables Row: Warning Students & Incomplete Blocks */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-600" />
              <h3 className="text-sm font-semibold text-slate-900">Active Warning Students</h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('warnings')}
              className="text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
            >
              Manage all
            </button>
          </div>
          <div className="overflow-x-auto table-scroll">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Student</th>
                  <th className="px-4 py-2.5">Block / Dorm</th>
                  <th className="px-4 py-2.5 text-right">Absent</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Notice</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.warningStudents.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500 text-xs">
                      No active warnings currently flagged.
                    </td>
                  </tr>
                ) : (
                  data.warningStudents.map((w) => (
                    <tr key={w.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5">
                        <p className="font-medium text-slate-900">{w.full_name}</p>
                        <p className="font-mono text-xs text-slate-500">{w.student_id}</p>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-700">
                        {w.block_code} · {w.room_number}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold text-rose-700 tabular-nums">
                        {w.absence_count}
                      </td>
                      <td className="px-4 py-2.5 text-xs font-medium text-rose-700">{w.status}</td>
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => onOpenNotice(w.id)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          View
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Pending Nightly Attendance ({data.today})</h3>
            <span className="font-mono text-xs text-slate-500 tabular-nums">{data.incompleteBlocks.length} blocks</span>
          </div>
          <div className="max-h-72 overflow-y-auto table-scroll divide-y divide-slate-100">
            {data.incompleteBlocks.length === 0 ? (
              <p className="px-5 py-6 text-sm text-emerald-700">All blocks have completed today&apos;s nightly attendance.</p>
            ) : (
              data.incompleteBlocks.map((b) => (
                <div key={b.id} className="px-5 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50">
                  <div>
                    <p className="text-sm font-medium text-slate-900">
                      <span className="font-mono font-semibold">{b.block_code}</span> · {b.gender}
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {b.recorded_today} of {b.active_students} recorded
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('attendance', { blockId: b.id })}
                    className="text-xs font-semibold text-brand-blue hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Record
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Recent Proctor / System Activity */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Recent Proctor &amp; System Activity</h3>
          <button
            type="button"
            onClick={() => onNavigate('audit')}
            className="text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
          >
            Full audit log
          </button>
        </div>
        <div className="overflow-x-auto table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="px-4 py-2.5">Actor</th>
                <th className="px-4 py-2.5">Action</th>
                <th className="px-4 py-2.5">Description</th>
                <th className="px-4 py-2.5 text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.recentActivity.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2 font-mono text-xs font-semibold text-slate-800 whitespace-nowrap">{log.login_id}</td>
                  <td className="px-4 py-2 text-xs text-slate-600 whitespace-nowrap">{log.action.replace(/_/g, ' ')}</td>
                  <td className="px-4 py-2 text-xs text-slate-700">{log.description}</td>
                  <td className="px-4 py-2 font-mono text-xs text-slate-500 text-right whitespace-nowrap tabular-nums">
                    {log.created_at.slice(0, 16).replace('T', ' ')}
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
