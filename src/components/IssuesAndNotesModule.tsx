import { useEffect, useState, type FormEvent } from 'react';
import { Plus, X, Download } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import type { BlockSummary } from '../types.ts';

interface IssueRow {
  id: number;
  category: string;
  block_code: string;
  floor_number: number | null;
  location_detail: string;
  description: string;
  assigned_responsibility?: string;
  priority: string;
  status: 'Open' | 'In Progress' | 'Resolved';
  report_date: string;
  reported_by_name: string;
  reported_by_id: string;
}

interface NoteRow {
  id: number;
  block_code: string;
  note_type: 'Store Room' | 'Proctor Office';
  title: string;
  content: string;
  author_name: string;
  created_at: string;
}

interface LeaveRequestRow {
  id: number;
  student_id: string;
  full_name: string;
  department: string;
  block_code: string;
  room_number: string;
  request_type: 'Permission' | 'Sick';
  start_date: string;
  end_date: string;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  review_note: string;
  reviewer_name: string | null;
}

export function IssuesAndNotesModule({ initialTab = 'issues' }: { initialTab?: 'issues' | 'notes' | 'requests' }) {
  const [tab, setTab] = useState<'issues' | 'notes' | 'requests'>(initialTab);
  const [blocks, setBlocks] = useState<BlockSummary[]>([]);
  const [issues, setIssues] = useState<IssueRow[]>([]);
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [requests, setRequests] = useState<LeaveRequestRow[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const [showNewIssue, setShowNewIssue] = useState(false);
  const [issueForm, setIssueForm] = useState({
    block_id: '',
    floor_number: '1',
    category: 'Toilet',
    location_detail: '',
    description: '',
    assigned_responsibility: 'Maintenance Office',
    priority: 'Medium',
  });

  const [showNewNote, setShowNewNote] = useState(false);
  const [noteForm, setNoteForm] = useState({ block_id: '', note_type: 'Store Room', title: '', content: '' });

  useEffect(() => {
    apiRequest<{ blocks: BlockSummary[] }>('/api/blocks').then((res) => {
      setBlocks(res.blocks);
      if (res.blocks.length > 0) {
        const def = String(res.blocks[0].id);
        setIssueForm((f) => ({ ...f, block_id: f.block_id || def }));
        setNoteForm((f) => ({ ...f, block_id: f.block_id || def }));
      }
    });
  }, []);

  const loadData = () => {
    if (tab === 'issues') {
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
      apiRequest<{ issues: IssueRow[] }>(`/api/facilities/issues${qs}`).then((r) => setIssues(r.issues));
    } else if (tab === 'notes') {
      apiRequest<{ notes: NoteRow[] }>('/api/notes').then((r) => setNotes(r.notes));
    } else {
      apiRequest<{ requests: LeaveRequestRow[] }>('/api/requests').then((r) => setRequests(r.requests));
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, statusFilter]);

  const handleCreateIssue = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/facilities/issues', {
      method: 'POST',
      body: JSON.stringify({
        ...issueForm,
        block_id: Number(issueForm.block_id),
        floor_number: issueForm.floor_number ? Number(issueForm.floor_number) : null,
      }),
    });
    setShowNewIssue(false);
    setIssueForm({ ...issueForm, location_detail: '', description: '', assigned_responsibility: 'Maintenance Office' });
    setFeedback('Facility maintenance issue reported.');
    loadData();
  };

  const handleIssueStatus = async (id: number, status: string) => {
    await apiRequest(`/api/facilities/issues/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
    loadData();
  };

  const handleCreateNote = async (e: FormEvent) => {
    e.preventDefault();
    await apiRequest('/api/notes', {
      method: 'POST',
      body: JSON.stringify({ ...noteForm, block_id: Number(noteForm.block_id) }),
    });
    setShowNewNote(false);
    setNoteForm({ ...noteForm, title: '', content: '' });
    setFeedback('Note saved to block log.');
    loadData();
  };

  const handleReviewRequest = async (id: number, status: 'Approved' | 'Rejected') => {
    await apiRequest(`/api/requests/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, review_note: `${status} via residence portal.` }),
    });
    setFeedback(`Leave request #${id} marked as ${status}.`);
    loadData();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Facility Issues, Notes &amp; Leave Requests</h2>
          <p className="text-sm text-slate-500 mt-0.5">Maintenance tracking, store/proctor office logs, and student permission/sick approvals</p>
        </div>
        <div className="inline-flex rounded-lg bg-slate-200/70 p-1 self-start sm:self-auto">
          {([
            ['issues', 'Facility Issues'],
            ['notes', 'Store / Office Notes'],
            ['requests', 'Permission / Sick'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                tab === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {feedback && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{feedback}</div>}

      {tab === 'issues' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs">
              <option value="">All Statuses</option>
              <option value="Open">Open</option>
              <option value="In Progress">In Progress</option>
              <option value="Resolved">Resolved</option>
            </select>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => downloadAuthenticatedFile('/api/export/issues?format=csv', 'facility_issues.csv').catch(() => {})}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
              <button
                type="button"
                onClick={() => setShowNewIssue(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> Report Issue
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto table-scroll">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                    <th className="px-4 py-3">Block / Location</th>
                    <th className="px-4 py-3">Category</th>
                    <th className="px-4 py-3">Description</th>
                    <th className="px-4 py-3">Assigned To</th>
                    <th className="px-4 py-3">Priority</th>
                    <th className="px-4 py-3">Reported</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {issues.map((i) => (
                    <tr key={i.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 text-xs whitespace-nowrap">
                        <p className="font-mono font-semibold text-slate-900">{i.block_code} {i.floor_number ? `· Floor ${i.floor_number}` : ''}</p>
                        <p className="text-slate-500">{i.location_detail}</p>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-800">{i.category}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 max-w-sm">{i.description}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 whitespace-nowrap">{i.assigned_responsibility || 'Maintenance Office'}</td>
                      <td className={`px-4 py-2.5 text-xs font-semibold ${i.priority === 'Critical' ? 'text-rose-700' : i.priority === 'High' ? 'text-amber-700' : 'text-slate-600'}`}>
                        {i.priority}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">
                        <span className="font-mono">{i.report_date}</span> · {i.reported_by_id}
                      </td>
                      <td className="px-4 py-2.5">
                        <select
                          value={i.status}
                          onChange={(e) => handleIssueStatus(i.id, e.target.value)}
                          className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium"
                        >
                          <option value="Open">Open</option>
                          <option value="In Progress">In Progress</option>
                          <option value="Resolved">Resolved</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {tab === 'notes' && (
        <>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setShowNewNote(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-navy-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> Add Store / Office Note
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {notes.map((n) => (
              <div key={n.id} className="bg-white border border-slate-200 rounded-xl p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">{n.title}</h3>
                  <span className="font-mono text-xs text-brand-blue shrink-0">{n.block_code} · {n.note_type}</span>
                </div>
                <p className="mt-2 text-sm text-slate-700 leading-relaxed">{n.content}</p>
                <p className="mt-3 text-xs text-slate-500">
                  {n.author_name} · <span className="font-mono">{n.created_at.slice(0, 10)}</span>
                </p>
              </div>
            ))}
          </div>
        </>
      )}

      {tab === 'requests' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto table-scroll">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Dates</th>
                  <th className="px-4 py-3">Reason</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {requests.length === 0 ? (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">No permission or sick-leave requests found.</td></tr>
                ) : (
                  requests.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-2.5 text-xs">
                        <p className="font-semibold text-slate-900">{r.full_name}</p>
                        <p className="font-mono text-slate-500">{r.student_id} · {r.block_code} {r.room_number}</p>
                      </td>
                      <td className="px-4 py-2.5 text-xs font-semibold text-slate-800">{r.request_type}</td>
                      <td className="px-4 py-2.5 font-mono text-xs whitespace-nowrap">{r.start_date} → {r.end_date}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 max-w-sm">{r.reason}</td>
                      <td className="px-4 py-2.5 text-xs font-semibold">
                        <span className={r.status === 'Approved' ? 'text-emerald-700' : r.status === 'Rejected' ? 'text-rose-700' : 'text-amber-700'}>{r.status}</span>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                        {r.status === 'Pending' ? (
                          <>
                            <button type="button" onClick={() => handleReviewRequest(r.id, 'Approved')} className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer">Approve</button>
                            <button type="button" onClick={() => handleReviewRequest(r.id, 'Rejected')} className="text-xs font-semibold text-rose-700 hover:underline cursor-pointer">Reject</button>
                          </>
                        ) : (
                          <span className="text-xs text-slate-400">Reviewed</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* New Issue Modal */}
      {showNewIssue && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900">Report Facility Issue</h3>
              <button type="button" onClick={() => setShowNewIssue(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={handleCreateIssue} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Block</label>
                  <select required value={issueForm.block_id} onChange={(e) => setIssueForm({ ...issueForm, block_id: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                    {blocks.map((b) => <option key={b.id} value={b.id}>{b.block_code}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Floor</label>
                  <select value={issueForm.floor_number} onChange={(e) => setIssueForm({ ...issueForm, floor_number: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                    <option value="">Special Room</option>
                    <option value="1">Floor 1</option>
                    <option value="2">Floor 2</option>
                    <option value="3">Floor 3</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Category</label>
                  <select value={issueForm.category} onChange={(e) => setIssueForm({ ...issueForm, category: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                    <option value="Toilet">Toilet</option>
                    <option value="Shower">Shower</option>
                    <option value="Fridge/Freezer">Fridge/Freezer</option>
                    <option value="Electrical">Electrical / Socket</option>
                    <option value="Bed">Bed</option>
                    <option value="Furniture">Locker / Table</option>
                    <option value="Store Room">Store Room</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Priority</label>
                  <select value={issueForm.priority} onChange={(e) => setIssueForm({ ...issueForm, priority: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                    <option value="Low">Low</option>
                    <option value="Medium">Medium</option>
                    <option value="High">High</option>
                    <option value="Critical">Critical</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Room / Exact Location</label>
                <input required value={issueForm.location_detail} onChange={(e) => setIssueForm({ ...issueForm, location_detail: e.target.value })} placeholder="e.g. Floor 2 Shower Stall #3" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Assigned Responsibility</label>
                <input required value={issueForm.assigned_responsibility} onChange={(e) => setIssueForm({ ...issueForm, assigned_responsibility: e.target.value })} placeholder="e.g. Plumbing Unit, Electrical Team, Maintenance Office" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Description</label>
                <textarea required rows={3} value={issueForm.description} onChange={(e) => setIssueForm({ ...issueForm, description: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowNewIssue(false)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white cursor-pointer">Submit Issue</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New Note Modal */}
      {showNewNote && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-slate-900">Add Store / Proctor Office Note</h3>
              <button type="button" onClick={() => setShowNewNote(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <form onSubmit={handleCreateNote} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Block</label>
                  <select required value={noteForm.block_id} onChange={(e) => setNoteForm({ ...noteForm, block_id: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                    {blocks.map((b) => <option key={b.id} value={b.id}>{b.block_code}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Note Type</label>
                  <select value={noteForm.note_type} onChange={(e) => setNoteForm({ ...noteForm, note_type: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                    <option value="Store Room">Store Room</option>
                    <option value="Proctor Office">Proctor Office</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Title</label>
                <input required value={noteForm.title} onChange={(e) => setNoteForm({ ...noteForm, title: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Note Content</label>
                <textarea required rows={4} value={noteForm.content} onChange={(e) => setNoteForm({ ...noteForm, content: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowNewNote(false)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                <button type="submit" className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white cursor-pointer">Save Note</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
