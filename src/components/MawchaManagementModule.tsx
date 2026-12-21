import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Ban,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileCheck2,
  LogOut,
  Plus,
  Printer,
  RotateCcw,
  ScanLine,
  Search,
  Settings,
  ShieldCheck,
  Undo2,
  X,
  XCircle,
} from 'lucide-react';
import jsQR from 'jsqr';
import { apiRequest, downloadAuthenticatedFile } from '../api.ts';
import { SU_DATA } from '../../shared/suData.ts';
import type { AuthUser } from '../types.ts';
import { MawchaSlipModal, type MawchaPassRecord } from './MawchaSlipModal.tsx';

type SubTab = 'requests' | 'passes' | 'verify' | 'issue' | 'events' | 'settings';
type ClearanceItemStatus = 'CLEARED' | 'DAMAGED' | 'MISSING' | 'NOT_APPLICABLE';

interface MawchaCounts {
  totalRequests: number;
  pendingRequests: number;
  issuedPasses: number;
  outsideCampus: number;
  returnedStudents: number;
  rejectedRequests: number;
  cancelledPasses: number;
  expiredPasses: number;
  expiredOrCancelled: number;
}

interface BlockOption {
  id: number;
  block_code: string;
  name: string;
}

interface MawchaRequestItem {
  id: number;
  request_ref: string;
  student_id: number;
  display_student_id: string;
  student_name: string;
  entry_year: number;
  block_id: number;
  block_code: string;
  room_number: string;
  bed_number: number | null;
  exit_date: string;
  expected_return_date?: string | null;
  reason: string;
  explanation: string;
  emergency_contact: string;
  status: string;
  rejection_reason?: string | null;
  created_at: string;
}

interface EligibleStudent {
  id: number;
  student_id: string;
  normalized_student_id: string;
  full_name: string;
  entry_year: number;
  gender: string;
  department: string;
  block_code: string;
  room_number: string;
  bed_number: number | null;
}

interface VerificationEvent {
  id: number;
  pass_code_attempted: string;
  result: string;
  gate_label: string;
  ip_address: string;
  note: string;
  created_at: string;
}

interface VerifyPassDetails {
  id: number;
  pass_code: string;
  student_name: string;
  student_id: string;
  entry_year: number;
  gender: string;
  block_code: string;
  room_number: string;
  bed_number: number | null;
  exit_date: string;
  expected_return_date: string | null;
  reason: string;
  issuer_id: string;
  issuer_name: string;
  clearance_status: string;
  expires_at: string;
  status: string;
  gate_exited_at: string | null;
  returned_at: string | null;
  cancellation_reason: string;
}

interface VerifyResult {
  state: 'VALID' | 'ALREADY_USED' | 'RETURNED' | 'INVALID';
  indicator: string;
  reason?: string;
  token_verified?: boolean;
  pass?: VerifyPassDetails;
}

interface MawchaSettings {
  default_validity_hours: number;
  max_pass_days: number;
  university_timezone: string;
  attendance_cutoff_hour: number;
}

interface IssueTarget {
  mode: 'request' | 'direct';
  requestId?: number;
  studentDbId: number;
  studentName: string;
  studentCode: string;
  blockCode: string;
  roomNumber: string;
  exitDate: string;
  expectedReturnDate: string;
  reason: string;
  explanation: string;
  emergencyContact: string;
}

const CLEARANCE_ITEMS = [...SU_DATA.propertyClearanceItems];

