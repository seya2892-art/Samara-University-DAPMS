import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { CheckCircle2, Search, Save, History, Edit3, X, MapPin, Loader2 } from 'lucide-react';
import { apiRequest } from '../api.ts';
import { ATTENDANCE_LABELS, type AttendanceStatus, type BlockSummary, type RoleName } from '../types.ts';

interface AttendanceRow {
  student_db_id: number;
  student_id: string;
  entry_year?: number;
  full_name: string;
  department: string;
  block_id: number;
  block_code: string;
  floor_number: number;
  room_number: string;
  bed_number: number;
  attendance_id: number | null;
  attendance_status: AttendanceStatus | null;
  remark: string | null;
  recorded_at: string | null;
  total_absent: number;
  warning_status: string | null;
}

interface SubmissionRecord {
  id: number;
  attendance_date: string;
  submitted_at: string;
  total_students: number;
  block_code: string;
  submitted_by_id: string;
  submitted_by_name: string;
  present_count: number;
  absent_count: number;
  permission_count: number;
  sick_count: number;
  late_count: number;
  gps_lat: number | null;
  gps_lng: number | null;
  gps_accuracy: number | null;
  gps_status: string | null;
  gps_distance_m: number | null;
}

interface CapturedGps {
  latitude: number;
  longitude: number;
  accuracy: number;
  capturedAt: string;
}

function gpsBadge(status: string | null, distanceM: number | null) {
  if (!status || status === 'unavailable') {
    return <span className="text-[11px] text-slate-400">No GPS</span>;
  }
  const dist = distanceM !== null && distanceM !== undefined ? ` (${Math.round(distanceM)}m)` : '';
  if (status === 'verified') {
    return <span className="rounded-md bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 whitespace-nowrap">Verified{dist}</span>;
  }
  if (status === 'outside_geofence') {
    return <span className="rounded-md bg-rose-50 border border-rose-200 px-2 py-0.5 text-[11px] font-semibold text-rose-700 whitespace-nowrap">Outside{dist}</span>;
  }
  if (status === 'inaccurate') {
    return <span className="rounded-md bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-semibold text-amber-800 whitespace-nowrap">Low Accuracy{dist}</span>;
  }
  return <span className="text-[11px] text-slate-500 whitespace-nowrap">{status}{dist}</span>;
}

const ALL_STATUSES: AttendanceStatus[] = ['Present', 'Absent', 'Permission', 'Sick', 'Late'];

interface CorrectionRecord {
  id: number;
  attendance_date: string;
  student_id: string;
  full_name: string;
  block_code: string;
  original_status: string;
  corrected_status: string;
  reason: string;
  corrected_by_name: string;
  corrected_by_id: string;
  corrected_at: string;
}

interface AttendanceModuleProps {
  initialBlockId?: number | null;
  userRole?: RoleName;
}

