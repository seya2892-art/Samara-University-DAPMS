import { useEffect, useState, type FormEvent } from 'react';
import { Download, Printer, Search, Database, Save } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import type { RoleName, WarningSettings } from '../types.ts';
import { AcademicCatalogModule } from './AcademicCatalogModule.tsx';

interface AuditRow {
  id: number;
  login_id: string;
  user_role?: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  ip_address: string;
  description: string;
  created_at: string;
}

const REPORT_CARDS = [
  { key: 'students', title: 'Student Registry List', desc: 'All assigned students, entry years (E.C.), colleges, departments, admission statuses, and bed assignments.', adminOnly: false },
  { key: 'batches', title: 'Batch Summary Report (by Entry Year)', desc: 'Grouped student counts, attendance totals, and active warnings per Ethiopian Calendar entry year.', adminOnly: false },
  { key: 'attendance_nightly', title: 'Nightly Attendance Sheet', desc: 'Single-date nightly attendance records with all 5 statuses and proctor remarks.', adminOnly: false },
  { key: 'attendance_monthly', title: 'Monthly Attendance Summary', desc: 'Per-student counts of Present, Absent, Permission, Sick, and Late nights.', adminOnly: false },
  { key: 'occupancy', title: 'Block Occupancy Report', desc: 'Bed capacity, occupied beds, available beds, and occupancy % per block.', adminOnly: false },
  { key: 'warnings', title: 'Attendance Warning Records', desc: 'Flagged students, entry years, absence counts, notice reference numbers, and issue dates.', adminOnly: false },
  { key: 'inventory', title: 'Dormitory Property Inventory', desc: 'Beds, lockers, charging sockets, and tables with good, damaged, and missing counts.', adminOnly: false },
  { key: 'issues', title: 'Facility Maintenance Issues', desc: 'Reported toilet, shower, fridge, electrical, and furniture issues with responsibility and status.', adminOnly: false },
  { key: 'gps_summary', title: 'GPS Attendance Verification Summary', desc: 'Nightly attendance submission GPS coordinates, accuracy (m), distance from block/campus, and verification status.', adminOnly: false },
  { key: 'proctors', title: 'Proctor Assignment Report', desc: 'All 68 proctor staff accounts, assigned blocks, submission counts, and last login.', adminOnly: true },
];

