import { useEffect, useState } from 'react';
import { Search, FileText, Download, CheckCircle2 } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import type { RoleName, WarningSettings } from '../types.ts';

interface WarningRow {
  id: number;
  notice_ref: string;
  student_id: string;
  entry_year?: number;
  full_name: string;
  department: string;
  block_code: string;
  room_number: string;
  absence_count: number;
  threshold_used: number;
  status: 'Active' | 'Notice Issued' | 'Resolved';
  notice_issued_at: string | null;
  issued_by_name: string | null;
  created_at: string;
}

export function WarningsModule({ role, onOpenNotice }: { role: RoleName; onOpenNotice: (id: number) => void }) {
  const isAdmin = role === 'admin';
  const [warnings, setWarnings] = useState<WarningRow[]>([]);
  const [settings, setSettings] = useState<WarningSettings | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (status) params.set('status', status);
    apiRequest<{ warnings: WarningRow[]; settings: WarningSettings }>(`/api/warnings?${params.toString()}`)
      .then((res) => {
        setWarnings(res.warnings);
        setSettings(res.settings);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, status]);

  const handleIssue = async (id: number) => {
    await apiRequest(`/api/warnings/${id}/issue-notice`, { method: 'POST' });
    setFeedback('Official warning notice issued and logged.');
    load();
    onOpenNotice(id);
  };

  const handleResolve = async (id: number) => {
    await apiRequest(`/api/warnings/${id}/resolve`, { method: 'PATCH' });
    setFeedback('Warning marked as resolved.');
    load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Automatic Attendance Warning Management</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Active Rule: <span className="font-semibold text-slate-800">{settings?.mode === 'consecutive' ? 'Consecutive' : 'Total'} Absent &gt; {settings?.threshold ?? 3} days</span> · Permission, Sick, Late &amp; Present are excluded
          </p>
        </div>
        <button
          type="button"
          onClick={() => downloadAuthenticatedFile('/api/export/warnings?format=csv', 'warnings.csv').catch(() => {})}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer self-start sm:self-auto"
        >
          <Download className="h-3.5 w-3.5" /> Export Warnings CSV
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search className="h-4 w-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ID, name, or notice ref..."
            className="w-60 rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
          />
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs">
          <option value="">All Statuses</option>
          <option value="Active">Active (Pending Notice)</option>
          <option value="Notice Issued">Notice Issued</option>
          <option value="Resolved">Resolved</option>
        </select>
      </div>

      {feedback && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{feedback}</div>}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="px-4 py-3">Notice Ref</th>
                <th className="px-4 py-3">Student</th>
                <th className="px-4 py-3">Department</th>
                <th className="px-4 py-3">Block / Dorm</th>
                <th className="px-4 py-3 text-right">Absent Days</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Issued Date</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-500">Loading warning records...</td></tr>
              ) : warnings.length === 0 ? (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-500">No warnings match the selected filter.</td></tr>
              ) : (
                warnings.map((w) => (
                  <tr key={w.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-navy-900">{w.notice_ref}</td>
                    <td className="px-4 py-2.5">
                      <p className="text-xs font-semibold text-slate-900">{w.full_name}</p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {w.student_id}{w.entry_year ? ` · ${w.entry_year} E.C.` : ''}
                      </p>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{w.department}</td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{w.block_code} · {w.room_number}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs font-bold text-rose-700 tabular-nums">{w.absence_count}</td>
                    <td className="px-4 py-2.5 text-xs font-semibold">
                      <span className={w.status === 'Resolved' ? 'text-emerald-700' : w.status === 'Notice Issued' ? 'text-amber-700' : 'text-rose-700'}>
                        {w.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{w.notice_issued_at || '—'}</td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                      <button type="button" onClick={() => onOpenNotice(w.id)} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline cursor-pointer">
                        <FileText className="h-3.5 w-3.5" /> Notice
                      </button>
                      {isAdmin && w.status === 'Active' && (
                        <button type="button" onClick={() => handleIssue(w.id)} className="text-xs font-semibold text-navy-900 hover:underline cursor-pointer">
                          Issue
                        </button>
                      )}
                      {isAdmin && w.status !== 'Resolved' && (
                        <button type="button" onClick={() => handleResolve(w.id)} className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline cursor-pointer">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Resolve
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
