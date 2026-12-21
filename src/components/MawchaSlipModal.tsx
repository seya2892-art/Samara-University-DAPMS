import { useEffect, useState } from 'react';
import { CheckCircle2, Printer, X, AlertTriangle, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../api.ts';
import { SamaraCrest } from './SamaraCrest.tsx';

export interface MawchaPassRecord {
  id: number;
  pass_code: string;
  request_id: number | null;
  student_id: number;
  student_name: string;
  display_student_id?: string;
  normalized_student_id?: string;
  entry_year?: number;
  gender?: string;
  college?: string;
  department?: string;
  program?: string;
  admission_status?: string;
  block_code: string;
  block_name?: string;
  room_number: string;
  bed_number?: number | null;
  exit_date: string;
  expected_return_date?: string | null;
  reason: string;
  explanation?: string;
  status: 'ISSUED' | 'EXITED' | 'RETURNED' | 'CANCELLED' | 'EXPIRED';
  issued_at: string;
  expires_at: string;
  issued_by_login_id?: string;
  issued_by_name?: string;
  gate_exited_at?: string | null;
  gate_verified_by_login_id?: string | null;
  exit_recorded_by_role?: string | null;
  returned_at?: string | null;
  returned_by_login_id?: string | null;
  return_confirmed_by_role?: string | null;
  cancellation_reason?: string | null;
  cancelled_by_login_id?: string | null;
  cancelled_by_role?: string | null;
  clearance_status?: string;
  clearance_override_used?: number;
  clearance_override_reason?: string | null;
  clearance_inspected_at?: string | null;
  verification_token?: string;
  verify_url?: string;
}

interface MawchaSlipModalProps {
  pass: MawchaPassRecord;
  onClose: () => void;
}

function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 19).replace('T', ' ');
  return d.toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

