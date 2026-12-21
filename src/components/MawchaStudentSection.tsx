import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Clock,
  FileCheck2,
  Printer,
  Send,
  XCircle,
  AlertCircle,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import { SU_DATA } from '../../shared/suData.ts';
import { MawchaSlipModal, type MawchaPassRecord } from './MawchaSlipModal.tsx';

interface MawchaRequestRow {
  id: number;
  request_ref: string;
  exit_date: string;
  expected_return_date?: string | null;
  reason: string;
  explanation: string;
  emergency_contact: string;
  status: 'PENDING_PROCTOR_APPROVAL' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  rejection_reason?: string | null;
  block_code: string;
  room_number: string;
  reviewed_by_login_id?: string | null;
  reviewed_by_name?: string | null;
  submitted_at?: string;
  created_at?: string;
}

const REQ_BADGE: Record<string, string> = {
  PENDING_PROCTOR_APPROVAL: 'bg-amber-100 text-amber-900 border-amber-200',
  APPROVED: 'bg-emerald-100 text-emerald-900 border-emerald-200',
  REJECTED: 'bg-rose-100 text-rose-900 border-rose-200',
  CANCELLED: 'bg-slate-100 text-slate-700 border-slate-200',
};

const PASS_BADGE: Record<string, string> = {
  ISSUED: 'bg-emerald-100 text-emerald-900 border-emerald-200',
  EXITED: 'bg-sky-100 text-sky-900 border-sky-200',
  RETURNED: 'bg-slate-100 text-slate-800 border-slate-200',
  CANCELLED: 'bg-rose-100 text-rose-900 border-rose-200',
  EXPIRED: 'bg-amber-100 text-amber-900 border-amber-200',
};

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function MawchaStudentSection() {
  const [reasons, setReasons] = useState<string[]>([...SU_DATA.mawchaReasons]);
  const [today, setToday] = useState(() => new Date().toISOString().slice(0, 10));
  const [requests, setRequests] = useState<MawchaRequestRow[]>([]);
  const [passes, setPasses] = useState<MawchaPassRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [exitDate, setExitDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expectedReturnDate, setExpectedReturnDate] = useState(() => addDays(new Date().toISOString().slice(0, 10), 1));
  const [reason, setReason] = useState<string>(SU_DATA.mawchaReasons[0]);
  const [explanation, setExplanation] = useState('');
  const [emergencyContact, setEmergencyContact] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [selectedPass, setSelectedPass] = useState<MawchaPassRecord | null>(null);

  const loadData = () => {
    setLoading(true);
    apiRequest<{
      reasons: string[];
      today: string;
      requests: MawchaRequestRow[];
      passes: MawchaPassRecord[];
    }>('/api/student/mawcha')
      .then((res) => {
        if (Array.isArray(res.reasons) && res.reasons.length > 0) setReasons(res.reasons);
        if (res.today) {
          setToday(res.today);
          setExitDate((prev) => {
            const nextExit = prev < res.today ? res.today : prev;
            setExpectedReturnDate((prevRet) => (prevRet <= nextExit ? addDays(nextExit, 1) : prevRet));
            return nextExit;
          });
        }
        setRequests(res.requests || []);
        setPasses(res.passes || []);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load Mawcha records.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleExitDateChange = (val: string) => {
    setExitDate(val);
    if (val && expectedReturnDate <= val) {
      setExpectedReturnDate(addDays(val, 1));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (!expectedReturnDate || expectedReturnDate <= exitDate) {
      setError('Expected return date must be later than the exit date.');
      return;
    }
    const phoneTrimmed = emergencyContact.trim();
    if (phoneTrimmed && !/^[+0-9()\-\s]{7,20}$/.test(phoneTrimmed)) {
      setError('Please enter a valid parent/emergency phone number (7–20 digits).');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ ok: boolean; message: string; request_ref: string }>('/api/student/mawcha/requests', {
        method: 'POST',
        body: JSON.stringify({
          exit_date: exitDate,
          expected_return_date: expectedReturnDate,
          reason,
          explanation: explanation.trim(),
          emergency_contact: phoneTrimmed,
        }),
      });
      setSuccess(res.message);
      setExplanation('');
      setEmergencyContact('');
      loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit Mawcha request.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl bg-gradient-to-r from-[#0f2140] via-[#133262] to-[#0891b2] p-6 text-white">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-white/15 p-2.5">
            <FileCheck2 className="h-6 w-6 text-cyan-200" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">Mawcha Exit Pass (መውጫ)</h1>
            <p className="text-xs text-sky-100 mt-0.5">
              Submit your Mawcha exit request, track approval status, and view or print your official exit pass.
            </p>
          </div>
        </div>
      </div>

      {/* Request Form */}
      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
        <div className="border-b border-slate-100 pb-3">
          <h2 className="text-sm font-bold text-[#0f2140]">Request a Mawcha Exit Pass</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Your assigned block Proctor or Admin will complete a 5-item property clearance inspection before approving and issuing your official Mawcha pass.
          </p>
        </div>

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {success && (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900 font-medium">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-700" />
            <span>{success}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Exit Date *</label>
            <input
              type="date"
              required
              min={today}
              value={exitDate}
              onChange={(e) => handleExitDateChange(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Expected Return Date *</label>
            <input
              type="date"
              required
              min={addDays(exitDate, 1)}
              value={expectedReturnDate}
              onChange={(e) => setExpectedReturnDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Reason *</label>
            <select
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {reasons.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Parent / Emergency Phone</label>
            <input
              type="tel"
              value={emergencyContact}
              onChange={(e) => setEmergencyContact(e.target.value)}
              placeholder="+251..."
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-4">
            <label className="block font-semibold text-slate-700 mb-1">Additional Explanation (optional)</label>
            <textarea
              rows={2}
              maxLength={600}
              value={explanation}
              onChange={(e) => setExplanation(e.target.value)}
              placeholder="Optional note for your Proctor..."
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0f2140] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e3a5f] disabled:opacity-60 cursor-pointer"
          >
            <Send className="h-3.5 w-3.5" />
            {submitting ? 'Submitting...' : 'Submit Mawcha Request'}
          </button>
        </div>
      </form>

      {/* Issued / Historical Passes */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <h2 className="text-sm font-bold text-[#0f2140]">My Issued Mawcha Passes</h2>
        {loading ? (
          <p className="text-xs text-slate-500">Loading your passes...</p>
        ) : passes.length === 0 ? (
          <p className="text-xs text-slate-500">No Mawcha exit passes have been issued yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 uppercase tracking-wide text-[10px]">
                  <th className="py-2 pr-3">Pass Code</th>
                  <th className="py-2 pr-3">Exit Date</th>
                  <th className="py-2 pr-3">Expected Return</th>
                  <th className="py-2 pr-3">Reason</th>
                  <th className="py-2 pr-3">Clearance</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 text-right">Official Slip</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {passes.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 pr-3 font-mono font-bold text-[#0f2140]">{p.pass_code}</td>
                    <td className="py-2.5 pr-3 font-mono">{p.exit_date}</td>
                    <td className="py-2.5 pr-3 font-mono">{p.expected_return_date || '—'}</td>
                    <td className="py-2.5 pr-3">{p.reason}</td>
                    <td className="py-2.5 pr-3 font-semibold text-emerald-700">{p.clearance_status || 'PENDING'}</td>
                    <td className="py-2.5 pr-3">
                      <span className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-bold ${PASS_BADGE[p.status] || 'bg-slate-100 text-slate-700 border-slate-200'}`}>
                        {p.status}
                      </span>
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => setSelectedPass(p)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#0f2140] hover:bg-slate-50 cursor-pointer"
                      >
                        <Printer className="h-3 w-3" /> View / Print
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Request History */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
        <h2 className="text-sm font-bold text-[#0f2140]">Request History</h2>
        {loading ? (
          <p className="text-xs text-slate-500">Loading requests...</p>
        ) : requests.length === 0 ? (
          <p className="text-xs text-slate-500">No Mawcha requests submitted yet.</p>
        ) : (
          <div className="space-y-2.5">
            {requests.map((r) => (
              <div key={r.id} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 flex flex-wrap items-start justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-[#0f2140]">{r.request_ref}</span>
                    <span className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold ${REQ_BADGE[r.status] || 'bg-slate-100'}`}>
                      {r.status === 'PENDING_PROCTOR_APPROVAL' ? <Clock className="h-3 w-3" /> : r.status === 'REJECTED' ? <XCircle className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
                      {r.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <p className="text-slate-700">
                    <strong>Exit:</strong> {r.exit_date}
                    {r.expected_return_date ? <> · <strong>Return:</strong> {r.expected_return_date}</> : null}
                    {' '}· <strong>Reason:</strong> {r.reason} · <strong>Dorm:</strong> {r.block_code} {r.room_number}
                  </p>
                  {r.explanation && <p className="text-slate-500">{r.explanation}</p>}
                  {r.reviewed_by_login_id && (
                    <p className="text-[11px] text-slate-500">
                      Reviewed by: <strong className="font-mono">{r.reviewed_by_login_id}</strong>{r.reviewed_by_name ? ` (${r.reviewed_by_name})` : ''}
                    </p>
                  )}
                  {r.rejection_reason && (
                    <p className="text-rose-700 font-medium">Rejection reason: {r.rejection_reason}</p>
                  )}
                </div>
                <span className="text-[10px] font-mono text-slate-400">
                  {(r.submitted_at || r.created_at || '').slice(0, 16).replace('T', ' ')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {selectedPass && (
        <MawchaSlipModal pass={selectedPass} onClose={() => setSelectedPass(null)} />
      )}
    </div>
  );
}
