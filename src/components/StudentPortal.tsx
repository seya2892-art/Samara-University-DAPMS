import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  FileText,
  Lock,
  MapPin,
  RefreshCw,
  Send,
  ShieldCheck,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import { ATTENDANCE_LABELS, type AttendanceStatus, type WarningSettings } from '../types.ts';
import { MawchaStudentSection } from './MawchaStudentSection.tsx';

const RESTRICTED_BANNER_MESSAGE =
  'Access to this service is currently restricted. Please contact the University Administration.';

const FACILITY_CATEGORIES = [
  'Bed',
  'Locker',
  'Electrical switch',
  'Table',
  'Toilet',
  'Shower',
  'Fridge',
  'Other',
] as const;

interface StudentServiceItem {
  id: number;
  service_id: number;
  service_code: string;
  service_name: string;
  description: string;
  service_status: 'ACTIVE' | 'RESTRICTED' | 'PENDING' | 'REVOKED';
  restriction_reason: string;
  granted_at: string;
  updated_at: string;
}

interface StudentServiceSummary {
  active: number;
  restricted: number;
  pending: number;
  revoked: number;
  total: number;
}

interface StudentDashboardData {
  profile: {
    id: number;
    student_id: string;
    normalized_student_id?: string;
    entry_year?: number;
    full_name: string;
    gender: string;
    college: string;
    department: string;
    program: string;
    admission_status: string;
    status: string;
    registered_at: string;
    email: string;
    phone: string;
    block_code: string | null;
    block_name: string | null;
    floor_number: number | null;
    room_number: string | null;
    bed_number: number | null;
    accommodation_restricted?: boolean;
  };
  summary: {
    totalAbsent: number;
    present: number;
    permission: number;
    sick: number;
    late: number;
    totalDays: number;
    restricted?: boolean;
  };
  warningSettings: WarningSettings;
  history: Array<{ attendance_date: string; session: string; status: AttendanceStatus; remark: string }>;
  warnings: Array<{ id: number; notice_ref: string; absence_count: number; threshold_used: number; status: string; notice_issued_at: string | null; remarks: string; created_at: string }>;
  requests: Array<{ id: number; request_type: string; start_date: string; end_date: string; reason: string; status: string; review_note: string; created_at: string }>;
  services?: StudentServiceItem[];
  serviceSummary?: StudentServiceSummary;
  access?: {
    dormAllowed: boolean;
    attendanceAllowed: boolean;
    requestsAllowed: boolean;
    facilityAllowed: boolean;
    mapAllowed: boolean;
  };
  facilityReportsCount?: number;
}

interface FacilityReportItem {
  id: number;
  category: string;
  location_detail: string;
  description: string;
  priority: string;
  status: string;
  workflow_status: string;
  report_date: string;
  resolved_at: string | null;
  updated_at: string;
  review_note: string;
  photo_data: string;
  block_code: string;
  floor_number: number | null;
  room_number: string | null;
}

interface StudentMapPayload {
  campus: {
    campus_lat: number;
    campus_lng: number;
    campus_location_verified: number;
    geofence_radius_m: number;
    gps_verification_enabled: number;
  } | null;
  assignedBlock: {
    id: number | null;
    block_code: string | null;
    name: string | null;
    gender: string | null;
    latitude: number | null;
    longitude: number | null;
    location_verified: number;
    floor_number: number | null;
    room_number: string | null;
    bed_number: number | null;
  } | null;
}

interface StudentPortalProps {
  section: string;
  onOpenNotice: (warningId: number) => void;
}

function serviceBadgeClass(status: string): string {
  switch (status) {
    case 'ACTIVE':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'PENDING':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'REVOKED':
      return 'bg-rose-100 text-rose-900 border-rose-300';
    default:
      return 'bg-rose-50 text-rose-800 border-rose-200';
  }
}

function workflowStatusClass(status: string): string {
  switch (status) {
    case 'Resolved':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'In Progress':
      return 'bg-sky-50 text-sky-800 border-sky-200';
    case 'Under Review':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'Rejected':
      return 'bg-rose-50 text-rose-800 border-rose-200';
    default:
      return 'bg-slate-100 text-slate-800 border-slate-200';
  }
}