export function ReportsModule({ role }: { role: RoleName }) {
  const isAdmin = role === 'admin';
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [msg, setMsg] = useState<string | null>(null);

  const exportFile = async (type: string, format: 'csv' | 'xlsx') => {
    setMsg(null);
    try {
      await downloadAuthenticatedFile(`/api/export/${type}?format=${format}&date=${date}`, `dapms_${type}_${date}.${format}`);
      setMsg(`Downloaded ${type} (${format.toUpperCase()}).`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Reports &amp; Exports</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Generate real-time CSV, Excel (.xlsx), and print/PDF reports from the database
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs font-semibold text-slate-600">Report Date</label>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono" />
          <button
            type="button"
            onClick={() => window.print()}
            className="no-print inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5" /> Print Page
          </button>
        </div>
      </div>

      {msg && <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs text-sky-900">{msg}</div>}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {REPORT_CARDS.filter((c) => !c.adminOnly || isAdmin).map((c) => (
          <div key={c.key} className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900">{c.title}</h3>
              <p className="mt-1 text-xs text-slate-500 leading-relaxed">{c.desc}</p>
            </div>
            <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => exportFile(c.key, 'csv')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
              <button
                type="button"
                onClick={() => exportFile(c.key, 'xlsx')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" /> Excel (.xlsx)
              </button>
            </div>
          </div>
        ))}
      </div>

      {isAdmin && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Database className="h-5 w-5 text-brand-blue shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">Standalone MySQL 8.0+ Deployment Files</h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Download normalized MySQL 8.0+ schema (47 tables), clean production seed, v5/v6/v7/v8 migrations, and optional dev-only sample seed.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => downloadAuthenticatedFile('/api/download/sql/schema', 'dapms_schema.sql').catch(() => {})}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              schema.sql
            </button>
            <button
              type="button"
              onClick={() => downloadAuthenticatedFile('/api/download/sql/seed', 'dapms_seed.sql').catch(() => {})}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              seed.sql
            </button>
            <button
              type="button"
              onClick={() => downloadAuthenticatedFile('/api/download/sql/migration', 'dapms_001_v5_upgrade.sql').catch(() => {})}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              migration_v5.sql
            </button>
            <button
              type="button"
              onClick={() => downloadAuthenticatedFile('/api/download/sql/migration_v6', 'dapms_002_v6_admin_registration.sql').catch(() => {})}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              migration_v6.sql
            </button>
            <button
              type="button"
              onClick={() => downloadAuthenticatedFile('/api/download/sql/migration_v7', 'dapms_003_v7_roster_and_services.sql').catch(() => {})}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              migration_v7.sql
            </button>
            <button
              type="button"
              onClick={() => downloadAuthenticatedFile('/api/download/sql/migration_v8', 'dapms_004_v8_self_registration_workflow.sql').catch(() => {})}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              migration_v8.sql
            </button>
            <button
              type="button"
              onClick={() => downloadAuthenticatedFile('/api/download/sql/migration_v9', 'dapms_005_v9_su_data_and_mawcha.sql').catch(() => {})}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              migration_v9.sql
            </button>
            <button
              type="button"
              onClick={() => downloadAuthenticatedFile('/api/download/sql/migration_v10', 'dapms_006_v10_three_roles_and_mawcha.sql').catch(() => {})}
              className="rounded-lg border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 cursor-pointer"
            >
              migration_v10.sql
            </button>
            <button
              type="button"
              onClick={() => downloadAuthenticatedFile('/api/download/sql/seed_dev', 'dapms_seed_dev.sql').catch(() => {})}
              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer"
            >
              seed_dev.sql
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function AuditLogsModule() {
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [actions, setActions] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [action, setAction] = useState('');

  useEffect(() => {
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (action) params.set('action', action);
    apiRequest<{ logs: AuditRow[]; actions: string[] }>(`/api/audit-logs?${params.toString()}`)
      .then((res) => {
        setLogs(res.logs);
        setActions(res.actions);
      })
      .catch(() => {});
  }, [search, action]);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900 tracking-tight">System Audit Logs</h2>
        <p className="text-sm text-slate-500 mt-0.5">Immutable trail of logins, attendance changes, transfers, warnings, inventory updates, and exports</p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap gap-3">
        <div className="relative">
          <Search className="h-4 w-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search actor, description, or ID..."
            className="w-64 rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
          />
        </div>
        <select value={action} onChange={(e) => setAction(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs">
          <option value="">All Actions</option>
          {actions.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3">User ID</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Entity</th>
                <th className="px-4 py-3">Description</th>
                <th className="px-4 py-3">IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-2 font-mono text-[11px] text-slate-500 whitespace-nowrap tabular-nums">{l.created_at.slice(0, 19).replace('T', ' ')}</td>
                  <td className="px-4 py-2 font-mono text-xs font-semibold text-navy-900">{l.login_id}</td>
                  <td className="px-4 py-2 text-xs text-slate-600 capitalize">{l.user_role || 'system'}</td>
                  <td className="px-4 py-2 text-xs text-slate-700 whitespace-nowrap">{l.action}</td>
                  <td className="px-4 py-2 font-mono text-xs text-slate-600">{l.entity_type}{l.entity_id ? `:${l.entity_id}` : ''}</td>
                  <td className="px-4 py-2 text-xs text-slate-800">{l.description}</td>
                  <td className="px-4 py-2 font-mono text-[11px] text-slate-400">{l.ip_address}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function SettingsModule() {
  const [form, setForm] = useState<WarningSettings>({
    id: 1,
    mode: 'total',
    threshold: 3,
    academic_year: '2025/2026',
    semester: 'Semester II',
    university_name: 'Samara University',
    office_name: 'Office of Student Dormitory & Residence Affairs',
  });
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ settings: WarningSettings }>('/api/settings').then((res) => setForm(res.settings));
  }, []);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ newlyFlagged: number }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(form),
      });
      setFeedback(`Settings saved and warning engine re-evaluated (${res.newlyFlagged} new warning(s) generated).`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8 max-w-5xl">
      <div>
        <h2 className="text-xl font-bold text-slate-900 tracking-tight">Warning Rules, Academic Catalog &amp; Settings</h2>
        <p className="text-sm text-slate-500 mt-0.5">Configure automatic attendance warning thresholds, notice letterhead, and official Colleges/Departments/Programs</p>
      </div>

      {feedback && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{feedback}</div>}

      <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 text-sm">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Absence Counting Mode</label>
            <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as 'total' | 'consecutive' })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="total">Total Absences (default)</option>
              <option value="consecutive">Consecutive Absences</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Warning Threshold (trigger when &gt; N days)</label>
            <input type="number" min={1} max={30} value={form.threshold} onChange={(e) => setForm({ ...form, threshold: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono" />
            <p className="text-xs text-slate-500 mt-1">Default 3 → 0–3 normal, 4+ triggers Warning.</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Academic Year</label>
            <input value={form.academic_year} onChange={(e) => setForm({ ...form, academic_year: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Semester</label>
            <input value={form.semester} onChange={(e) => setForm({ ...form, semester: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Institution Name</label>
          <input value={form.university_name} onChange={(e) => setForm({ ...form, university_name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>

        <div>
          <label className="block text-xs font-semibold text-slate-700 mb-1">Issuing Office Name</label>
          <input value={form.office_name} onChange={(e) => setForm({ ...form, office_name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        </div>

        <p className="text-xs text-slate-500 pt-2 border-t border-slate-100">
          Policy note: Permission (ፈቃድ), Sick (የታመመ), Late (ዘግይቶ የገባ), and Present (ተገኝቷል) are never counted as Absent under any rule mode.
        </p>

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-navy-900 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-800 disabled:opacity-50 cursor-pointer"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? 'Saving...' : 'Save Settings & Re-evaluate Warnings'}
          </button>
        </div>
      </form>

      <div className="pt-2">
        <AcademicCatalogModule />
      </div>
    </div>
  );
}