export function AttendanceModule({ initialBlockId, userRole }: AttendanceModuleProps) {
  const isAdmin = userRole === 'admin';
  const [tab, setTab] = useState<'record' | 'history' | 'corrections'>('record');
  const [blocks, setBlocks] = useState<BlockSummary[]>([]);
  const [selectedBlockId, setSelectedBlockId] = useState<number>(initialBlockId || 0);
  const [date, setDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [search, setSearch] = useState('');
  const [floorFilter, setFloorFilter] = useState('');
  const [dormFilter, setDormFilter] = useState('');
  const [showPreview, setShowPreview] = useState(false);

  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [drafts, setDrafts] = useState<Record<number, { status: AttendanceStatus; remark: string }>>({});
  const [submissionMeta, setSubmissionMeta] = useState<{ submitted_by_name: string; submitted_at: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [history, setHistory] = useState<SubmissionRecord[]>([]);
  const [corrections, setCorrections] = useState<CorrectionRecord[]>([]);

  const [correcting, setCorrecting] = useState<AttendanceRow | null>(null);
  const [corrStatus, setCorrStatus] = useState<AttendanceStatus>('Present');
  const [corrRemark, setCorrRemark] = useState('');
  const [corrReason, setCorrReason] = useState('');
  const [corrErr, setCorrErr] = useState<string | null>(null);
  const [corrSaving, setCorrSaving] = useState(false);

  const [gps, setGps] = useState<CapturedGps | null>(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const captureGps = () => {
    setGpsError(null);
    if (!navigator.geolocation) {
      setGpsError('Geolocation is not supported by this browser. Attendance can still be saved.');
      return;
    }
    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGps({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          capturedAt: new Date().toLocaleTimeString(),
        });
        setGpsLoading(false);
      },
      (err) => {
        setGpsError(err.message || 'Location permission denied or unavailable. Attendance can still be saved.');
        setGpsLoading(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  useEffect(() => {
    apiRequest<{ blocks: BlockSummary[] }>('/api/blocks')
      .then((res) => {
        setBlocks(res.blocks);
        if (!selectedBlockId && res.blocks.length > 0) {
          const preferred = initialBlockId && res.blocks.some((b) => b.id === initialBlockId)
            ? initialBlockId
            : res.blocks.find((b) => b.block_code === 'B12')?.id || res.blocks[0].id;
          setSelectedBlockId(preferred);
        }
      })
      .catch((err) => setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to load blocks.' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadSheet = () => {
    if (!selectedBlockId) return;
    setLoading(true);
    setFeedback(null);
    const params = new URLSearchParams({ block_id: String(selectedBlockId), date });
    if (search.trim()) params.set('search', search.trim());
    apiRequest<{ rows: AttendanceRow[]; submission: { submitted_by_name: string; submitted_at: string } | null }>(
      `/api/attendance?${params.toString()}`
    )
      .then((res) => {
        setRows(res.rows);
        setSubmissionMeta(res.submission);
        const initDrafts: Record<number, { status: AttendanceStatus; remark: string }> = {};
        for (const r of res.rows) {
          initDrafts[r.student_db_id] = {
            status: (r.attendance_status || 'Present') as AttendanceStatus,
            remark: r.remark || '',
          };
        }
        setDrafts(initDrafts);
      })
      .catch((err) => setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load attendance sheet.' }))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (tab === 'record' && selectedBlockId) {
      loadSheet();
    } else if (tab === 'history') {
      apiRequest<{ submissions: SubmissionRecord[] }>('/api/attendance/history')
        .then((res) => setHistory(res.submissions))
        .catch(() => setHistory([]));
    } else if (tab === 'corrections' && isAdmin) {
      apiRequest<{ corrections: CorrectionRecord[] }>('/api/attendance/corrections')
        .then((res) => setCorrections(res.corrections))
        .catch(() => setCorrections([]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBlockId, date, tab]);

  const handleCorrectSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!correcting?.attendance_id) return;
    setCorrErr(null);
    if (corrReason.trim().length < 5) {
      setCorrErr('Please enter a clear correction reason (at least 5 characters).');
      return;
    }
    setCorrSaving(true);
    try {
      await apiRequest('/api/attendance/correct', {
        method: 'POST',
        body: JSON.stringify({
          attendance_id: correcting.attendance_id,
          new_status: corrStatus,
          new_remark: corrRemark.trim(),
          reason: corrReason.trim(),
        }),
      });
      setFeedback({ type: 'ok', text: `Attendance corrected for ${correcting.student_id} (${correcting.attendance_status} → ${corrStatus}) with audit trail.` });
      setCorrecting(null);
      loadSheet();
    } catch (err) {
      setCorrErr(err instanceof Error ? err.message : 'Unable to save correction.');
    } finally {
      setCorrSaving(false);
    }
  };

  const availableDorms = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) {
      if (floorFilter && String(r.floor_number) !== floorFilter) continue;
      set.add(r.room_number);
    }
    return Array.from(set).sort((a, b) => Number(a.replace(/\D+/g, '')) - Number(b.replace(/\D+/g, '')));
  }, [rows, floorFilter]);

  const visibleRows = useMemo(() => {
    return rows.filter((r) => {
      if (floorFilter && String(r.floor_number) !== floorFilter) return false;
      if (dormFilter && r.room_number !== dormFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        if (!r.student_id.toLowerCase().includes(q) && !r.full_name.toLowerCase().includes(q) && !r.room_number.toLowerCase().includes(q)) {
          return false;
        }
      }
      return true;
    });
  }, [rows, floorFilter, dormFilter, search]);

  const counts = useMemo(() => {
    const res: Record<AttendanceStatus, number> = { Present: 0, Absent: 0, Permission: 0, Sick: 0, Late: 0 };
    for (const r of rows) {
      const s = drafts[r.student_db_id]?.status || 'Present';
      res[s]++;
    }
    return res;
  }, [rows, drafts]);

  const markAll = (status: AttendanceStatus) => {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const r of visibleRows) {
        next[r.student_db_id] = { status, remark: prev[r.student_db_id]?.remark || '' };
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (!selectedBlockId || rows.length === 0) return;
    setSaving(true);
    setFeedback(null);
    try {
      const entries = rows.map((r) => ({
        student_db_id: r.student_db_id,
        status: drafts[r.student_db_id]?.status || 'Present',
        remark: drafts[r.student_db_id]?.remark || '',
      }));
      const res = await apiRequest<{ inserted: number; modified: number; warningsActiveCount: number; gpsStatus?: string }>(
        '/api/attendance/submit',
        {
          method: 'POST',
          body: JSON.stringify({
            block_id: selectedBlockId,
            date,
            entries,
            gps: gps
              ? { latitude: gps.latitude, longitude: gps.longitude, accuracy: gps.accuracy }
              : undefined,
          }),
        }
      );
      setFeedback({
        type: 'ok',
        text: `Nightly attendance saved (${res.inserted} recorded, ${res.modified} updated)${
          res.gpsStatus && res.gpsStatus !== 'unavailable' ? ` · GPS: ${res.gpsStatus}` : ''
        }. ${
          res.warningsActiveCount > 0 ? `${res.warningsActiveCount} student(s) currently flagged with active warning.` : ''
        }`,
      });
      loadSheet();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to save attendance.' });
    } finally {
      setSaving(false);
    }
  };

  const currentBlock = blocks.find((b) => b.id === selectedBlockId);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 tracking-tight">Nightly Attendance Management</h2>
          <p className="text-sm text-slate-500 mt-0.5">
            One evening/night session per student per calendar day · Duplicates blocked at database level
          </p>
        </div>
        <div className="inline-flex rounded-lg bg-slate-200/70 p-1 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setTab('record')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              tab === 'record' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Take Attendance
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
              tab === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            Submissions History
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setTab('corrections')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                tab === 'corrections' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Edit3 className="h-3.5 w-3.5" />
              Corrections Audit
            </button>
          )}
        </div>
      </div>

      {tab === 'corrections' && isAdmin ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto table-scroll">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">Block</th>
                  <th className="px-4 py-3">Change</th>
                  <th className="px-4 py-3">Reason</th>
                  <th className="px-4 py-3">Corrected By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {corrections.length === 0 ? (
                  <tr><td colSpan={6} className="px-4 py-8 text-center text-xs text-slate-500">No attendance corrections recorded yet.</td></tr>
                ) : (
                  corrections.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-mono text-xs">{c.attendance_date}</td>
                      <td className="px-4 py-2.5 text-xs">
                        <p className="font-semibold text-slate-900">{c.full_name}</p>
                        <p className="font-mono text-slate-500">{c.student_id}</p>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold text-navy-900">{c.block_code}</td>
                      <td className="px-4 py-2.5 text-xs font-medium whitespace-nowrap">
                        <span className="text-slate-500">{c.original_status}</span> → <span className="text-brand-blue font-semibold">{c.corrected_status}</span>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-700">{c.reason}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{c.corrected_by_name} ({c.corrected_by_id})</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'history' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto table-scroll">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Block</th>
                  <th className="px-4 py-3 text-right">Present</th>
                  <th className="px-4 py-3 text-right">Absent</th>
                  <th className="px-4 py-3 text-right">Permission</th>
                  <th className="px-4 py-3 text-right">Sick</th>
                  <th className="px-4 py-3 text-right">Late</th>
                  <th className="px-4 py-3">GPS Status</th>
                  <th className="px-4 py-3">Submitted By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-xs text-slate-500">
                      No nightly attendance submissions recorded yet.
                    </td>
                  </tr>
                ) : history.map((h) => (
                  <tr key={h.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5 font-mono text-xs">{h.attendance_date}</td>
                    <td className="px-4 py-2.5 font-mono font-semibold text-navy-900">{h.block_code}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-emerald-700 tabular-nums">{h.present_count}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold text-rose-700 tabular-nums">{h.absent_count}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-sky-700 tabular-nums">{h.permission_count}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-amber-700 tabular-nums">{h.sick_count}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-indigo-700 tabular-nums">{h.late_count}</td>
                    <td className="px-4 py-2.5">{gpsBadge(h.gps_status, h.gps_distance_m)}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{h.submitted_by_name} ({h.submitted_by_id})</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <>
          {/* Selector bar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Dormitory Block</label>
                <select
                  value={selectedBlockId}
                  onChange={(e) => {
                    setSelectedBlockId(Number(e.target.value));
                    setFloorFilter('');
                    setDormFilter('');
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium focus:border-brand-blue focus:outline-none"
                >
                  {blocks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.block_code} — {b.gender} (Type {b.template_code}, {b.occupied_beds} students)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Date (Nightly Session)</label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono focus:border-brand-blue focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Floor Filter</label>
                <select
                  value={floorFilter}
                  onChange={(e) => {
                    setFloorFilter(e.target.value);
                    setDormFilter('');
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-brand-blue focus:outline-none"
                >
                  <option value="">All Floors</option>
                  <option value="1">Floor 1</option>
                  <option value="2">Floor 2</option>
                  <option value="3">Floor 3</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Dormitory Filter</label>
                <select
                  value={dormFilter}
                  onChange={(e) => setDormFilter(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-brand-blue focus:outline-none"
                >
                  <option value="">All Dorms</option>
                  {availableDorms.map((d) => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Search Student / Dorm</label>
                <div className="relative">
                  <Search className="h-4 w-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="ID, name, or dorm..."
                    className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-2 text-sm focus:border-brand-blue focus:outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
                {ALL_STATUSES.map((st) => (
                  <span key={st} className={ATTENDANCE_LABELS[st].textClass}>
                    <span className="font-semibold">{counts[st]}</span> {st}
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-500">Bulk mark visible:</span>
                <button
                  type="button"
                  onClick={() => markAll('Present')}
                  className="rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                >
                  All Present
                </button>
                <button
                  type="button"
                  onClick={() => markAll('Absent')}
                  className="rounded-md border border-rose-300 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100 cursor-pointer"
                >
                  All Absent
                </button>
                <button
                  type="button"
                  onClick={() => setShowPreview(true)}
                  disabled={saving || rows.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-800 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? 'Saving...' : 'Review & Submit Attendance'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={captureGps}
                  disabled={gpsLoading}
                  className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-[#1d4ed8] hover:bg-blue-100 disabled:opacity-60 cursor-pointer"
                >
                  {gpsLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MapPin className="h-3.5 w-3.5" />}
                  {gps ? 'Refresh GPS Location' : 'Capture GPS Location (Optional)'}
                </button>
                {gps && (
                  <span className="inline-flex items-center gap-2 font-mono text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-2 py-1">
                    {gps.latitude.toFixed(5)}, {gps.longitude.toFixed(5)} (±{Math.round(gps.accuracy)}m · {gps.capturedAt})
                    <button type="button" onClick={() => setGps(null)} className="text-slate-500 hover:text-slate-900 cursor-pointer" aria-label="Clear GPS">
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                )}
                {gpsError && <span className="text-amber-700">{gpsError}</span>}
              </div>
              <p className="text-[11px] text-slate-500">
                GPS is only checked at submission time to audit on-campus presence. Attendance is never discarded if unavailable.
              </p>
            </div>

            {submissionMeta && (
              <p className="text-xs text-slate-600">
                Existing submission found for <span className="font-mono font-semibold">{currentBlock?.block_code}</span> on <span className="font-mono">{date}</span> by {submissionMeta.submitted_by_name}. Saving updates only changed records and writes an audit log.
              </p>
            )}
          </div>

          {feedback && (
            <div
              className={`rounded-lg border px-4 py-3 text-sm flex items-center gap-2 ${
                feedback.type === 'ok'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {feedback.type === 'ok' && <CheckCircle2 className="h-4 w-4 shrink-0" />}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Attendance Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-sm text-slate-500">Loading block attendance roster...</div>
            ) : visibleRows.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No active students found for this block or filter.
              </div>
            ) : (
              <div className="overflow-x-auto table-scroll">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                      <th className="px-4 py-3">Student</th>
                      <th className="px-4 py-3">Dorm / Bed</th>
                      <th className="px-4 py-3">Department</th>
                      <th className="px-4 py-3">Nightly Status (English / አማርኛ)</th>
                      <th className="px-4 py-3">Remark</th>
                      {isAdmin && <th className="px-4 py-3 text-right">Audit</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {visibleRows.map((r) => {
                      const d = drafts[r.student_db_id] || { status: 'Present', remark: '' };
                      return (
                        <tr key={r.student_db_id} className="hover:bg-slate-50/60">
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <p className="font-medium text-slate-900">{r.full_name}</p>
                            <p className="text-xs text-slate-500">
                              <span className="font-mono">{r.student_id}</span>
                              {r.entry_year && <span className="ml-1.5 font-mono text-slate-400">· {r.entry_year} E.C.</span>}
                              {r.warning_status && (
                                <span className="ml-2 font-semibold text-rose-700">· {r.total_absent} Abs (Warning)</span>
                              )}
                            </p>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-700 whitespace-nowrap">
                            F{r.floor_number} · {r.room_number} · Bed {r.bed_number}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">{r.department}</td>
                          <td className="px-4 py-2.5">
                            <div className="flex flex-wrap gap-1">
                              {ALL_STATUSES.map((st) => {
                                const active = d.status === st;
                                const meta = ATTENDANCE_LABELS[st];
                                return (
                                  <button
                                    key={st}
                                    type="button"
                                    onClick={() =>
                                      setDrafts((prev) => ({
                                        ...prev,
                                        [r.student_db_id]: { status: st, remark: prev[r.student_db_id]?.remark || '' },
                                      }))
                                    }
                                    className={`rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                                      active ? meta.activeBg : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                    }`}
                                    title={`${meta.en} (${meta.am})`}
                                  >
                                    {meta.en} <span className="opacity-80">{meta.am}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 min-w-[180px]">
                            <input
                              type="text"
                              value={d.remark}
                              onChange={(e) =>
                                setDrafts((prev) => ({
                                  ...prev,
                                  [r.student_db_id]: { status: d.status, remark: e.target.value },
                                }))
                              }
                              placeholder="Optional remark"
                              className="w-full rounded-md border border-slate-200 px-2.5 py-1 text-xs focus:border-brand-blue focus:outline-none"
                            />
                          </td>
                          {isAdmin && (
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              {r.attendance_id ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCorrecting(r);
                                    setCorrStatus((r.attendance_status || 'Present') as AttendanceStatus);
                                    setCorrRemark(r.remark || '');
                                    setCorrReason('');
                                    setCorrErr(null);
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-brand-blue hover:underline cursor-pointer"
                                >
                                  <Edit3 className="h-3.5 w-3.5" /> Correct
                                </button>
                              ) : (
                                <span className="text-[11px] text-slate-400">Unsaved</span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {correcting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-bold text-slate-900">Audited Attendance Correction</h3>
              <button type="button" onClick={() => setCorrecting(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <p className="text-xs text-slate-600 mb-4">
              {correcting.full_name} (<span className="font-mono font-semibold">{correcting.student_id}</span>) · {date} · Original: <span className="font-semibold">{correcting.attendance_status}</span>
            </p>
            {corrErr && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{corrErr}</div>}
            <form onSubmit={handleCorrectSubmit} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Corrected Status</label>
                <select value={corrStatus} onChange={(e) => setCorrStatus(e.target.value as AttendanceStatus)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                  {ALL_STATUSES.map((st) => (
                    <option key={st} value={st}>{ATTENDANCE_LABELS[st].en} ({ATTENDANCE_LABELS[st].am})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Updated Remark</label>
                <input value={corrRemark} onChange={(e) => setCorrRemark(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Mandatory Reason for Correction</label>
                <textarea rows={2} required minLength={5} value={corrReason} onChange={(e) => setCorrReason(e.target.value)} placeholder="Explain why the original record is being corrected..." className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCorrecting(null)} className="rounded-lg border border-slate-300 px-4 py-2 font-semibold cursor-pointer">Cancel</button>
                <button type="submit" disabled={corrSaving} className="rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white disabled:opacity-60 cursor-pointer">
                  {corrSaving ? 'Saving...' : 'Save Correction'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {showPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">Confirm Nightly Attendance Submission</h3>
                <p className="text-xs text-slate-500">
                  {currentBlock?.block_code} · Session Date: <span className="font-mono font-semibold">{date}</span> · {rows.length} student(s)
                </p>
              </div>
              <button type="button" onClick={() => setShowPreview(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer"><X className="h-5 w-5" /></button>
            </div>

            <div className="grid grid-cols-5 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-center text-xs tabular-nums">
              {ALL_STATUSES.map((st) => (
                <div key={st}>
                  <p className="text-[11px] text-slate-500">{st}</p>
                  <p className={`font-mono text-lg font-bold ${ATTENDANCE_LABELS[st].textClass}`}>{counts[st]}</p>
                </div>
              ))}
            </div>

            <div className="rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs text-slate-700">
              <span className="font-semibold">GPS Verification: </span>
              {gps ? (
                <span className="text-emerald-700 font-mono">
                  {gps.latitude.toFixed(5)}, {gps.longitude.toFixed(5)} (±{Math.round(gps.accuracy)}m)
                </span>
              ) : (
                <span className="text-amber-700">Not captured (attendance will still save as unavailable)</span>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowPreview(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold cursor-pointer">
                Go Back
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setShowPreview(false);
                  await handleSave();
                }}
                className="rounded-lg bg-navy-900 px-4 py-2 text-xs font-semibold text-white hover:bg-navy-800 disabled:opacity-50 cursor-pointer"
              >
                {saving ? 'Submitting...' : 'Confirm & Submit'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