function RestrictedNotice({ title, reason }: { title: string; reason?: string }) {
  return (
    <div className="bg-white border border-rose-200 rounded-xl p-6 max-w-2xl space-y-2.5">
      <div className="flex items-start gap-3">
        <div className="rounded-lg bg-rose-50 border border-rose-200 p-2 text-rose-700 shrink-0">
          <Lock className="h-5 w-5" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-bold text-slate-900">{title}</h2>
          <p className="text-sm text-rose-800">{RESTRICTED_BANNER_MESSAGE}</p>
          {reason && (
            <p className="text-xs text-slate-600 pt-1">
              <span className="font-semibold">Recorded Reason:</span> {reason}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function makeMarkerIcon(label: string, color: string, ring = '#ffffff') {
  return L.divIcon({
    className: '',
    html: `<div style="display:flex;align-items:center;justify-content:center;min-width:34px;height:26px;padding:0 6px;border-radius:8px;background:${color};color:#fff;font-weight:700;font-size:11px;border:2px solid ${ring};box-shadow:0 2px 6px rgba(15,33,64,0.35);white-space:nowrap;">${label}</div>`,
    iconSize: [36, 26],
    iconAnchor: [18, 13],
  });
}

function StudentFacilityReportsView({
  allowed,
  restrictionReason,
  defaultLocation,
}: {
  allowed: boolean;
  restrictionReason?: string;
  defaultLocation: string;
}) {
  const [reports, setReports] = useState<FacilityReportItem[]>([]);
  const [loading, setLoading] = useState(allowed);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [category, setCategory] = useState<string>('Bed');
  const [locationDetail, setLocationDetail] = useState(defaultLocation);
  const [description, setDescription] = useState('');
  const [photoData, setPhotoData] = useState('');
  const [photoName, setPhotoName] = useState('');

  const loadReports = () => {
    if (!allowed) return;
    setLoading(true);
    setError(null);
    apiRequest<{ reports: FacilityReportItem[] }>('/api/student/facility-reports')
      .then((res) => setReports(res.reports))
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load facility reports.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadReports();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed]);

  if (!allowed) {
    return <RestrictedNotice title="Facility / Damage Reports" reason={restrictionReason} />;
  }

  const handlePhotoChange = (e: ChangeEvent<HTMLInputElement>) => {
    setError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setError('Only PNG, JPEG, or WebP images are allowed.');
      e.target.value = '';
      return;
    }
    if (file.size > 1.5 * 1024 * 1024) {
      setError('Attached image must be smaller than 1.5 MB.');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPhotoData(reader.result);
        setPhotoName(file.name);
      }
    };
    reader.onerror = () => setError('Unable to read the selected image.');
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setSubmitting(true);
    try {
      await apiRequest('/api/student/facility-reports', {
        method: 'POST',
        body: JSON.stringify({
          category,
          location_detail: locationDetail.trim(),
          description: description.trim(),
          photo_data: photoData,
        }),
      });
      setDescription('');
      setPhotoData('');
      setPhotoName('');
      setFeedback('Your facility / damage report has been submitted to the maintenance desk.');
      loadReports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit facility report.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-900">Facility &amp; Damage Reports</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Report broken furniture or utilities in your assigned dormitory. Only your own submitted reports are shown below.
        </p>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs sm:text-sm text-rose-800">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs sm:text-sm text-emerald-800">
          {feedback}
        </div>
      )}

      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-6 max-w-2xl space-y-4 text-xs">
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <Wrench className="h-4 w-4 text-navy-900" />
          <h3 className="text-sm font-bold text-slate-900">Submit New Damage Report</h3>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Category *</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              {FACILITY_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Location Detail</label>
            <input
              type="text"
              value={locationDetail}
              onChange={(e) => setLocationDetail(e.target.value)}
              placeholder="Block, floor, room, or fixture..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2"
            />
          </div>
        </div>
        <div>
          <label className="block font-semibold text-slate-700 mb-1">Description *</label>
          <textarea
            required
            minLength={5}
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe the damage or fault clearly (at least 5 characters)..."
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
          />
        </div>
        <div>
          <label className="block font-semibold text-slate-700 mb-1">Optional Photo (PNG, JPEG, WebP · max 1.5 MB)</label>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
              <Upload className="h-3.5 w-3.5" />
              {photoName ? 'Change Photo' : 'Attach Photo'}
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handlePhotoChange} className="hidden" />
            </label>
            {photoName && (
              <span className="inline-flex items-center gap-1.5 text-slate-600">
                <span className="truncate max-w-[200px]">{photoName}</span>
                <button
                  type="button"
                  onClick={() => { setPhotoData(''); setPhotoName(''); }}
                  className="text-rose-600 hover:text-rose-800 cursor-pointer"
                  aria-label="Remove attached photo"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            )}
          </div>
          {photoData && (
            <img src={photoData} alt="Selected damage preview" className="mt-2 h-24 w-auto rounded-lg border border-slate-200 object-cover" />
          )}
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white hover:bg-navy-800 disabled:opacity-60 cursor-pointer"
        >
          <Send className="h-3.5 w-3.5" /> {submitting ? 'Submitting...' : 'Submit Report'}
        </button>
      </form>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">My Submitted Reports</h3>
          <span className="font-mono text-xs text-slate-500">{reports.length} report(s)</span>
        </div>
        <div className="overflow-x-auto table-scroll">
          {loading ? (
            <div className="p-6 text-xs text-slate-500">Loading your reports...</div>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Category</th>
                  <th className="px-4 py-2.5">Location</th>
                  <th className="px-4 py-2.5">Description</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Review Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reports.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-6 text-center text-xs text-slate-500">
                      You have not submitted any facility or damage reports yet.
                    </td>
                  </tr>
                ) : (
                  reports.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-2.5 font-mono text-xs whitespace-nowrap">{r.report_date}</td>
                      <td className="px-4 py-2.5 text-xs font-semibold whitespace-nowrap">{r.category}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">{r.location_detail}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-700 max-w-xs">
                        <p>{r.description}</p>
                        {r.photo_data && (
                          <img src={r.photo_data} alt={`Report ${r.id} attachment`} className="mt-1.5 h-14 w-auto rounded border border-slate-200 object-cover" />
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs whitespace-nowrap">
                        <span className={`inline-block rounded-md border px-2 py-0.5 text-[11px] font-semibold ${workflowStatusClass(r.workflow_status || r.status)}`}>
                          {r.workflow_status || r.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">{r.review_note || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function StudentCampusMapView({
  allowed,
  restrictionReason,
}: {
  allowed: boolean;
  restrictionReason?: string;
}) {
  const mapElRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const userLayerRef = useRef<L.LayerGroup | null>(null);

  const [mapData, setMapData] = useState<StudentMapPayload | null>(null);
  const [loading, setLoading] = useState(allowed);
  const [error, setError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [gpsFeedback, setGpsFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [userGps, setUserGps] = useState<{ lat: number; lng: number; accuracy: number } | null>(null);

  useEffect(() => {
    if (!allowed) return;
    setLoading(true);
    setError(null);
    apiRequest<StudentMapPayload>('/api/student/map')
      .then(setMapData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load campus map.'))
      .finally(() => setLoading(false));
  }, [allowed]);

  useEffect(() => {
    if (!allowed || !mapElRef.current || mapRef.current) return;
    const cLat = mapData?.campus?.campus_lat ?? 11.7932;
    const cLng = mapData?.campus?.campus_lng ?? 41.0058;
    const map = L.map(mapElRef.current, { center: [cLat, cLng], zoom: 15 });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    layerRef.current = L.layerGroup().addTo(map);
    userLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [allowed, loading, mapData?.campus?.campus_lat, mapData?.campus?.campus_lng]);

  useEffect(() => {
    const layer = layerRef.current;
    const map = mapRef.current;
    if (!layer || !map || !mapData?.campus) return;
    layer.clearLayers();

    const { campus, assignedBlock } = mapData;
    L.circle([campus.campus_lat, campus.campus_lng], {
      radius: campus.geofence_radius_m,
      color: campus.campus_location_verified ? '#1d4ed8' : '#d97706',
      fillColor: campus.campus_location_verified ? '#3b82f6' : '#f59e0b',
      fillOpacity: 0.08,
      weight: 2,
      dashArray: campus.campus_location_verified ? undefined : '6 6',
    }).addTo(layer);

    L.marker([campus.campus_lat, campus.campus_lng], {
      icon: makeMarkerIcon('SU', campus.campus_location_verified ? '#0f2140' : '#b45309'),
    })
      .bindPopup(
        `<strong>Samara University Center</strong><br/>` +
          `${campus.campus_lat.toFixed(5)}, ${campus.campus_lng.toFixed(5)}<br/>` +
          `${campus.campus_location_verified ? 'Admin Verified' : 'Unverified default (Semera)'}`
      )
      .addTo(layer);

    if (assignedBlock && assignedBlock.block_code && assignedBlock.latitude !== null && assignedBlock.longitude !== null) {
      const color = assignedBlock.gender === 'Female' ? '#0284c7' : '#1d4ed8';
      const ring = assignedBlock.location_verified ? '#10b981' : '#f59e0b';
      L.marker([assignedBlock.latitude, assignedBlock.longitude], {
        icon: makeMarkerIcon(assignedBlock.block_code, color, ring),
      })
        .bindPopup(
          `<strong>My Assigned Block: ${assignedBlock.block_code}</strong><br/>` +
            `Floor ${assignedBlock.floor_number ?? '-'} · ${assignedBlock.room_number || 'Dorm'} · Bed ${assignedBlock.bed_number ?? '-'}`
        )
        .addTo(layer);
      map.setView([assignedBlock.latitude, assignedBlock.longitude], 16);
    } else {
      map.setView([campus.campus_lat, campus.campus_lng], 15);
    }
  }, [mapData]);

  useEffect(() => {
    const layer = userLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (!userGps) return;
    L.circle([userGps.lat, userGps.lng], {
      radius: Math.max(userGps.accuracy, 10),
      color: '#059669',
      fillColor: '#10b981',
      fillOpacity: 0.16,
      weight: 1.5,
    }).addTo(layer);
    L.circleMarker([userGps.lat, userGps.lng], {
      radius: 7,
      color: '#ffffff',
      weight: 2,
      fillColor: '#059669',
      fillOpacity: 1,
    })
      .bindPopup(`<strong>My Location</strong><br/>Accuracy: ±${Math.round(userGps.accuracy)} m`)
      .addTo(layer);
  }, [userGps]);

  if (!allowed) {
    return <RestrictedNotice title="Campus Map & GPS" reason={restrictionReason} />;
  }

  const handleLocateMe = () => {
    setGpsFeedback(null);
    if (!navigator.geolocation) {
      setGpsFeedback({ type: 'err', text: 'Geolocation is not supported by your browser.' });
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const next = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
        setUserGps(next);
        mapRef.current?.setView([next.lat, next.lng], 17);
        setLocating(false);
        setGpsFeedback({
          type: 'ok',
          text: `Current position found (${next.lat.toFixed(5)}, ${next.lng.toFixed(5)}, accuracy ±${Math.round(next.accuracy)} m).`,
        });
      },
      (err) => {
        setLocating(false);
        setGpsFeedback({ type: 'err', text: `Location unavailable: ${err.message}.` });
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const assigned = mapData?.assignedBlock;
  const campus = mapData?.campus;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900">Campus Map &amp; Assigned Dormitory</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Shows the Samara University campus center and your assigned block only. GPS is requested only when you click Locate Me.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleLocateMe}
            disabled={locating}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
          >
            {locating ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Crosshair className="h-3.5 w-3.5" />}
            Locate Me
          </button>
          {campus && (
            <button
              type="button"
              onClick={() => mapRef.current?.setView([campus.campus_lat, campus.campus_lng], 15)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <MapPin className="h-3.5 w-3.5" /> Center on Campus
            </button>
          )}
        </div>
      </div>

      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">{error}</div>}
      {gpsFeedback && (
        <div
          className={`rounded-lg border px-4 py-2.5 text-xs ${
            gpsFeedback.type === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {gpsFeedback.text}
        </div>
      )}

      {assigned?.block_code && (assigned.latitude === null || assigned.longitude === null) && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          Coordinates for your assigned block (<strong className="font-mono">{assigned.block_code}</strong>) have not been pinned by the University Administration yet. Showing campus center.
        </div>
      )}

      {assigned?.block_code && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div><p className="text-slate-500">Assigned Block</p><p className="font-mono font-bold text-navy-900 text-sm">{assigned.block_code}</p></div>
          <div><p className="text-slate-500">Floor</p><p className="font-mono font-semibold text-slate-900">{assigned.floor_number ?? '—'}</p></div>
          <div><p className="text-slate-500">Dorm Room</p><p className="font-mono font-semibold text-slate-900">{assigned.room_number ?? '—'}</p></div>
          <div><p className="text-slate-500">Bed Number</p><p className="font-mono font-semibold text-brand-blue">{assigned.bed_number ?? '—'}</p></div>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading ? (
          <div className="h-[420px] flex items-center justify-center text-xs text-slate-500">Loading map...</div>
        ) : (
          <div ref={mapElRef} className="h-[420px] w-full z-0" />
        )}
      </div>
    </div>
  );
}

export function StudentPortal({ section, onOpenNotice }: StudentPortalProps) {
  const [data, setData] = useState<StudentDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [reqError, setReqError] = useState<string | null>(null);

  const [reqForm, setReqForm] = useState({
    request_type: 'Permission' as 'Permission' | 'Sick',
    start_date: new Date().toISOString().slice(0, 10),
    end_date: new Date().toISOString().slice(0, 10),
    reason: '',
  });

  const load = () => {
    setLoading(true);
    apiRequest<StudentDashboardData>('/api/dashboard/student')
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load student portal.'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const handleRequestSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setReqError(null);
    try {
      await apiRequest('/api/requests', {
        method: 'POST',
        body: JSON.stringify(reqForm),
      });
      setReqForm({ ...reqForm, reason: '' });
      setFeedback('Your request has been submitted to your block proctor and residence office.');
      load();
    } catch (err) {
      setReqError(err instanceof Error ? err.message : 'Failed to submit request.');
    }
  };

  if (loading) return <div className="h-64 rounded-xl bg-white border border-slate-200 animate-pulse" />;
  if (error || !data) return <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-800">{error}</div>;

  const { profile, summary, warnings, history, requests, warningSettings } = data;
  const services = data.services || [];
  const serviceSummary = data.serviceSummary || { active: 0, restricted: 0, pending: 0, revoked: 0, total: services.length };
  const access = data.access || {
    dormAllowed: true,
    attendanceAllowed: true,
    requestsAllowed: true,
    facilityAllowed: true,
    mapAllowed: true,
  };
  const serviceReason = (code: string) =>
    services.find((s) => s.service_code === code)?.restriction_reason || undefined;

  const activeWarning = access.attendanceAllowed
    ? warnings.find((w) => w.status === 'Active' || w.status === 'Notice Issued')
    : undefined;

  if (section === 'profile') {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-6 max-w-2xl space-y-5">
        <h2 className="text-lg font-bold text-slate-900">My Student Profile</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          <div><p className="text-xs text-slate-500">Full Name</p><p className="font-semibold">{profile.full_name}</p></div>
          <div><p className="text-xs text-slate-500">Student ID</p><p className="font-mono font-semibold">{profile.student_id}</p></div>
          <div><p className="text-xs text-slate-500">Entry Year / Batch</p><p className="font-mono font-semibold">{profile.entry_year ? `${profile.entry_year} E.C.` : '—'}</p></div>
          <div><p className="text-xs text-slate-500">Gender</p><p>{profile.gender}</p></div>
          <div><p className="text-xs text-slate-500">Admission Status</p><p>{profile.admission_status}</p></div>
          <div><p className="text-xs text-slate-500">College</p><p>{profile.college}</p></div>
          <div><p className="text-xs text-slate-500">Department</p><p>{profile.department}</p></div>
          <div><p className="text-xs text-slate-500">Program</p><p>{profile.program || '—'}</p></div>
          <div><p className="text-xs text-slate-500">Email</p><p className="text-xs">{profile.email}</p></div>
          <div><p className="text-xs text-slate-500">Registered Date</p><p className="font-mono text-xs">{profile.registered_at}</p></div>
        </div>
      </div>
    );
  }

  if (section === 'services') {
    return (
      <div className="space-y-5 max-w-4xl">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900">My Service Access</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Live database-verified access permissions for Samara University student dormitory services.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs font-mono">
            <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-emerald-800 font-semibold">
              {serviceSummary.active}/{serviceSummary.total} Active
            </span>
            {serviceSummary.restricted + serviceSummary.revoked > 0 && (
              <span className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-800 font-semibold">
                {serviceSummary.restricted + serviceSummary.revoked} Restricted
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3">
          {services.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 text-xs text-slate-500">
              No service access records have been provisioned yet. Please contact the University Administration.
            </div>
          ) : (
            services.map((svc) => (
              <div
                key={svc.service_code}
                className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-navy-900 shrink-0" />
                    <p className="text-sm font-bold text-slate-900">{svc.service_name}</p>
                  </div>
                  <p className="text-xs text-slate-600">{svc.description}</p>
                  {svc.service_status !== 'ACTIVE' && svc.restriction_reason && (
                    <p className="text-xs text-rose-700">
                      <span className="font-semibold">Reason:</span> {svc.restriction_reason}
                    </p>
                  )}
                </div>
                <span className={`shrink-0 self-start sm:self-center rounded-md border px-2.5 py-1 text-[11px] font-bold ${serviceBadgeClass(svc.service_status)}`}>
                  {svc.service_status}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  if (section === 'dorm') {
    if (!access.dormAllowed) {
      return <RestrictedNotice title="My Dormitory Assignment" reason={serviceReason('DORM_BED_ACCESS')} />;
    }
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-6 max-w-2xl space-y-5">
        <h2 className="text-lg font-bold text-slate-900">My Dormitory Assignment</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-slate-100 pt-4">
          <div><p className="text-xs text-slate-500">Block</p><p className="font-mono text-2xl font-bold text-navy-900">{profile.block_code || '—'}</p></div>
          <div><p className="text-xs text-slate-500">Floor</p><p className="font-mono text-2xl font-bold text-slate-900">{profile.floor_number ?? '—'}</p></div>
          <div><p className="text-xs text-slate-500">Dorm Room</p><p className="font-mono text-2xl font-bold text-slate-900">{profile.room_number || '—'}</p></div>
          <div><p className="text-xs text-slate-500">Bed Number</p><p className="font-mono text-2xl font-bold text-brand-blue">{profile.bed_number ?? '—'}</p></div>
        </div>
        <p className="text-xs text-slate-500">
          {profile.gender} residence allocation · Please keep your assigned bed, locker, charging socket, and study table in good condition and report any maintenance issue through Facility / Damage Reports.
        </p>
      </div>
    );
  }

  if (section === 'warnings') {
    if (!access.attendanceAllowed) {
      return <RestrictedNotice title="My Attendance Warnings" reason={serviceReason('NIGHTLY_ATTENDANCE')} />;
    }
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-bold text-slate-900">My Attendance Warnings</h2>
        {warnings.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 flex items-center gap-3 text-sm text-emerald-800">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            <span>You have no attendance warnings. Current unexcused absences: <strong className="font-mono">{summary.totalAbsent}</strong> (threshold: &gt;{warningSettings.threshold} days).</span>
          </div>
        ) : (
          <div className="space-y-3">
            {warnings.map((w) => (
              <div key={w.id} className="bg-white border border-rose-200 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="font-mono text-xs font-semibold text-rose-700">{w.notice_ref} · {w.status}</p>
                  <p className="text-sm font-bold text-slate-900 mt-1">{w.absence_count} Absent Night(s) — Threshold &gt;{w.threshold_used}</p>
                  <p className="text-xs text-slate-600 mt-1">{w.remarks}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenNotice(w.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  <FileText className="h-3.5 w-3.5" /> View / Print Notice
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (section === 'requests') {
    if (!access.requestsAllowed) {
      return <RestrictedNotice title="Permission & Sick-Leave Requests" reason={serviceReason('PERMISSION_SICK_REQUEST')} />;
    }
    return (
      <div className="space-y-6">
        <h2 className="text-lg font-bold text-slate-900">Permission &amp; Sick-Leave Requests</h2>
        {reqError && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{reqError}</div>}
        {feedback && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{feedback}</div>}
        <form onSubmit={handleRequestSubmit} className="bg-white border border-slate-200 rounded-xl p-6 max-w-2xl space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Request Type</label>
              <select value={reqForm.request_type} onChange={(e) => setReqForm({ ...reqForm, request_type: e.target.value as 'Permission' | 'Sick' })} className="w-full rounded-lg border border-slate-300 px-3 py-2">
                <option value="Permission">Permission (ፈቃድ)</option>
                <option value="Sick">Sick Leave (የታመመ)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Start Date</label>
              <input required type="date" value={reqForm.start_date} onChange={(e) => setReqForm({ ...reqForm, start_date: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">End Date</label>
              <input required type="date" value={reqForm.end_date} onChange={(e) => setReqForm({ ...reqForm, end_date: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            </div>
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Reason &amp; Supporting Note</label>
            <textarea required rows={3} value={reqForm.reason} onChange={(e) => setReqForm({ ...reqForm, reason: e.target.value })} placeholder="Provide reason or clinic slip reference..." className="w-full rounded-lg border border-slate-300 px-3 py-2" />
          </div>
          <button type="submit" className="inline-flex items-center gap-1.5 rounded-lg bg-navy-900 px-4 py-2 font-semibold text-white cursor-pointer">
            <Send className="h-3.5 w-3.5" /> Submit Request
          </button>
        </form>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">Dates</th>
                <th className="px-4 py-2.5">Reason</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Reviewer Note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {requests.length === 0 ? (
                <tr><td colSpan={5} className="px-4 py-6 text-center text-xs text-slate-500">No requests submitted yet.</td></tr>
              ) : (
                requests.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2.5 text-xs font-semibold">{r.request_type}</td>
                    <td className="px-4 py-2.5 font-mono text-xs">{r.start_date} → {r.end_date}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">{r.reason}</td>
                    <td className={`px-4 py-2.5 text-xs font-semibold ${r.status === 'Approved' ? 'text-emerald-700' : r.status === 'Rejected' ? 'text-rose-700' : 'text-amber-700'}`}>{r.status}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-500">{r.review_note || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (section === 'damage-reports') {
    const defaultLoc = profile.block_code
      ? `${profile.block_code} · Floor ${profile.floor_number ?? '-'} · ${profile.room_number || 'Dorm'}`
      : '';
    return (
      <StudentFacilityReportsView
        allowed={access.facilityAllowed}
        restrictionReason={serviceReason('FACILITY_DAMAGE_REPORT')}
        defaultLocation={defaultLoc}
      />
    );
  }

  if (section === 'campus-map') {
    return (
      <StudentCampusMapView
        allowed={access.mapAllowed}
        restrictionReason={serviceReason('CAMPUS_MAP_GPS')}
      />
    );
  }

  if (section === 'mawcha') {
    return <MawchaStudentSection />;
  }

  if (section === 'attendance' && !access.attendanceAllowed) {
    return <RestrictedNotice title="My Nightly Attendance" reason={serviceReason('NIGHTLY_ATTENDANCE')} />;
  }

  // Default: dashboard or my attendance
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-slate-900 tracking-tight">Welcome, {profile.full_name}</h2>
        <p className="text-sm text-slate-500 mt-0.5">
          <span className="font-mono">{profile.student_id}</span>
          {profile.entry_year ? ` · ${profile.entry_year} E.C.` : ''} · {profile.department} · {profile.admission_status}
        </p>
      </div>

      {activeWarning && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-bold text-rose-900">Attendance Warning Active ({activeWarning.notice_ref})</p>
              <p className="text-xs text-rose-800 mt-0.5">
                You have {activeWarning.absence_count} unexcused Absent night(s), exceeding the threshold of {activeWarning.threshold_used} days. Please contact the Student Housing Administration office.
              </p>
            </div>
          </div>
          <button type="button" onClick={() => onOpenNotice(activeWarning.id)} className="rounded-lg bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-800 cursor-pointer">
            View Official Notice
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <div className="col-span-2 lg:col-span-1 bg-navy-900 text-white rounded-xl p-4">
          <p className="text-xs text-sky-200">My Dormitory</p>
          {access.dormAllowed ? (
            <>
              <p className="mt-1 font-mono text-lg font-bold">{profile.block_code || '—'} · {profile.room_number || '—'}</p>
              <p className="text-xs text-slate-300">Floor {profile.floor_number ?? '—'} · Bed {profile.bed_number ?? '—'}</p>
            </>
          ) : (
            <p className="mt-2 text-xs text-rose-200 flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 shrink-0" /> Restricted
            </p>
          )}
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Present (ተገኝቷል)</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-emerald-700 tabular-nums">
            {access.attendanceAllowed ? summary.present : '—'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Absent (ቀርቷል)</p>
          <p className={`mt-1 font-mono text-2xl font-semibold tabular-nums ${access.attendanceAllowed && summary.totalAbsent > warningSettings.threshold ? 'text-rose-700' : 'text-slate-900'}`}>
            {access.attendanceAllowed ? summary.totalAbsent : '—'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Permission (ፈቃድ)</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-sky-700 tabular-nums">
            {access.attendanceAllowed ? summary.permission : '—'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Sick (የታመመ)</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-amber-700 tabular-nums">
            {access.attendanceAllowed ? summary.sick : '—'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Late (ዘግይቶ የገባ)</p>
          <p className="mt-1 font-mono text-2xl font-semibold text-indigo-700 tabular-nums">
            {access.attendanceAllowed ? summary.late : '—'}
          </p>
        </div>
      </div>

      {section === 'dashboard' && services.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-navy-900" /> My Service Access Summary
            </h3>
            <span className="font-mono text-xs text-slate-600">
              {serviceSummary.active}/{serviceSummary.total} Active
              {data.facilityReportsCount ? ` · ${data.facilityReportsCount} report(s)` : ''}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            {services.map((svc) => (
              <div key={svc.service_code} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1.5">
                <p className="text-xs font-semibold text-slate-900 leading-snug">{svc.service_name}</p>
                <span className={`inline-block rounded-md border px-2 py-0.5 text-[10px] font-bold ${serviceBadgeClass(svc.service_status)}`}>
                  {svc.service_status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {access.attendanceAllowed ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Personal Nightly Attendance History</h3>
          </div>
          <div className="overflow-x-auto table-scroll">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-xs font-semibold text-slate-600">
                  <th className="px-4 py-2.5">Date</th>
                  <th className="px-4 py-2.5">Session</th>
                  <th className="px-4 py-2.5">Status (English / አማርኛ)</th>
                  <th className="px-4 py-2.5">Proctor Remark</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-xs text-slate-500">
                      No nightly attendance records have been posted yet.
                    </td>
                  </tr>
                ) : (
                  history.map((h) => {
                    const meta = ATTENDANCE_LABELS[h.status] || ATTENDANCE_LABELS.Present;
                    return (
                      <tr key={h.attendance_date}>
                        <td className="px-4 py-2.5 font-mono text-xs">{h.attendance_date}</td>
                        <td className="px-4 py-2.5 text-xs text-slate-600">{h.session}</td>
                        <td className={`px-4 py-2.5 text-xs font-semibold ${meta.textClass}`}>
                          {meta.en} ({meta.am})
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-600">{h.remark || '—'}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <RestrictedNotice title="Nightly Attendance History" reason={serviceReason('NIGHTLY_ATTENDANCE')} />
      )}
    </div>
  );
}
