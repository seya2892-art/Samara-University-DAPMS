import { useEffect, useState, type FormEvent } from 'react';
import { Search, X, Shield, Download, UserPlus, Upload } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import type { AuthUser } from '../types.ts';

interface ProctorRow {
  id: number;
  staff_code: string;
  full_name: string;
  email: string;
  phone: string;
  office_room: string;
  status: 'Active' | 'Inactive';
  is_registered?: number;
  is_activated?: number;
  approval_status?: string;
  activated_at?: string | null;
  last_login_at: string | null;
  submission_count: number;
  notes: string;
  assigned_blocks: Array<{ id: number; block_code: string; gender: string }>;
}

interface RegistryRow {
  id: number;
  staff_code: string;
  full_name: string;
  email: string;
  phone: string;
  office_room: string;
  status: 'Pre-Approved' | 'Requested' | 'Active' | 'Inactive';
  approval_status: string | null;
  last_login_at: string | null;
  updated_at?: string;
}

export function ProctorsModule({ currentUser }: { currentUser?: AuthUser | null }) {
  const [viewTab, setViewTab] = useState<'accounts' | 'registry'>('accounts');
  const [proctors, setProctors] = useState<ProctorRow[]>([]);
  const [registry, setRegistry] = useState<RegistryRow[]>([]);
  const [regStatusFilter, setRegStatusFilter] = useState('');
  const [allBlocks, setAllBlocks] = useState<Array<{ id: number; block_code: string; gender: string }>>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Edit modal
  const [editing, setEditing] = useState<ProctorRow | null>(null);
  const [selectedBlocks, setSelectedBlocks] = useState<number[]>([]);
  const [editProfile, setEditProfile] = useState({
    full_name: '',
    phone: '',
    office_room: '',
    status: 'Active' as 'Active' | 'Inactive',
    new_password: '',
  });

  // Add Proctor modal
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState({
    staff_code: '',
    full_name: '',
    email: '',
    phone: '',
    office_room: '',
    notes: '',
  });
  const [addErr, setAddErr] = useState<string | null>(null);

  // Bulk Import modal
  const [showImport, setShowImport] = useState(false);
  const [importCsv, setImportCsv] = useState(
    'staff_code,full_name,email,phone,office_room\nPRC-001,Full Name Here,prc001@su.edu.et,+251900000001,B1-TERI'
  );
  const [importErr, setImportErr] = useState<string | null>(null);

  const load = () => {
    setLoading(true);
    Promise.all([
      apiRequest<{ proctors: ProctorRow[]; blocks: Array<{ id: number; block_code: string; gender: string }> }>('/api/proctors'),
      apiRequest<{ registry: RegistryRow[] }>('/api/proctors/registry').catch(() => ({ registry: [] })),
    ])
      .then(([res, regRes]) => {
        setProctors(res.proctors);
        setAllBlocks(res.blocks);
        setRegistry(regRes.registry || []);
      })
      .finally(() => setLoading(false));
  };

  const toggleRegistryStatus = async (row: RegistryRow, nextStatus: 'Pre-Approved' | 'Inactive') => {
    try {
      await apiRequest(`/api/proctors/registry/${encodeURIComponent(row.staff_code)}`, {
        method: 'PUT',
        body: JSON.stringify({ status: nextStatus }),
      });
      setFeedback({ type: 'ok', text: `Updated ${row.staff_code} status to ${nextStatus}.` });
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to update registry entry.' });
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openEdit = (p: ProctorRow) => {
    setEditing(p);
    setSelectedBlocks(p.assigned_blocks.map((b) => b.id));
    setEditProfile({
      full_name: p.full_name,
      phone: p.phone || '',
      office_room: p.office_room || '',
      status: p.status,
      new_password: '',
    });
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    try {
      await apiRequest(`/api/proctors/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify(editProfile),
      });
      await apiRequest(`/api/proctors/${editing.id}/blocks`, {
        method: 'POST',
        body: JSON.stringify({ block_ids: selectedBlocks }),
      });
      setFeedback({ type: 'ok', text: `Updated profile and block assignments for ${editing.staff_code}.` });
      setEditing(null);
      load();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update proctor.' });
    }
  };

  const handleAddProctor = async (e: FormEvent) => {
    e.preventDefault();
    setAddErr(null);
    try {
      await apiRequest('/api/proctors', {
        method: 'POST',
        body: JSON.stringify(addForm),
      });
      setFeedback({
        type: 'ok',
        text: `Authorized proctor ID ${addForm.staff_code.toUpperCase()} added. They can now request account activation for Admin approval.`,
      });
      setAddForm({ staff_code: '', full_name: '', email: '', phone: '', office_room: '', notes: '' });
      setShowAdd(false);
      load();
    } catch (err) {
      setAddErr(err instanceof Error ? err.message : 'Failed to add proctor.');
    }
  };

  const handleImportProctors = async (e: FormEvent) => {
    e.preventDefault();
    setImportErr(null);
    try {
      const res = await apiRequest<{ ok: boolean; created: number; skipped: number; errors: string[] }>('/api/proctors/import', {
        method: 'POST',
        body: JSON.stringify({ csv: importCsv }),
      });
      setFeedback({
        type: 'ok',
        text: `Proctor import complete: ${res.created} added, ${res.skipped} skipped${res.errors.length ? `, ${res.errors.length} error(s)` : ''}.`,
      });
      if (res.errors.length === 0) {
        setShowImport(false);
      } else {
        setImportErr(res.errors.join(' '));
      }
      load();
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : 'Bulk import failed.');
    }
  };

  const toggleBlock = (id: number) => {
    setSelectedBlocks((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const filtered = proctors.filter((p) => {
    if (!search.trim()) return true;
    const q = search.trim().toLowerCase();
    return (
      p.staff_code.toLowerCase().includes(q) ||
      p.full_name.toLowerCase().includes(q) ||
      p.assigned_blocks.some((b) => b.block_code.toLowerCase().includes(q))
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Proctor Accounts &amp; Block Assignments</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            Authorize official Proctor IDs (PRC-001 through PRC-068) and assign dormitory blocks. New proctors must request activation and receive Admin approval.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Proctor ID, name, or block..."
              className="w-56 rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-xs focus:border-brand-blue focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => downloadAuthenticatedFile('/api/export/proctors?format=csv', 'proctors.csv').catch(() => {})}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
          <button
            type="button"
            onClick={() => { setShowImport(true); setImportErr(null); }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5" /> Bulk Import IDs
          </button>
          <button
            type="button"
            onClick={() => { setShowAdd(true); setAddErr(null); }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer"
          >
            <UserPlus className="h-3.5 w-3.5" /> Add Proctor
          </button>
        </div>
      </div>

      {/* Admin Header Row */}
      <div className="bg-navy-900 text-white rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Shield className="h-5 w-5 text-sky-300 shrink-0" />
          <div>
            <p className="text-sm font-semibold">
              {currentUser?.full_name || 'Administrator'}
              {currentUser?.login_id ? (
                <> — <span className="font-mono">{currentUser.login_id}</span></>
              ) : null}
            </p>
            <p className="text-xs text-slate-300">Administrator access across all 25 blocks (Female B1–B10 &amp; Male B11–B25)</p>
          </div>
        </div>
        <span className="text-xs font-mono text-sky-200">
          {proctors.filter((p) => p.status === 'Active' && (p.is_registered === 1 || p.is_activated === 1)).length} active / {proctors.length} registered
        </span>
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            onClick={() => setViewTab('accounts')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              viewTab === 'accounts' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Activated / Rostered Accounts ({proctors.length})
          </button>
          <button
            type="button"
            onClick={() => setViewTab('registry')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
              viewTab === 'registry' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Pre-Approved ID Registry ({registry.length})
          </button>
        </div>
        {viewTab === 'registry' && (
          <select
            value={regStatusFilter}
            onChange={(e) => setRegStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
          >
            <option value="">All Statuses</option>
            <option value="Pre-Approved">Pre-Approved</option>
            <option value="Requested">Requested</option>
            <option value="Active">Active</option>
            <option value="Inactive">Inactive</option>
          </select>
        )}
      </div>

      {viewTab === 'registry' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto table-scroll">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="px-4 py-3">Proctor ID</th>
                  <th className="px-4 py-3">Name / Contact</th>
                  <th className="px-4 py-3">Registry Status</th>
                  <th className="px-4 py-3">Approval</th>
                  <th className="px-4 py-3">Updated</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {registry
                  .filter((r) => {
                    if (regStatusFilter && r.status !== regStatusFilter) return false;
                    if (search.trim()) {
                      const q = search.trim().toLowerCase();
                      return (
                        r.staff_code.toLowerCase().includes(q) ||
                        (r.full_name || '').toLowerCase().includes(q) ||
                        (r.email || '').toLowerCase().includes(q)
                      );
                    }
                    return true;
                  })
                  .map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2 font-mono text-xs font-semibold text-navy-900">{r.staff_code}</td>
                      <td className="px-4 py-2 text-xs">
                        <p className="font-medium text-slate-800">{r.full_name || <span className="text-slate-400">Unassigned slot</span>}</p>
                        <p className="text-[11px] text-slate-500">{r.email || '—'}</p>
                      </td>
                      <td className="px-4 py-2 text-xs font-semibold">
                        <span
                          className={
                            r.status === 'Active'
                              ? 'text-emerald-700'
                              : r.status === 'Requested'
                                ? 'text-amber-700'
                                : r.status === 'Inactive'
                                  ? 'text-rose-700'
                                  : 'text-sky-700'
                          }
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-xs text-slate-600">{r.approval_status || '—'}</td>
                      <td className="px-4 py-2 font-mono text-[11px] text-slate-500">{r.updated_at ? r.updated_at.slice(0, 10) : '—'}</td>
                      <td className="px-4 py-2 text-right">
                        {r.status === 'Inactive' ? (
                          <button type="button" onClick={() => toggleRegistryStatus(r, 'Pre-Approved')} className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer">
                            Restore
                          </button>
                        ) : (
                          <button type="button" onClick={() => toggleRegistryStatus(r, 'Inactive')} className="text-xs font-semibold text-rose-700 hover:underline cursor-pointer">
                            Deactivate
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto table-scroll">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="px-4 py-3">Staff ID</th>
                <th className="px-4 py-3">Full Name</th>
                <th className="px-4 py-3">Assigned Block(s)</th>
                <th className="px-4 py-3">Office</th>
                <th className="px-4 py-3 text-right">Submissions</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Last Login</th>
                <th className="px-4 py-3 text-right">Manage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-xs text-slate-500">Loading proctor accounts...</td></tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-xs text-slate-500">
                    No authorized proctor records found yet. Click <strong>Add Proctor</strong> or <strong>Bulk Import IDs</strong> to register official staff.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-xs font-semibold text-navy-900">{p.staff_code}</td>
                    <td className="px-4 py-2.5">
                      <p className="text-xs font-semibold text-slate-900">{p.full_name}</p>
                      <p className="text-[11px] text-slate-500">{p.phone || p.email}</p>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-800">
                      {p.assigned_blocks.length > 0 ? p.assigned_blocks.map((b) => b.block_code).join(', ') : <span className="text-slate-400">Reserve / Unassigned</span>}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{p.office_room || '—'}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{p.submission_count}</td>
                    <td className="px-4 py-2.5 text-xs font-medium">
                      <span className={p.status === 'Active' ? 'text-emerald-700' : 'text-rose-700'}>{p.status}</span>
                      {(p.is_registered === 0 || p.is_activated === 0) && (
                        <p className="text-[11px] text-amber-700 font-normal">
                          {p.approval_status === 'REJECTED' ? 'Rejected' : 'Pending activation'}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {p.last_login_at ? p.last_login_at.slice(0, 16).replace('T', ' ') : 'Never'}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button type="button" onClick={() => openEdit(p)} className="text-xs font-semibold text-brand-blue hover:underline cursor-pointer">
                        Assign / Edit
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Add Single Proctor Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Add Authorized Proctor</h3>
                <p className="text-xs text-slate-500">Creates a pending staff ID that can request activation via the Proctor portal.</p>
              </div>
              <button type="button" onClick={() => setShowAdd(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            {addErr && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{addErr}</div>}
            <form onSubmit={handleAddProctor} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Proctor ID</label>
                  <input
                    required
                    value={addForm.staff_code}
                    onChange={(e) => setAddForm({ ...addForm, staff_code: e.target.value })}
                    placeholder="PRC-001"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Office Room</label>
                  <input
                    value={addForm.office_room}
                    onChange={(e) => setAddForm({ ...addForm, office_room: e.target.value })}
                    placeholder="B1-TERI"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Full Name</label>
                <input
                  required
                  value={addForm.full_name}
                  onChange={(e) => setAddForm({ ...addForm, full_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Institutional Email</label>
                  <input
                    type="email"
                    value={addForm.email}
                    onChange={(e) => setAddForm({ ...addForm, email: e.target.value })}
                    placeholder="name@su.edu.et"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Phone</label>
                  <input
                    value={addForm.phone}
                    onChange={(e) => setAddForm({ ...addForm, phone: e.target.value })}
                    placeholder="+2519..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Notes (optional)</label>
                <input
                  value={addForm.notes}
                  onChange={(e) => setAddForm({ ...addForm, notes: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={() => setShowAdd(false)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white hover:bg-navy-800 cursor-pointer">Save Proctor</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Import Proctors Modal */}
      {showImport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-xl bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">Bulk Import Authorized Proctor IDs</h3>
                <p className="text-xs text-slate-500">CSV format: <code className="font-mono">staff_code,full_name,email,phone,office_room</code></p>
              </div>
              <button type="button" onClick={() => setShowImport(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            {importErr && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{importErr}</div>}
            <form onSubmit={handleImportProctors} className="space-y-3 text-xs">
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  file.text().then((txt) => setImportCsv(txt));
                }}
                className="block text-xs text-slate-600"
              />
              <textarea
                rows={7}
                required
                value={importCsv}
                onChange={(e) => setImportCsv(e.target.value)}
                className="w-full rounded-lg border border-slate-300 p-3 font-mono text-xs focus:border-brand-blue focus:outline-none"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowImport(false)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white hover:bg-navy-800 cursor-pointer">Import Proctors</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Proctor & Assign Blocks Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl bg-white rounded-xl border border-slate-200 p-6 my-8">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Manage Proctor — <span className="font-mono">{editing.staff_code}</span></h3>
                <p className="text-xs text-slate-500">Proctors may be assigned to one or more blocks; history is preserved automatically.</p>
              </div>
              <button type="button" onClick={() => setEditing(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>

            <form onSubmit={handleSave} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Full Name</label>
                  <input required value={editProfile.full_name} onChange={(e) => setEditProfile({ ...editProfile, full_name: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Phone</label>
                  <input value={editProfile.phone} onChange={(e) => setEditProfile({ ...editProfile, phone: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Office Room</label>
                  <input value={editProfile.office_room} onChange={(e) => setEditProfile({ ...editProfile, office_room: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Account Status</label>
                  <select value={editProfile.status} onChange={(e) => setEditProfile({ ...editProfile, status: e.target.value as 'Active' | 'Inactive' })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive (revokes access)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Reset Password (optional, min 8 chars — forces change on next login)</label>
                <input type="password" value={editProfile.new_password} onChange={(e) => setEditProfile({ ...editProfile, new_password: e.target.value })} placeholder="Leave blank to keep existing password" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>

              <div>
                <p className="font-semibold text-slate-700 mb-2">Assigned Dormitory Blocks ({selectedBlocks.length} selected)</p>
                <div className="grid grid-cols-5 sm:grid-cols-5 gap-1.5">
                  {allBlocks.map((b) => {
                    const checked = selectedBlocks.includes(b.id);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => toggleBlock(b.id)}
                        className={`rounded-lg border px-2 py-2 font-mono text-xs font-semibold transition-colors cursor-pointer ${
                          checked ? 'border-brand-blue bg-blue-50 text-brand-blue' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {b.block_code} <span className="font-sans font-normal text-[10px]">({b.gender[0]})</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white hover:bg-navy-800 cursor-pointer">Save Changes</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