function emptyClearanceItems() {
  return CLEARANCE_ITEMS.map((item_name) => ({
    item_name,
    item_status: 'CLEARED' as ClearanceItemStatus,
    remarks: '',
  }));
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

interface BarcodeDetectorLike {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
}

export function MawchaManagementModule({
  user,
  initialVerify,
}: {
  user: AuthUser;
  initialVerify?: { code: string; token?: string } | null;
}) {
  const isAdmin = user.role === 'admin';
  const [subTab, setSubTab] = useState<SubTab>(initialVerify?.code ? 'verify' : 'requests');
  const [counts, setCounts] = useState<MawchaCounts>({
    totalRequests: 0,
    pendingRequests: 0,
    issuedPasses: 0,
    outsideCampus: 0,
    returnedStudents: 0,
    rejectedRequests: 0,
    cancelledPasses: 0,
    expiredPasses: 0,
    expiredOrCancelled: 0,
  });
  const [requests, setRequests] = useState<MawchaRequestItem[]>([]);
  const [passes, setPasses] = useState<MawchaPassRecord[]>([]);
  const [blocks, setBlocks] = useState<BlockOption[]>([]);
  const [today, setToday] = useState(() => new Date().toISOString().slice(0, 10));

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [blockFilter, setBlockFilter] = useState('');
  const [exitDateFilter, setExitDateFilter] = useState('');
  const [returnDateFilter, setReturnDateFilter] = useState('');
  const [exportStatus, setExportStatus] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Direct issuance search
  const [stuQuery, setStuQuery] = useState('');
  const [stuResults, setStuResults] = useState<EligibleStudent[]>([]);
  const [searchingStu, setSearchingStu] = useState(false);

  // Clearance + Issuance Modal (Option A & Option B)
  const [issueTarget, setIssueTarget] = useState<IssueTarget | null>(null);
  const [clearanceItems, setClearanceItems] = useState(emptyClearanceItems());
  const [clearanceRemarks, setClearanceRemarks] = useState('');
  const [adminOverride, setAdminOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [validityHours, setValidityHours] = useState(72);
  const [issuingBusy, setIssuingBusy] = useState(false);
  const [issueModalErr, setIssueModalErr] = useState<string | null>(null);

  // Reject / Cancel / Return-Correction modals
  const [rejectTarget, setRejectTarget] = useState<MawchaRequestItem | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [cancelTarget, setCancelTarget] = useState<MawchaPassRecord | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [correctReturnTarget, setCorrectReturnTarget] = useState<MawchaPassRecord | null>(null);
  const [correctReturnReason, setCorrectReturnReason] = useState('');

  // Internal Verification state (read-only lookup + separate Exit / Return actions)
  const [verifyCode, setVerifyCode] = useState(initialVerify?.code || '');
  const [verifyToken, setVerifyToken] = useState(initialVerify?.token || '');
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const scanActiveRef = useRef(false);
  const scanInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const lastScanRef = useRef<{ value: string; ts: number }>({ value: '', ts: 0 });
  const lookupAbortRef = useRef<AbortController | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Slip modal
  const [slipPass, setSlipPass] = useState<MawchaPassRecord | null>(null);

  // Events & Settings
  const [events, setEvents] = useState<VerificationEvent[]>([]);
  const [settings, setSettings] = useState<MawchaSettings>({
    default_validity_hours: 72,
    max_pass_days: 30,
    university_timezone: SU_DATA.universityTimezone,
    attendance_cutoff_hour: 21,
  });

  const stopCamera = () => {
    scanActiveRef.current = false;
    scanInFlightRef.current = false;
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        try { t.stop(); } catch { /* ignore */ }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      const attached = videoRef.current.srcObject as MediaStream | null;
      if (attached && typeof attached.getTracks === 'function') {
        attached.getTracks().forEach((t) => {
          try { t.stop(); } catch { /* ignore */ }
        });
      }
      videoRef.current.srcObject = null;
    }
    if (canvasRef.current) {
      canvasRef.current.width = 0;
      canvasRef.current.height = 0;
      canvasRef.current = null;
    }
    if (mountedRef.current) {
      setCameraActive(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopCamera();
      lookupAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (subTab !== 'verify') stopCamera();
  }, [subTab]);

  useEffect(() => {
    apiRequest<{ blocks: BlockOption[] }>('/api/blocks')
      .then((r) => setBlocks(r.blocks || []))
      .catch(() => {});
  }, []);

  const loadOverview = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (statusFilter) params.set('status', statusFilter);
    if (blockFilter) params.set('block_id', blockFilter);
    if (exitDateFilter) params.set('exit_date', exitDateFilter);
    if (returnDateFilter) params.set('expected_return_date', returnDateFilter);
    apiRequest<{
      counts: MawchaCounts;
      requests: MawchaRequestItem[];
      passes: MawchaPassRecord[];
      today: string;
      settings: MawchaSettings;
    }>(`/api/mawcha/overview?${params.toString()}`)
      .then((res) => {
        setCounts(res.counts);
        setRequests(res.requests || []);
        setPasses(res.passes || []);
        if (res.today) setToday(res.today);
        if (res.settings) {
          setSettings(res.settings);
          setValidityHours(res.settings.default_validity_hours || 72);
        }
      })
      .catch((err) => setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load Mawcha overview.' }))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadOverview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, blockFilter]);

  useEffect(() => {
    if (subTab === 'events') {
      apiRequest<{ events: VerificationEvent[] }>('/api/mawcha/events')
        .then((r) => setEvents(r.events || []))
        .catch(() => {});
    }
  }, [subTab]);

  const runVerifyLookup = async (codeRaw: string, tokenRaw: string) => {
    const cleanCode = codeRaw.trim().toUpperCase();
    if (!cleanCode) return;
    lookupAbortRef.current?.abort();
    const controller = new AbortController();
    lookupAbortRef.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 15000);

    setVerifyLoading(true);
    setVerifyResult(null);
    try {
      const qs = tokenRaw.trim() ? `?t=${encodeURIComponent(tokenRaw.trim())}` : '';
      const res = await apiRequest<VerifyResult>(`/api/mawcha/verify/${encodeURIComponent(cleanCode)}${qs}`, {
        signal: controller.signal,
      });
      if (mountedRef.current) setVerifyResult(res);
    } catch (err) {
      if (!mountedRef.current) return;
      const isAbort = err instanceof DOMException && err.name === 'AbortError';
      setVerifyResult({
        state: 'INVALID',
        indicator: 'INVALID / CANCELLED / EXPIRED',
        reason: isAbort
          ? 'Verification request timed out. Please check your connection and try again.'
          : err instanceof Error
            ? err.message
            : 'Pass could not be verified.',
      });
    } finally {
      window.clearTimeout(timer);
      if (lookupAbortRef.current === controller) lookupAbortRef.current = null;
      if (mountedRef.current) setVerifyLoading(false);
    }
  };

  useEffect(() => {
    if (initialVerify?.code) {
      setSubTab('verify');
      setVerifyCode(initialVerify.code);
      setVerifyToken(initialVerify.token || '');
      runVerifyLookup(initialVerify.code, initialVerify.token || '');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialVerify?.code, initialVerify?.token]);

  const parseScannedMawcha = (raw: string): { code: string; token: string } => {
    let extractedCode = raw.toUpperCase();
    let extractedToken = '';
    try {
      const url = new URL(raw);
      const codeParam = url.searchParams.get('code');
      const tokParam = url.searchParams.get('t') || '';
      if (codeParam) {
        extractedCode = codeParam.toUpperCase();
        extractedToken = tokParam;
      } else {
        const legacy = url.pathname.match(/\/verify-mawcha\/([^/]+)/i);
        if (legacy) {
          extractedCode = decodeURIComponent(legacy[1]).toUpperCase();
          extractedToken = tokParam;
        }
      }
    } catch {
      // plain pass code scanned
    }
    return { code: extractedCode, token: extractedToken };
  };

  const handleStartCameraScan = async () => {
    if (scanActiveRef.current) return;
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera access is unavailable. Enter the Pass Code manually below.');
      return;
    }

    const BD = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
    try {
      // Cap resolution to prevent mobile low-memory crashes
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 960 }, height: { ideal: 540 } },
        audio: false,
      });
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      scanActiveRef.current = true;
      setCameraActive(true);
      window.setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          videoRef.current.play().catch(() => {});
        }
      }, 40);

      const detector = BD ? new BD({ formats: ['qr_code'] }) : null;
      if (!canvasRef.current) canvasRef.current = document.createElement('canvas');

      const scanStep = async () => {
        if (!scanActiveRef.current || !mountedRef.current) return;
        const video = videoRef.current;
        if (video && video.readyState >= 2 && video.videoWidth > 0 && !scanInFlightRef.current) {
          scanInFlightRef.current = true;
          try {
            let raw = '';
            if (detector) {
              const hits = await detector.detect(video);
              raw = hits?.[0]?.rawValue?.trim() || '';
            } else if (canvasRef.current) {
              const canvas = canvasRef.current;
              const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
              canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
              canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
              const ctx = canvas.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const decoded = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
                raw = decoded?.data?.trim() || '';
              }
            }
            if (raw && scanActiveRef.current && mountedRef.current) {
              const now = Date.now();
              if (lastScanRef.current.value !== raw || now - lastScanRef.current.ts > 2000) {
                lastScanRef.current = { value: raw, ts: now };
                stopCamera();
                const { code, token } = parseScannedMawcha(raw);
                setVerifyCode(code);
                setVerifyToken(token);
                void runVerifyLookup(code, token);
                return;
              }
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : '';
            if (/low memory|out of memory|allocation/i.test(msg)) {
              stopCamera();
              if (mountedRef.current) {
                setCameraError('Low device memory paused camera scanning. Enter the Pass Code manually below.');
              }
              return;
            }
          } finally {
            scanInFlightRef.current = false;
          }
        }
        if (scanActiveRef.current && mountedRef.current) {
          scanTimerRef.current = window.setTimeout(() => void scanStep(), detector ? 280 : 400);
        }
      };

      scanTimerRef.current = window.setTimeout(() => void scanStep(), 250);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/NotAllowedError|permission/i.test(msg)) {
        setCameraError('Camera permission denied. Allow camera access or enter the Pass Code manually below.');
      } else if (/low memory|out of memory/i.test(msg)) {
        setCameraError('Insufficient device memory to start the camera. Close unused tabs or enter the Pass Code manually.');
      } else {
        setCameraError('No camera available or permission denied. Enter the Pass Code manually below.');
      }
      stopCamera();
    }
  };

  const handleExport = (format: 'csv' | 'xlsx') => {
    const params = new URLSearchParams({ format });
    if (blockFilter) params.set('block_id', blockFilter);
    if (exitDateFilter) params.set('from', exitDateFilter);
    if (returnDateFilter) params.set('to', returnDateFilter);

    const isReqExport = exportStatus === 'PENDING' || exportStatus === 'REJECTED';
    if (exportStatus !== 'ALL') {
      params.set('status', exportStatus);
    }
    const target = isReqExport ? 'requests' : 'passes';
    const fileTag = exportStatus === 'ALL' ? target : `${target}_${exportStatus.toLowerCase()}`;
    downloadAuthenticatedFile(`/api/mawcha/export/${target}?${params.toString()}`, `mawcha_${fileTag}.${format}`);
  };

  const handleStudentSearch = (q: string) => {
    setStuQuery(q);
    if (q.trim().length < 2) {
      setStuResults([]);
      return;
    }
    setSearchingStu(true);
    apiRequest<{ students: EligibleStudent[] }>(`/api/mawcha/students-search?q=${encodeURIComponent(q.trim())}`)
      .then((r) => setStuResults(r.students || []))
      .catch(() => setStuResults([]))
      .finally(() => setSearchingStu(false));
  };

  const openIssueFromRequest = (req: MawchaRequestItem) => {
    setClearanceItems(emptyClearanceItems());
    setClearanceRemarks('');
    setAdminOverride(false);
    setOverrideReason('');
    setIssueModalErr(null);
    setIssueTarget({
      mode: 'request',
      requestId: req.id,
      studentDbId: req.student_id,
      studentName: req.student_name,
      studentCode: req.display_student_id,
      blockCode: req.block_code,
      roomNumber: req.room_number,
      exitDate: req.exit_date,
      expectedReturnDate: req.expected_return_date || addDays(req.exit_date, 1),
      reason: req.reason,
      explanation: req.explanation || '',
      emergencyContact: req.emergency_contact || '',
    });
  };

  const openDirectIssue = (stu: EligibleStudent) => {
    setClearanceItems(emptyClearanceItems());
    setClearanceRemarks('');
    setAdminOverride(false);
    setOverrideReason('');
    setIssueModalErr(null);
    setIssueTarget({
      mode: 'direct',
      studentDbId: stu.id,
      studentName: stu.full_name,
      studentCode: stu.student_id,
      blockCode: stu.block_code,
      roomNumber: stu.room_number,
      exitDate: today,
      expectedReturnDate: addDays(today, 1),
      reason: SU_DATA.mawchaReasons[0],
      explanation: '',
      emergencyContact: '',
    });
  };

  const hasDamagedOrMissing = clearanceItems.some((i) => i.item_status === 'DAMAGED' || i.item_status === 'MISSING');

  const handleSaveClearanceAndIssue = async (e: FormEvent) => {
    e.preventDefault();
    if (!issueTarget) return;
    setIssueModalErr(null);

    if (!issueTarget.expectedReturnDate || issueTarget.expectedReturnDate <= issueTarget.exitDate) {
      setIssueModalErr('Expected return date must be later than the exit date.');
      return;
    }
    if (hasDamagedOrMissing && !adminOverride) {
      setIssueModalErr(
        isAdmin
          ? 'One or more property items are DAMAGED or MISSING. Resolve them or enable Admin Override with a mandatory reason.'
          : 'Mawcha issuance is blocked because one or more property items are DAMAGED or MISSING. Only an Admin / Head Proctor can override.'
      );
      return;
    }
    if (hasDamagedOrMissing && adminOverride && overrideReason.trim().length < 5) {
      setIssueModalErr('Admin property clearance override requires a clear reason (at least 5 characters).');
      return;
    }

    setIssuingBusy(true);
    try {
      const clr = await apiRequest<{ ok: boolean; clearance_id: number; overall_status: string; message: string }>(
        '/api/mawcha/clearances',
        {
          method: 'POST',
          body: JSON.stringify({
            student_id: issueTarget.studentDbId,
            items: clearanceItems,
            remarks: clearanceRemarks.trim(),
            admin_override: hasDamagedOrMissing && adminOverride,
            override_reason: overrideReason.trim(),
          }),
        }
      );

      const issued = await apiRequest<{ ok: boolean; message: string; pass: MawchaPassRecord }>(
        '/api/mawcha/issue',
        {
          method: 'POST',
          body: JSON.stringify({
            request_id: issueTarget.mode === 'request' ? issueTarget.requestId : undefined,
            clearance_id: clr.clearance_id,
            student_id: issueTarget.studentDbId,
            exit_date: issueTarget.exitDate,
            expected_return_date: issueTarget.expectedReturnDate,
            reason: issueTarget.reason,
            explanation: issueTarget.explanation,
            emergency_contact: issueTarget.emergencyContact,
            validity_hours: validityHours,
          }),
        }
      );

      setIssueTarget(null);
      setFeedback({ type: 'ok', text: issued.message });
      setSlipPass(issued.pass);
      loadOverview();
    } catch (err) {
      setIssueModalErr(err instanceof Error ? err.message : 'Failed to complete clearance and issue pass.');
    } finally {
      setIssuingBusy(false);
    }
  };

  const handleRecordExit = async (passId: number, passCode: string) => {
    setActionBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string; gate_exited_at: string }>(
        `/api/mawcha/passes/${passId}/exit`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setFeedback({ type: 'ok', text: `${passCode}: ${res.message}` });
      loadOverview();
      if (verifyResult?.pass?.id === passId) {
        await runVerifyLookup(passCode, verifyToken);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to record exit.' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleReject = async (e: FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    try {
      await apiRequest(`/api/mawcha/requests/${rejectTarget.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason.trim() }),
      });
      setRejectTarget(null);
      setRejectReason('');
      setFeedback({ type: 'ok', text: 'Mawcha request rejected.' });
      loadOverview();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to reject request.' });
    }
  };

  const handleMarkReturned = async (passId: number, studentName: string, passCode: string) => {
    setActionBusy(true);
    try {
      await apiRequest(`/api/mawcha/passes/${passId}/return`, { method: 'POST', body: JSON.stringify({}) });
      setFeedback({ type: 'ok', text: `${studentName} (${passCode}) marked RETURNED.` });
      loadOverview();
      if (verifyResult?.pass?.id === passId) {
        await runVerifyLookup(passCode, verifyToken);
      }
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to mark pass returned.' });
    } finally {
      setActionBusy(false);
    }
  };

  const handleCorrectReturn = async (e: FormEvent) => {
    e.preventDefault();
    if (!correctReturnTarget) return;
    try {
      await apiRequest(`/api/mawcha/passes/${correctReturnTarget.id}/correct-return`, {
        method: 'POST',
        body: JSON.stringify({ reason: correctReturnReason.trim() }),
      });
      setCorrectReturnTarget(null);
      setCorrectReturnReason('');
      setFeedback({ type: 'ok', text: 'Return mark reversed. Student is back in EXITED status.' });
      loadOverview();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to correct return status.' });
    }
  };

  const handleCancelPass = async (e: FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    try {
      await apiRequest(`/api/mawcha/passes/${cancelTarget.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      setCancelTarget(null);
      setCancelReason('');
      setFeedback({ type: 'ok', text: 'Mawcha pass cancelled and revoked.' });
      loadOverview();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to cancel pass.' });
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const r = await apiRequest<{ ok: boolean; settings: MawchaSettings }>('/api/mawcha/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      setSettings(r.settings);
      setFeedback({ type: 'ok', text: 'Mawcha settings updated.' });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to update settings.' });
    }
  };

  const verifyBannerClass =
    verifyResult?.state === 'VALID'
      ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
      : verifyResult?.state === 'ALREADY_USED'
        ? 'border-amber-300 bg-amber-50 text-amber-950'
        : verifyResult?.state === 'RETURNED'
          ? 'border-sky-300 bg-sky-50 text-sky-950'
          : 'border-rose-300 bg-rose-50 text-rose-950';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="rounded-2xl bg-gradient-to-r from-[#0f2140] via-[#133262] to-[#0891b2] p-6 text-white flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-white/15 p-2.5">
            <FileCheck2 className="h-6 w-6 text-cyan-200" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">Mawcha Management (መውጫ)</h1>
            <p className="text-xs text-sky-100 mt-0.5">
              {isAdmin ? 'All 25 Blocks (B1–B25) · Head Proctor & Admin Controls' : 'Assigned Blocks Only'} · Mandatory 5-item property clearance · Internal Pass Verification
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Export status filter"
            value={exportStatus}
            onChange={(e) => setExportStatus(e.target.value)}
            className="rounded-xl bg-white/15 border border-white/25 px-2.5 py-2 text-xs font-semibold text-white [&>option]:text-slate-900"
          >
            <option value="ALL">All Passes</option>
            <option value="ISSUED">ISSUED</option>
            <option value="EXITED">EXITED (Outside)</option>
            <option value="RETURNED">RETURNED</option>
            <option value="CANCELLED">CANCELLED</option>
            <option value="EXPIRED">EXPIRED</option>
            <option value="PENDING">PENDING Requests</option>
            <option value="REJECTED">REJECTED Requests</option>
          </select>
          <button
            type="button"
            onClick={() => handleExport('csv')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/15 px-3 py-2 text-xs font-semibold text-white hover:bg-white/25 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
          <button
            type="button"
            onClick={() => handleExport('xlsx')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-2 text-xs font-semibold text-[#0f2140] hover:bg-slate-100 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" /> XLSX
          </button>
        </div>
      </div>

      {/* Live 8 KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
        {[
          { label: 'Total Requests', value: counts.totalRequests, tone: 'text-slate-800 bg-white border-slate-200' },
          { label: 'Pending', value: counts.pendingRequests, tone: 'text-amber-800 bg-amber-50 border-amber-200' },
          { label: 'Issued', value: counts.issuedPasses, tone: 'text-emerald-800 bg-emerald-50 border-emerald-200' },
          { label: 'Outside Campus', value: counts.outsideCampus, tone: 'text-sky-800 bg-sky-50 border-sky-200' },
          { label: 'Returned', value: counts.returnedStudents, tone: 'text-slate-700 bg-slate-50 border-slate-200' },
          { label: 'Rejected', value: counts.rejectedRequests, tone: 'text-rose-800 bg-rose-50 border-rose-200' },
          { label: 'Cancelled', value: counts.cancelledPasses, tone: 'text-rose-700 bg-white border-rose-200' },
          { label: 'Expired', value: counts.expiredPasses, tone: 'text-amber-700 bg-white border-amber-200' },
        ].map((k) => (
          <div key={k.label} className={`rounded-xl border p-3.5 ${k.tone}`}>
            <p className="text-[10px] font-semibold uppercase tracking-wide opacity-80 truncate">{k.label}</p>
            <p className="text-xl font-extrabold font-mono mt-1 tabular-nums">{k.value}</p>
          </div>
        ))}
      </div>

      {feedback && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="cursor-pointer"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {/* Sub-Navigation */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-3">
        {([
          { id: 'requests', label: `Requests (${counts.pendingRequests})`, icon: ClipboardCheck },
          { id: 'passes', label: 'Passes, Exits & Returns', icon: FileCheck2 },
          { id: 'verify', label: 'Verify Mawcha', icon: ScanLine },
          { id: 'issue', label: 'Direct Issue (Option B)', icon: Plus },
          { id: 'events', label: 'Verification Log', icon: ShieldCheck },
          ...(isAdmin ? [{ id: 'settings' as SubTab, label: 'Mawcha Settings', icon: Settings }] : []),
        ] as Array<{ id: SubTab; label: string; icon: typeof ClipboardCheck }>).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold cursor-pointer ${
                subTab === t.id ? 'bg-[#0f2140] text-white' : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {/* Filter Bar for Requests & Passes */}
      {(subTab === 'requests' || subTab === 'passes') && (
        <div className="flex flex-wrap gap-2 items-center">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') loadOverview(); }}
              placeholder="Search student ID, name, dorm, pass code..."
              className="w-full rounded-xl border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs"
            />
          </div>
          {isAdmin && (
            <select
              aria-label="Filter by block"
              value={blockFilter}
              onChange={(e) => setBlockFilter(e.target.value)}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
            >
              <option value="">All Blocks</option>
              {blocks.map((b) => (
                <option key={b.id} value={b.id}>{b.block_code}</option>
              ))}
            </select>
          )}
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="">All Statuses</option>
            {subTab === 'requests' ? (
              <>
                <option value="PENDING_PROCTOR_APPROVAL">Pending Proctor Approval</option>
                <option value="APPROVED">Approved</option>
                <option value="REJECTED">Rejected</option>
              </>
            ) : (
              <>
                <option value="ISSUED">Issued</option>
                <option value="EXITED">Exited (Outside Campus)</option>
                <option value="RETURNED">Returned</option>
                <option value="CANCELLED">Cancelled</option>
                <option value="EXPIRED">Expired</option>
              </>
            )}
          </select>
          <input
            type="date"
            aria-label="Exit date filter"
            title="Filter by Exit Date"
            value={exitDateFilter}
            onChange={(e) => setExitDateFilter(e.target.value)}
            className="rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs"
          />
          <input
            type="date"
            aria-label="Expected return date filter"
            title="Filter by Expected Return Date"
            value={returnDateFilter}
            onChange={(e) => setReturnDateFilter(e.target.value)}
            className="rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs"
          />
          <button
            type="button"
            onClick={loadOverview}
            className="rounded-xl bg-[#0f2140] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1e3a5f] cursor-pointer"
          >
            Apply
          </button>
          {(search || statusFilter || blockFilter || exitDateFilter || returnDateFilter) && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setStatusFilter('');
                setBlockFilter('');
                setExitDateFilter('');
                setReturnDateFilter('');
              }}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
            >
              Reset
            </button>
          )}
        </div>
      )}

      {/* TAB: Requests Queue (Option A) */}
      {subTab === 'requests' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          {loading ? (
            <p className="p-5 text-xs text-slate-500">Loading Mawcha requests...</p>
          ) : requests.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No Mawcha requests found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Ref</th>
                    <th className="px-4 py-3">Student</th>
                    <th className="px-4 py-3">Dorm</th>
                    <th className="px-4 py-3">Exit Date</th>
                    <th className="px-4 py-3">Expected Return</th>
                    <th className="px-4 py-3">Reason</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {requests.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-3 font-mono font-semibold text-[#0f2140]">{r.request_ref}</td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{r.student_name}</p>
                        <p className="font-mono text-[11px] text-slate-500">{r.display_student_id}</p>
                      </td>
                      <td className="px-4 py-3">{r.block_code} · {r.room_number}</td>
                      <td className="px-4 py-3 font-mono">{r.exit_date}</td>
                      <td className="px-4 py-3 font-mono">{r.expected_return_date || '—'}</td>
                      <td className="px-4 py-3">{r.reason}</td>
                      <td className="px-4 py-3 font-semibold">{r.status.replace(/_/g, ' ')}</td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {r.status === 'PENDING_PROCTOR_APPROVAL' ? (
                          <div className="inline-flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => openIssueFromRequest(r)}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-700 cursor-pointer"
                            >
                              <CheckCircle2 className="h-3 w-3" /> Clear &amp; Issue
                            </button>
                            <button
                              type="button"
                              onClick={() => { setRejectTarget(r); setRejectReason(''); }}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-300 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                            >
                              <XCircle className="h-3 w-3" /> Reject
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">Reviewed</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB: Issued Passes, Exits & Returns */}
      {subTab === 'passes' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          {loading ? (
            <p className="p-5 text-xs text-slate-500">Loading passes...</p>
          ) : passes.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No Mawcha passes found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Pass Code</th>
                    <th className="px-4 py-3">Student</th>
                    <th className="px-4 py-3">Dorm</th>
                    <th className="px-4 py-3">Exit Date</th>
                    <th className="px-4 py-3">Expected Return</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {passes.map((p) => (
                    <tr key={p.id}>
                      <td className="px-4 py-3 font-mono font-bold text-[#0f2140]">{p.pass_code}</td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{p.student_name}</p>
                        <p className="font-mono text-[11px] text-slate-500">{p.display_student_id || p.normalized_student_id}</p>
                      </td>
                      <td className="px-4 py-3">{p.block_code} · {p.room_number}</td>
                      <td className="px-4 py-3 font-mono">{p.exit_date}</td>
                      <td className="px-4 py-3 font-mono">{p.expected_return_date || '—'}</td>
                      <td className="px-4 py-3">
                        <span className="font-bold">{p.status}</span>
                        {p.clearance_override_used ? <span className="ml-1 text-[10px] text-amber-700 font-semibold">(Override)</span> : null}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => setSlipPass(p)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-[#0f2140] hover:bg-slate-50 cursor-pointer"
                        >
                          <Printer className="h-3 w-3" /> Slip
                        </button>
                        {p.status === 'ISSUED' && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleRecordExit(p.id, p.pass_code)}
                            className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
                          >
                            <LogOut className="h-3 w-3" /> Record Exit
                          </button>
                        )}
                        {p.status === 'EXITED' && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleMarkReturned(p.id, p.student_name, p.pass_code)}
                            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-700 disabled:opacity-60 cursor-pointer"
                          >
                            <RotateCcw className="h-3 w-3" /> Mark Returned
                          </button>
                        )}
                        {p.status === 'ISSUED' && (
                          <button
                            type="button"
                            onClick={() => { setCancelTarget(p); setCancelReason(''); }}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-300 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                          >
                            <Ban className="h-3 w-3" /> Cancel
                          </button>
                        )}
                        {isAdmin && p.status === 'RETURNED' && (
                          <button
                            type="button"
                            onClick={() => { setCorrectReturnTarget(p); setCorrectReturnReason(''); }}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-50 cursor-pointer"
                          >
                            <Undo2 className="h-3 w-3" /> Correct Return
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB: Internal Verify Mawcha (Read-only lookup + separate Exit / Return actions) */}
      {subTab === 'verify' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-5 space-y-4 text-xs">
            <div>
              <h2 className="text-sm font-bold text-[#0f2140]">Internal Mawcha Pass Verification</h2>
              <p className="text-slate-500 mt-0.5">
                Read-only verification for {isAdmin ? 'Admin (all blocks)' : 'Proctor (assigned blocks only)'}. Checking a pass never changes its status; use the explicit action buttons to record exit or return.
              </p>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runVerifyLookup(verifyCode, verifyToken);
              }}
              className="space-y-3"
            >
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Mawcha Pass Code *</label>
                <input
                  type="text"
                  required
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.toUpperCase())}
                  placeholder="e.g. MW-2019-00001"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-mono uppercase focus:border-[#0f2140] focus:outline-none"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">QR Verification Token (optional)</label>
                <input
                  type="text"
                  value={verifyToken}
                  onChange={(e) => setVerifyToken(e.target.value)}
                  placeholder="Auto-filled from QR scan"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-mono focus:border-[#0f2140] focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={verifyLoading}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0f2140] px-4 py-2.5 font-semibold text-white hover:bg-[#1e3a5f] disabled:opacity-60 cursor-pointer"
                >
                  <Search className="h-3.5 w-3.5" />
                  {verifyLoading ? 'Verifying...' : 'Verify Pass (Read-Only)'}
                </button>
                {!cameraActive ? (
                  <button
                    type="button"
                    onClick={handleStartCameraScan}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-semibold text-[#0f2140] hover:bg-slate-50 cursor-pointer"
                  >
                    <Camera className="h-3.5 w-3.5" /> Scan QR
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2.5 font-semibold text-white cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" /> Stop Camera
                  </button>
                )}
              </div>
            </form>

            {cameraError && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
                {cameraError}
              </div>
            )}
            {cameraActive && (
              <div className="rounded-xl overflow-hidden border border-slate-300 bg-black">
                <video ref={videoRef} playsInline muted className="w-full h-56 object-cover" />
              </div>
            )}
          </div>

          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-2xl p-5 flex flex-col justify-center">
            {!verifyResult ? (
              <div className="text-center py-10 text-xs text-slate-400">
                <ScanLine className="h-10 w-10 mx-auto mb-2 opacity-40" />
                <p>Enter a Mawcha Pass Code or scan a QR code to inspect pass authenticity and status.</p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className={`rounded-xl border-2 p-4 flex items-start justify-between gap-3 ${verifyBannerClass}`}>
                  <div>
                    <p className="text-xs uppercase tracking-wider font-bold opacity-80">Verification Result</p>
                    <p className="text-lg font-extrabold tracking-tight mt-0.5">{verifyResult.indicator}</p>
                    {verifyResult.reason && <p className="text-xs mt-1 font-medium">{verifyResult.reason}</p>}
                  </div>
                  {verifyResult.state === 'VALID' ? (
                    <CheckCircle2 className="h-7 w-7 text-emerald-700 shrink-0" />
                  ) : verifyResult.state === 'ALREADY_USED' ? (
                    <AlertTriangle className="h-7 w-7 text-amber-700 shrink-0" />
                  ) : verifyResult.state === 'RETURNED' ? (
                    <RotateCcw className="h-7 w-7 text-sky-700 shrink-0" />
                  ) : (
                    <XCircle className="h-7 w-7 text-rose-700 shrink-0" />
                  )}
                </div>

                {verifyResult.pass && (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs border border-slate-200 rounded-xl p-4 bg-slate-50/60">
                      <div>
                        <p className="text-[10px] uppercase text-slate-500">Pass Code</p>
                        <p className="font-mono font-bold text-[#0f2140]">{verifyResult.pass.pass_code}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase text-slate-500">Student Name</p>
                        <p className="font-bold text-slate-900">{verifyResult.pass.student_name}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase text-slate-500">Student ID</p>
                        <p className="font-mono font-semibold text-slate-800">{verifyResult.pass.student_id}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase text-slate-500">Block / Dorm</p>
                        <p className="font-semibold text-slate-900">
                          {verifyResult.pass.block_code} · {verifyResult.pass.room_number}
                          {verifyResult.pass.bed_number ? ` · Bed ${verifyResult.pass.bed_number}` : ''}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase text-slate-500">Exit Date</p>
                        <p className="font-mono font-semibold">{verifyResult.pass.exit_date}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase text-slate-500">Expected Return</p>
                        <p className="font-mono font-semibold">{verifyResult.pass.expected_return_date || '—'}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase text-slate-500">Reason</p>
                        <p className="font-semibold">{verifyResult.pass.reason}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase text-slate-500">Clearance</p>
                        <p className="font-bold text-emerald-700">{verifyResult.pass.clearance_status}</p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase text-slate-500">Issued By</p>
                        <p className="font-mono text-[11px]">{verifyResult.pass.issuer_id} ({verifyResult.pass.issuer_name})</p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-2 justify-end pt-1">
                      {verifyResult.pass.status === 'ISSUED' && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => handleRecordExit(verifyResult.pass!.id, verifyResult.pass!.pass_code)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-60 cursor-pointer"
                        >
                          <LogOut className="h-3.5 w-3.5" /> Record Exit (Single-Use)
                        </button>
                      )}
                      {verifyResult.pass.status === 'EXITED' && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => handleMarkReturned(verifyResult.pass!.id, verifyResult.pass!.student_name, verifyResult.pass!.pass_code)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-60 cursor-pointer"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> Mark Returned
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB: Direct Issuance (Option B) */}
      {subTab === 'issue' && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
          <div>
            <h2 className="text-sm font-bold text-[#0f2140]">Direct Mawcha Issuance (Option B)</h2>
            <p className="text-xs text-slate-500">
              Search an active student within your authorized blocks to run mandatory 5-item property clearance and issue a pass directly.
            </p>
          </div>
          <div className="relative max-w-md">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={stuQuery}
              onChange={(e) => handleStudentSearch(e.target.value)}
              placeholder="Search by Student ID, name, or dorm..."
              className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-xs"
            />
          </div>
          {searchingStu && <p className="text-xs text-slate-500">Searching...</p>}
          {stuResults.length > 0 && (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {stuResults.map((s) => (
                <div key={s.id} className="p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50">
                  <div>
                    <p className="font-bold text-slate-900">{s.full_name} <span className="font-mono text-[#0f2140] ml-1">{s.student_id}</span></p>
                    <p className="text-slate-500">{s.block_code} · {s.room_number} {s.bed_number ? `· Bed ${s.bed_number}` : ''} · {s.department}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openDirectIssue(s)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#0f2140] px-3 py-1.5 font-semibold text-white hover:bg-[#1e3a5f] cursor-pointer"
                  >
                    <ClipboardCheck className="h-3.5 w-3.5" /> Inspect &amp; Issue Mawcha
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB: Verification & History Log */}
      {subTab === 'events' && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
          {events.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No verification or exit events logged yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Time</th>
                    <th className="px-4 py-3">Pass Code</th>
                    <th className="px-4 py-3">Result</th>
                    <th className="px-4 py-3">Actor / Role</th>
                    <th className="px-4 py-3">Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {events.map((ev) => (
                    <tr key={ev.id}>
                      <td className="px-4 py-2.5 font-mono text-[11px]">{ev.created_at.slice(0, 19).replace('T', ' ')}</td>
                      <td className="px-4 py-2.5 font-mono font-bold">{ev.pass_code_attempted}</td>
                      <td className="px-4 py-2.5 font-bold">{ev.result}</td>
                      <td className="px-4 py-2.5 font-mono">{ev.gate_label}</td>
                      <td className="px-4 py-2.5 text-slate-600">{ev.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB: Admin Mawcha Settings */}
      {subTab === 'settings' && isAdmin && (
        <form onSubmit={handleSaveSettings} className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4 text-xs max-w-xl">
          <h2 className="text-sm font-bold text-[#0f2140]">Mawcha Policy Settings</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Default Pass Validity (hours)</label>
              <input type="number" min={1} max={720} value={settings.default_validity_hours} onChange={(e) => setSettings({ ...settings, default_validity_hours: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Max Pass Duration (days)</label>
              <input type="number" min={1} max={180} value={settings.max_pass_days} onChange={(e) => setSettings({ ...settings, max_pass_days: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">University Timezone</label>
              <input type="text" value={settings.university_timezone} onChange={(e) => setSettings({ ...settings, university_timezone: e.target.value })} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Attendance Cutoff Hour (0–23)</label>
              <input type="number" min={0} max={23} value={settings.attendance_cutoff_hour} onChange={(e) => setSettings({ ...settings, attendance_cutoff_hour: Number(e.target.value) })} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            </div>
          </div>
          <button type="submit" className="rounded-xl bg-[#0f2140] px-4 py-2 font-semibold text-white hover:bg-[#1e3a5f] cursor-pointer">
            Save Mawcha Settings
          </button>
        </form>
      )}

      {/* MODAL: Mandatory 5-Item Property Clearance + Issue Mawcha */}
      {issueTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form onSubmit={handleSaveClearanceAndIssue} className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden my-auto">
            <div className="bg-[#0f2140] text-white px-5 py-3.5 flex items-center justify-between">
              <div className="text-sm font-bold">
                Property Clearance &amp; Issue Mawcha — {issueTarget.studentName} ({issueTarget.studentCode})
              </div>
              <button type="button" onClick={() => setIssueTarget(null)} className="text-slate-300 hover:text-white cursor-pointer"><X className="h-4 w-4" /></button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 flex flex-wrap gap-4">
                <span><strong>Block / Dorm:</strong> {issueTarget.blockCode} · {issueTarget.roomNumber}</span>
                <span><strong>Mode:</strong> {issueTarget.mode === 'request' ? 'Approve Request (Option A)' : 'Direct Issue (Option B)'}</span>
              </div>

              {issueModalErr && (
                <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800 font-medium">
                  {issueModalErr}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Exit Date *</label>
                  <input
                    type="date"
                    required
                    value={issueTarget.exitDate}
                    onChange={(e) => {
                      const nextExit = e.target.value;
                      setIssueTarget({
                        ...issueTarget,
                        exitDate: nextExit,
                        expectedReturnDate: issueTarget.expectedReturnDate <= nextExit ? addDays(nextExit, 1) : issueTarget.expectedReturnDate,
                      });
                    }}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Expected Return *</label>
                  <input
                    type="date"
                    required
                    min={addDays(issueTarget.exitDate, 1)}
                    value={issueTarget.expectedReturnDate}
                    onChange={(e) => setIssueTarget({ ...issueTarget, expectedReturnDate: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Reason *</label>
                  <select value={issueTarget.reason} onChange={(e) => setIssueTarget({ ...issueTarget, reason: e.target.value })} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white">
                    {SU_DATA.mawchaReasons.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Pass Validity (hrs)</label>
                  <input type="number" min={1} max={720} value={validityHours} onChange={(e) => setValidityHours(Number(e.target.value))} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
                </div>
              </div>

              <div className="space-y-2">
                <p className="font-bold text-slate-900">Mandatory 5-Item Dormitory Property Clearance *</p>
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {clearanceItems.map((item, idx) => (
                    <div key={item.item_name} className="p-2.5 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <span className="sm:col-span-2 font-semibold text-slate-900">{item.item_name}</span>
                      <select
                        value={item.item_status}
                        onChange={(e) => {
                          const next = [...clearanceItems];
                          next[idx] = { ...next[idx], item_status: e.target.value as ClearanceItemStatus };
                          setClearanceItems(next);
                        }}
                        className="sm:col-span-4 rounded-lg border border-slate-300 bg-white px-2 py-1"
                      >
                        <option value="CLEARED">CLEARED</option>
                        <option value="DAMAGED">DAMAGED</option>
                        <option value="MISSING">MISSING</option>
                        <option value="NOT_APPLICABLE">NOT APPLICABLE</option>
                      </select>
                      <input
                        placeholder="Item remark (optional)"
                        value={item.remarks}
                        onChange={(e) => {
                          const next = [...clearanceItems];
                          next[idx] = { ...next[idx], remarks: e.target.value };
                          setClearanceItems(next);
                        }}
                        className="sm:col-span-6 rounded-lg border border-slate-300 px-2.5 py-1"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Inspection Remarks (optional)</label>
                <textarea rows={2} value={clearanceRemarks} onChange={(e) => setClearanceRemarks(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-1.5" />
              </div>

              {hasDamagedOrMissing && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2">
                  <div className="flex items-start gap-2 text-amber-950 font-semibold">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <span>Damaged or missing dormitory property blocks normal Mawcha issuance.</span>
                  </div>
                  {isAdmin ? (
                    <div className="space-y-2 pt-1">
                      <label className="inline-flex items-center gap-2 font-semibold text-slate-900 cursor-pointer">
                        <input type="checkbox" checked={adminOverride} onChange={(e) => setAdminOverride(e.target.checked)} />
                        Admin / Head Proctor Property Clearance Override (audited)
                      </label>
                      {adminOverride && (
                        <input
                          required
                          minLength={5}
                          placeholder="Mandatory Admin override reason (min 5 characters)..."
                          value={overrideReason}
                          onChange={(e) => setOverrideReason(e.target.value)}
                          className="w-full rounded-lg border border-amber-400 bg-white px-3 py-1.5"
                        />
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-amber-900">Contact an Administrator / Head Proctor if an audited override is required.</p>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setIssueTarget(null)} className="rounded-xl border border-slate-300 px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">Cancel</button>
                <button
                  type="submit"
                  disabled={issuingBusy}
                  className="rounded-xl bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-60 cursor-pointer"
                >
                  {issuingBusy ? 'Issuing Pass...' : 'Complete Clearance & Issue Pass'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Reject Request */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form onSubmit={handleReject} className="w-full max-w-md rounded-2xl bg-white p-5 space-y-3 text-xs border border-slate-200 shadow-2xl">
            <h3 className="text-sm font-bold text-[#0f2140]">Reject Mawcha Request ({rejectTarget.request_ref})</h3>
            <textarea required minLength={3} rows={3} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Mandatory rejection reason..." className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRejectTarget(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold cursor-pointer">Cancel</button>
              <button type="submit" className="rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white hover:bg-rose-700 cursor-pointer">Reject Request</button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Cancel / Revoke Pass (Admin & Assigned Proctor) */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form onSubmit={handleCancelPass} className="w-full max-w-md rounded-2xl bg-white p-5 space-y-3 text-xs border border-slate-200 shadow-2xl">
            <h3 className="text-sm font-bold text-[#0f2140]">Cancel / Revoke Pass ({cancelTarget.pass_code})</h3>
            <textarea required minLength={3} rows={3} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Mandatory cancellation / revocation reason..." className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCancelTarget(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold cursor-pointer">Close</button>
              <button type="submit" className="rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white hover:bg-rose-700 cursor-pointer">Revoke Pass</button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: Admin Return Correction */}
      {correctReturnTarget && isAdmin && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form onSubmit={handleCorrectReturn} className="w-full max-w-md rounded-2xl bg-white p-5 space-y-3 text-xs border border-slate-200 shadow-2xl">
            <h3 className="text-sm font-bold text-[#0f2140]">Correct Return Status ({correctReturnTarget.pass_code})</h3>
            <p className="text-slate-600">This Admin-only audited action reverses an erroneous return mark and sets the pass back to <strong>EXITED</strong>.</p>
            <textarea required minLength={5} rows={3} value={correctReturnReason} onChange={(e) => setCorrectReturnReason(e.target.value)} placeholder="Mandatory correction reason (min 5 characters)..." className="w-full rounded-lg border border-slate-300 px-3 py-2" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCorrectReturnTarget(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold cursor-pointer">Close</button>
              <button type="submit" className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 cursor-pointer">Revert to EXITED</button>
            </div>
          </form>
        </div>
      )}

      {slipPass && <MawchaSlipModal pass={slipPass} onClose={() => setSlipPass(null)} />}
    </div>
  );
}
