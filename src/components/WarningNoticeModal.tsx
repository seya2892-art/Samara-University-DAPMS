import { useEffect, useState } from 'react';
import { Printer, X } from 'lucide-react';
import { apiRequest } from '../api.ts';
import { SamaraCrest } from './SamaraCrest.tsx';

interface WarningNoticeModalProps {
  warningId: number;
  onClose: () => void;
}

interface NoticePayload {
  notice: {
    id: number;
    notice_ref: string;
    warning_type: string;
    absence_count: number;
    threshold_used: number;
    status: string;
    notice_issued_at: string | null;
    remarks: string;
    created_at: string;
    student_id: string;
    entry_year?: number;
    full_name: string;
    gender: string;
    college: string;
    department: string;
    admission_status: string;
    block_code: string;
    floor_number: number;
    room_number: string;
    bed_number: number;
    issued_by_name: string | null;
    issued_by_id: string | null;
  };
  absentDates: Array<{ attendance_date: string; remark: string }>;
  settings: {
    university_name: string;
    office_name: string;
    academic_year: string;
    semester: string;
    mode: string;
    threshold: number;
  };
}

export function WarningNoticeModal({ warningId, onClose }: WarningNoticeModalProps) {
  const [data, setData] = useState<NoticePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    apiRequest<NoticePayload>(`/api/warnings/${warningId}/notice`)
      .then((res) => setData(res))
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load notice.'))
      .finally(() => setLoading(false));
  }, [warningId]);

  const handlePrint = () => {
    window.print();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto">
      <div className="relative w-full max-w-3xl bg-white rounded-xl border border-slate-200 shadow-lg my-6 print-sheet">
        {/* Toolbar hidden when printing */}
        <div className="no-print flex items-center justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">Official Attendance Warning Notice</h3>
            <p className="text-xs text-slate-500">Print-ready A4 letterhead format (use Save as PDF in print dialog)</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handlePrint}
              disabled={!data}
              className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-navy-800 disabled:opacity-50 cursor-pointer"
            >
              <Printer className="h-3.5 w-3.5" />
              Print / Save PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 p-2 text-slate-500 hover:bg-slate-50 hover:text-slate-800 cursor-pointer"
              aria-label="Close notice preview"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="p-8 sm:p-10">
          {loading && <p className="text-sm text-slate-500 py-8 text-center">Loading official warning notice...</p>}
          {error && <p className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-3">{error}</p>}

          {data && (
            <div className="space-y-6 text-slate-900">
              {/* University Letterhead */}
              <div className="flex items-center justify-between gap-6 border-b-2 border-navy-900 pb-5">
                <div className="flex items-center gap-4">
                  <SamaraCrest className="h-14 w-14 shrink-0" />
                  <div>
                    <h1 className="text-xl font-bold text-navy-900 uppercase tracking-wide">
                      {data.settings.university_name}
                    </h1>
                    <p className="text-xs font-medium text-slate-700">{data.settings.office_name}</p>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Semera, Afar Regional State, Ethiopia · Academic Year {data.settings.academic_year} ({data.settings.semester})
                    </p>
                  </div>
                </div>
                <div className="text-right text-xs tabular-nums shrink-0">
                  <p className="font-semibold text-slate-800">Ref: <span className="font-mono">{data.notice.notice_ref}</span></p>
                  <p className="text-slate-600 mt-1">
                    Date: {data.notice.notice_issued_at || data.notice.created_at.slice(0, 10)}
                  </p>
                  <p className="mt-1 font-semibold text-rose-700">Status: {data.notice.status}</p>
                </div>
              </div>

              <div className="text-center py-1">
                <h2 className="text-lg font-bold tracking-wide text-navy-900 uppercase underline underline-offset-4">
                  Official Dormitory Attendance Warning Notice
                </h2>
              </div>

              {/* Student Details */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3 border border-slate-300 rounded-lg p-4 text-sm">
                <div>
                  <p className="text-xs text-slate-500">Student Name</p>
                  <p className="font-semibold">{data.notice.full_name}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Student ID</p>
                  <p className="font-mono font-semibold">
                    {data.notice.student_id}{data.notice.entry_year ? ` (${data.notice.entry_year} E.C.)` : ''}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Gender</p>
                  <p className="font-medium">{data.notice.gender}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">College</p>
                  <p className="font-medium">{data.notice.college}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Department</p>
                  <p className="font-medium">{data.notice.department}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Assigned Dormitory</p>
                  <p className="font-mono font-semibold">
                    {data.notice.block_code} · Floor {data.notice.floor_number} · {data.notice.room_number} · Bed {data.notice.bed_number}
                  </p>
                </div>
              </div>

              <p className="text-sm leading-relaxed text-slate-800">
                This notice serves as an official warning regarding your nightly dormitory attendance record. According to Samara University residence regulations, a student receives an automatic attendance warning when unexcused <span className="font-semibold">Absent (ቀርቷል)</span> records exceed <span className="font-mono font-semibold">{data.notice.threshold_used}</span> day(s) ({data.settings.mode} absences). Approved <span className="font-medium">Permission (ፈቃድ)</span>, <span className="font-medium">Sick (የታመመ)</span>, and <span className="font-medium">Late</span> records are strictly excluded from absence totals.
              </p>

              <p className="text-sm leading-relaxed text-slate-800">
                Our records indicate you have accumulated <span className="font-mono font-bold text-rose-700">{data.notice.absence_count} Absent</span> night(s) on the dates listed below:
              </p>

              <div className="border border-slate-300 rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-slate-100 border-b border-slate-300 text-left text-xs font-semibold text-slate-700">
                      <th className="px-4 py-2">#</th>
                      <th className="px-4 py-2">Attendance Date</th>
                      <th className="px-4 py-2">Session</th>
                      <th className="px-4 py-2">Status</th>
                      <th className="px-4 py-2">Proctor Remark</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {data.absentDates.map((d, i) => (
                      <tr key={d.attendance_date}>
                        <td className="px-4 py-2 font-mono tabular-nums text-xs">{i + 1}</td>
                        <td className="px-4 py-2 font-mono tabular-nums">{d.attendance_date}</td>
                        <td className="px-4 py-2">Nightly</td>
                        <td className="px-4 py-2 font-semibold text-rose-700">Absent (ቀርቷል)</td>
                        <td className="px-4 py-2 text-slate-600">{d.remark || 'No remark recorded'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="text-sm leading-relaxed text-slate-800">
                You are required to report immediately to the Office of the Administrator or your assigned block proctor to acknowledge this warning and provide any valid supporting documentation. Continued unexcused absences may result in further administrative action in accordance with university dormitory policy.
              </p>

              {/* Signature block */}
              <div className="grid grid-cols-2 gap-12 pt-10 text-xs">
                <div>
                  <div className="border-b border-slate-400 h-8" />
                  <p className="mt-2 font-semibold text-slate-800">
                    {data.notice.issued_by_name || 'Administrator'}
                  </p>
                  <p className="text-slate-500">
                    Authorized Officer {data.notice.issued_by_id ? `(${data.notice.issued_by_id})` : ''}
                  </p>
                </div>
                <div>
                  <div className="border-b border-slate-400 h-8" />
                  <p className="mt-2 font-semibold text-slate-800">Student Acknowledgment Signature</p>
                  <p className="text-slate-500">Name: {data.notice.full_name} · Date: ____________</p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