export function MawchaSlipModal({ pass, onClose }: MawchaSlipModalProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setQrDataUrl(null);
    setQrError(null);
    apiRequest<{ pass_code: string; status: string; verify_url: string; qr_data_url: string }>(
      `/api/mawcha/passes/${encodeURIComponent(pass.pass_code)}/qr`
    )
      .then((res) => {
        if (active) setQrDataUrl(res.qr_data_url);
      })
      .catch((err) => {
        if (active) setQrError(err instanceof Error ? err.message : 'QR unavailable.');
      });
    return () => {
      active = false;
    };
  }, [pass.pass_code]);

  const statusTone =
    pass.status === 'ISSUED'
      ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
      : pass.status === 'EXITED'
        ? 'bg-sky-100 text-sky-900 border-sky-300'
        : pass.status === 'RETURNED'
          ? 'bg-slate-100 text-slate-800 border-slate-300'
          : 'bg-rose-100 text-rose-900 border-rose-300';

  const statusText =
    pass.status === 'ISSUED'
      ? 'ISSUED — VALID PASS'
      : pass.status === 'EXITED'
        ? 'EXITED — OUTSIDE CAMPUS'
        : pass.status === 'RETURNED'
          ? 'RETURNED TO DORMITORY'
          : pass.status === 'CANCELLED'
            ? 'CANCELLED / REVOKED'
            : 'EXPIRED';

  const isCleared = pass.clearance_status === 'CLEARED';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-6 overflow-y-auto">
      <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden my-auto">
        {/* Top Modal Controls (hidden on print) */}
        <div className="flex items-center justify-between bg-[#0f2140] px-5 py-3 text-white no-print">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck className="h-4 w-4 text-cyan-300" />
            <span>Official Mawcha Exit Pass — {pass.pass_code}</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-[#0f2140] hover:bg-slate-100 cursor-pointer"
            >
              <Printer className="h-3.5 w-3.5" /> Print / Save A4 PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close pass modal"
              className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Printable Official Slip Body */}
        <div className="p-6 sm:p-8 bg-white text-slate-900 space-y-5">
          {/* University Header */}
          <div className="flex items-center gap-4 border-b-2 border-[#0f2140] pb-4">
            <SamaraCrest className="h-14 w-14 shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#0891b2]">
                Samara University · Student Residence Affairs
              </p>
              <h2 className="text-lg sm:text-xl font-extrabold text-[#0f2140] leading-tight">
                SAMARA UNIVERSITY
              </h2>
              <p className="text-sm font-semibold text-slate-700">
                Official Student Exit Pass <span className="text-[#0f2140]">(Mawcha — መውጫ)</span>
              </p>
            </div>
            <div className="text-right shrink-0">
              <p className="text-[10px] uppercase tracking-wider text-slate-500">Pass Code</p>
              <p className="font-mono text-base font-extrabold text-[#0f2140]">{pass.pass_code}</p>
            </div>
          </div>

          {/* Status & Clearance Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className={`rounded-lg border px-3.5 py-2 flex items-center justify-between ${statusTone}`}>
              <span className="text-[11px] font-semibold uppercase tracking-wide">Pass Status</span>
              <span className="text-xs font-extrabold">{statusText}</span>
            </div>
            {isCleared ? (
              <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 flex items-center justify-between text-emerald-900">
                <span className="text-[11px] font-semibold uppercase tracking-wide">Property Clearance</span>
                <span className="inline-flex items-center gap-1 text-xs font-extrabold">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
                  CLEARED{pass.clearance_override_used ? ' (ADMIN OVERRIDE)' : ''}
                </span>
              </div>
            ) : (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 flex items-center justify-between text-amber-900">
                <span className="text-[11px] font-semibold uppercase tracking-wide">Property Clearance</span>
                <span className="text-xs font-extrabold">{pass.clearance_status || 'PENDING'}</span>
              </div>
            )}
          </div>

          {/* Student & Dormitory Information + QR */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 items-center">
            <div className="sm:col-span-2 grid grid-cols-2 gap-x-4 gap-y-3 text-xs border border-slate-200 rounded-xl p-4 bg-slate-50/50">
              <div className="col-span-2">
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Student Full Name</p>
                <p className="text-sm font-bold text-slate-900">{pass.student_name}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Student ID</p>
                <p className="font-mono font-bold text-[#0f2140]">{pass.display_student_id || pass.normalized_student_id}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Batch</p>
                <p className="font-mono font-semibold text-slate-800">{pass.entry_year ? `${pass.entry_year} E.C.` : '—'}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Block / Dormitory</p>
                <p className="font-semibold text-slate-900">
                  {pass.block_code} · {pass.room_number}
                  {pass.bed_number ? ` · Bed ${pass.bed_number}` : ''}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Reason</p>
                <p className="font-semibold text-slate-900">{pass.reason}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Exit Date</p>
                <p className="font-mono font-bold text-slate-900">{pass.exit_date}</p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Expected Return Date</p>
                <p className="font-mono font-bold text-slate-900">{pass.expected_return_date || '—'}</p>
              </div>
              <div className="col-span-2">
                <p className="text-[10px] uppercase tracking-wide text-slate-500">College / Department</p>
                <p className="font-medium text-slate-800">
                  {pass.college || '—'} · {pass.department || '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Authorized By</p>
                <p className="font-semibold text-slate-800">
                  {pass.issued_by_login_id || '—'}
                  {pass.issued_by_name ? ` (${pass.issued_by_name})` : ''}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Issued At</p>
                <p className="font-mono text-[11px] text-slate-700">{formatDateTime(pass.issued_at)}</p>
              </div>
              <div className="col-span-2">
                <p className="text-[10px] uppercase tracking-wide text-slate-500">Valid Until</p>
                <p className="font-mono text-[11px] font-semibold text-slate-800">{formatDateTime(pass.expires_at)}</p>
              </div>
            </div>

            {/* Server-Generated Verification QR */}
            <div className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-white p-4 text-center">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR verification code for Mawcha pass ${pass.pass_code}`}
                  className="h-40 w-40 object-contain"
                />
              ) : qrError ? (
                <div className="h-40 w-40 flex flex-col items-center justify-center text-xs text-amber-700 px-2">
                  <AlertTriangle className="h-6 w-6 mb-1" />
                  <span>{qrError}</span>
                </div>
              ) : (
                <div className="h-40 w-40 flex items-center justify-center text-xs text-slate-400">
                  Generating QR...
                </div>
              )}
              <p className="mt-2 font-mono text-[11px] font-bold text-[#0f2140]">{pass.pass_code}</p>
              <p className="text-[10px] text-slate-500 leading-snug mt-0.5">
                Official DAPMS Verification QR
              </p>
            </div>
          </div>

          {pass.gate_exited_at && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs text-sky-900 flex flex-wrap justify-between gap-2">
              <span><strong>Exit Recorded:</strong> {formatDateTime(pass.gate_exited_at)}</span>
              {pass.gate_verified_by_login_id && (
                <span>
                  Recorded by: <strong>{pass.gate_verified_by_login_id}</strong>
                  {pass.exit_recorded_by_role ? ` (${pass.exit_recorded_by_role})` : ''}
                </span>
              )}
            </div>
          )}

          {pass.returned_at && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-800 flex flex-wrap justify-between gap-2">
              <span><strong>Returned to Dormitory:</strong> {formatDateTime(pass.returned_at)}</span>
              {pass.returned_by_login_id && (
                <span>
                  Confirmed by: <strong>{pass.returned_by_login_id}</strong>
                  {pass.return_confirmed_by_role ? ` (${pass.return_confirmed_by_role})` : ''}
                </span>
              )}
            </div>
          )}

          {pass.status === 'CANCELLED' && pass.cancellation_reason && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-900">
              <strong>Cancelled / Revoked:</strong> {pass.cancellation_reason}
              {pass.cancelled_by_login_id ? ` — by ${pass.cancelled_by_login_id}` : ''}
            </div>
          )}

          {/* Official Notice */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-[11px] text-slate-700 leading-relaxed">
            This is an official Samara University student exit pass. The student must present this pass at the university main gate according to university exit procedures.
          </div>

          {/* Footer Line */}
          <div className="border-t border-slate-200 pt-3 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
            <span>Single-use official pass issued strictly for the listed Samara University student.</span>
            <span className="font-mono">DAPMS Official Exit Pass</span>
          </div>
        </div>
      </div>
    </div>
  );
}
