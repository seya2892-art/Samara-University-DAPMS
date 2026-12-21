import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import jsQR from 'jsqr';
import { createWorker } from 'tesseract.js';
import { Camera, Upload, ScanLine, CheckCircle2, X, AlertCircle, AlertTriangle, Loader2, RefreshCw } from 'lucide-react';

interface ScanResult {
  rawText: string;
  studentId: string | null;
  fullName: string | null;
  gender: 'Female' | 'Male' | null;
  college: string | null;
  department: string | null;
  program: string | null;
  admissionStatus: string | null;
  ocrConfidence: number | null;
  method: 'QR / Barcode (Native)' | 'QR Code (jsQR)' | 'QR / Barcode' | 'OCR (Image Text)';
}

export interface ConfirmedScanData {
  studentId: string;
  fullName?: string;
  gender?: 'Female' | 'Male';
  college?: string;
  department?: string;
  program?: string;
  admissionStatus?: string;
  batchLabel?: string;
  imageDataUrl?: string;
  imageFileName?: string;
  lowConfidence?: boolean;
}

interface StudentIdScannerProps {
  onConfirm: (data: ConfirmedScanData) => void;
  onClose: () => void;
  /** When true, enforces the 2014-2019 E.C. active batch rule before confirming. */
  activeBatchOnly?: boolean;
  /** Render inline inside a page section instead of a modal overlay. */
  inline?: boolean;
  /** When true, captures the uploaded ID card image (PNG/JPEG/WebP, <=3MB) so self-registration can attach it privately for Admin review. */
  captureImage?: boolean;
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_DECODE_DIM = 960;
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/bmp', 'image/gif'];

function friendlyScannerError(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : String(err || '');
  if (/low memory|out of memory|allocation failed|enomem/i.test(msg)) {
    return 'Not enough device memory to process this image. Try closing other browser tabs, capturing at a lower resolution, or entering the Student ID manually.';
  }
  if (/NotAllowedError|Permission denied|permission/i.test(msg)) {
    return 'Camera permission was denied. Allow camera access in your browser settings, upload an image, or enter the Student ID manually.';
  }
  if (/NotFoundError|DevicesNotFoundError|Requested device not found/i.test(msg)) {
    return 'No camera was detected on this device. You can upload an ID card image or enter the Student ID manually.';
  }
  if (/NotReadableError|TrackStartError/i.test(msg)) {
    return 'The camera is already in use by another app or tab. Close it and try again, or upload an image.';
  }
  return msg || fallback;
}

function validateScannedId(raw: string, activeBatchOnly: boolean): { ok: boolean; normalized: string; batchLabel?: string; error?: string } {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^(SU)?\d{7}$/.test(cleaned)) {
    return { ok: false, normalized: cleaned, error: 'Please enter a valid Samara University Student ID.' };
  }
  const digits = cleaned.startsWith('SU') ? cleaned.slice(2) : cleaned;
  const year = 2000 + Number(digits.slice(0, 2));
  if (activeBatchOnly && !/^(?:SU)?(1[4-9])\d{5}$/.test(cleaned)) {
    return { ok: false, normalized: `SU${digits}`, batchLabel: `${year} E.C.`, error: 'Only active batches (2014–2019 E.C.) can be registered.' };
  }
  return { ok: true, normalized: `SU${digits}`, batchLabel: `${year} E.C.` };
}

function extractStudentId(text: string): string | null {
  const upper = text.toUpperCase();
  const suMatch = upper.match(/\bSU\s?(\d{7})\b/);
  if (suMatch) return `SU${suMatch[1]}`;
  const digitsMatch = upper.match(/\b(\d{7})\b/);
  if (digitsMatch) return digitsMatch[1];
  return null;
}

function extractProbableName(text: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 5 && l.length <= 60);

  for (const line of lines) {
    const labeled = line.match(/(?:name|full\s*name)\s*[:\-]\s*([A-Za-z][A-Za-z\s'.-]{3,50})/i);
    if (labeled) return labeled[1].trim();
  }
  const skip = /(samara|university|student|identity|card|ethiopia|college|department|program|id|no|valid|issue|expire|regular|afar|admission|status)/i;
  for (const line of lines) {
    if (skip.test(line)) continue;
    const words = line.split(/\s+/);
    if (words.length >= 2 && words.length <= 4 && /^[A-Za-z][A-Za-z\s'.-]+$/.test(line)) {
      return line;
    }
  }
  return null;
}

function extractLabeledField(text: string, pattern: RegExp): string | null {
  const m = text.match(pattern);
  if (!m || !m[1]) return null;
  return m[1].trim().replace(/\s+/g, ' ').slice(0, 120);
}

function extractGender(text: string): 'Female' | 'Male' | null {
  const labeled = text.match(/(?:gender|sex)\s*[:\-]\s*(female|male|f|m)\b/i);
  if (labeled) {
    return labeled[1].toLowerCase().startsWith('f') ? 'Female' : 'Male';
  }
  return null;
}

function extractAdmissionStatus(text: string): string | null {
  const labeled = extractLabeledField(text, /(?:ad\.?\s*status|admission\s*status|program\s*type)\s*[:\-]\s*([^\r\n]+)/i);
  if (labeled) return labeled;
  if (/\bextension\b/i.test(text)) return 'Extension';
  if (/\bsummer\b/i.test(text)) return 'Summer';
  if (/\bremediat/i.test(text)) return 'Remediation';
  if (/\bregular\b/i.test(text)) return 'Regular / Degree';
  return null;
}

async function decodeWithJsQr(source: File | Blob): Promise<string | null> {
  if (typeof createImageBitmap !== 'function') return null;
  const bitmap = await createImageBitmap(source);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, MAX_DECODE_DIM / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    let imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    // First pass without full image inversion buffer to keep mobile memory low
    const qr = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
    if (qr?.data) return qr.data;

    // Fallback pass at capped 640px for inverted QR codes
    const smallScale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
    if (smallScale < scale) {
      canvas.width = Math.max(1, Math.round(bitmap.width * smallScale));
      canvas.height = Math.max(1, Math.round(bitmap.height * smallScale));
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    }
    const invertedQr = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'onlyInvert' });
    // Release backing buffer eagerly
    canvas.width = 0;
    canvas.height = 0;
    return invertedQr?.data || null;
  } finally {
    bitmap.close();
  }
}

export function StudentIdScanner({ onConfirm, onClose, activeBatchOnly = false, inline = false, captureImage = false }: StudentIdScannerProps) {
  const regionId = inline ? 'dapms-admin-inline-scanner' : 'dapms-id-scanner-region';
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const stopInProgressRef = useRef(false);
  const scanLockRef = useRef(false);
  const lastDecodedRef = useRef<{ value: string; ts: number }>({ value: '', ts: 0 });
  const tempFileDecoderId = 'dapms-id-file-decoder';

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraRequested, setCameraRequested] = useState(false);
  const [processing, setProcessing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [capturedImage, setCapturedImage] = useState<{ dataUrl: string; name: string } | null>(null);
  const [editedId, setEditedId] = useState('');
  const [editedName, setEditedName] = useState('');
  const [editedGender, setEditedGender] = useState<'' | 'Female' | 'Male'>('');
  const [editedCollege, setEditedCollege] = useState('');
  const [editedDepartment, setEditedDepartment] = useState('');
  const [editedProgram, setEditedProgram] = useState('');
  const [editedAdStatus, setEditedAdStatus] = useState('');

  const stopCamera = async () => {
    if (stopInProgressRef.current) return;
    stopInProgressRef.current = true;
    try {
      const s = scannerRef.current;
      scannerRef.current = null;
      if (s) {
        try {
          if (s.isScanning) {
            await s.stop();
          }
          s.clear();
        } catch {
          // ignore cleanup errors
        }
      }
      // Guarantee all video tracks are released even if html5-qrcode left a stream attached
      const container = document.getElementById(regionId);
      const videos = container?.querySelectorAll('video') || [];
      videos.forEach((video) => {
        const mediaStream = video.srcObject as MediaStream | null;
        if (mediaStream && typeof mediaStream.getTracks === 'function') {
          mediaStream.getTracks().forEach((track) => {
            try { track.stop(); } catch { /* ignore */ }
          });
        }
        video.srcObject = null;
      });
    } finally {
      stopInProgressRef.current = false;
      if (mountedRef.current) {
        setCameraActive(false);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void stopCamera();
      const tempEl = document.getElementById(tempFileDecoderId);
      if (tempEl && tempEl.parentNode) {
        tempEl.parentNode.removeChild(tempEl);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyParsedResult = (rawText: string, method: ScanResult['method'], ocrConfidence: number | null = null) => {
    const studentId = extractStudentId(rawText);
    const fullName = extractProbableName(rawText);
    const gender = extractGender(rawText);
    const college = extractLabeledField(rawText, /college\s*[:\-]\s*([^\r\n]+)/i);
    const department = extractLabeledField(rawText, /(?:department|dept\.?)\s*[:\-]\s*([^\r\n]+)/i);
    const program = extractLabeledField(rawText, /program\s*[:\-]\s*([^\r\n]+)/i);
    const admissionStatus = extractAdmissionStatus(rawText);

    setResult({
      rawText: rawText.trim().slice(0, 600),
      studentId,
      fullName,
      gender,
      college,
      department,
      program,
      admissionStatus,
      ocrConfidence,
      method,
    });
    setEditedId(studentId || '');
    setEditedName(fullName || '');
    setEditedGender(gender || '');
    setEditedCollege(college || '');
    setEditedDepartment(department || '');
    setEditedProgram(program || '');
    setEditedAdStatus(admissionStatus || '');

    if (!studentId) {
      setError('Scan completed, but no valid 7-digit Student ID was detected. Please enter or correct it below.');
    }
  };

  const runOcr = async (source: Blob | File | string) => {
    if (!mountedRef.current) return;
    setProcessing('Extracting text from ID image locally (Tesseract.js OCR)...');
    const worker = await createWorker('eng');
    try {
      const { data } = await worker.recognize(source);
      if (!mountedRef.current) return;
      const confidence = typeof data.confidence === 'number' ? Math.round(data.confidence) : null;
      applyParsedResult(data.text || '', 'OCR (Image Text)', confidence);
    } finally {
      await worker.terminate().catch(() => {});
      if (mountedRef.current) {
        setProcessing(null);
      }
    }
  };

  const startCamera = async () => {
    if (scanLockRef.current) return;
    setError(null);
    setResult(null);
    setCameraRequested(true);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('Camera access is unavailable in this browser or requires HTTPS. Please upload a photo of the Student ID card or enter manually.');
      return;
    }
    scanLockRef.current = true;
    try {
      await stopCamera();
      if (!mountedRef.current) return;
      const scanner = new Html5Qrcode(regionId);
      scannerRef.current = scanner;
      await scanner.start(
        { facingMode: 'environment' },
        { fps: 8, qrbox: { width: 240, height: 140 } },
        (decodedText) => {
          const clean = decodedText.trim();
          const now = Date.now();
          if (!clean) return;
          if (lastDecodedRef.current.value === clean && now - lastDecodedRef.current.ts < 2000) return;
          lastDecodedRef.current = { value: clean, ts: now };
          void stopCamera();
          if (mountedRef.current) {
            applyParsedResult(clean, 'QR / Barcode', null);
          }
        },
        () => {
          // frame decode miss — ignore silently
        }
      );
      if (mountedRef.current) {
        setCameraActive(true);
      }
    } catch (err) {
      await stopCamera();
      if (mountedRef.current) {
        setError(friendlyScannerError(err, 'Unable to start camera. You can upload an ID image or switch to Manual Registration.'));
        setCameraActive(false);
      }
    } finally {
      scanLockRef.current = false;
    }
  };

  const captureFrameForDecode = async () => {
    if (scanLockRef.current) return;
    const container = document.getElementById(regionId);
    const video = container?.querySelector('video');
    if (!video || !video.videoWidth || !video.videoHeight) {
      setError('Camera preview is not ready yet. Please wait a second and try again.');
      return;
    }
    scanLockRef.current = true;
    setError(null);
    setProcessing('Capturing frame for QR / OCR decode...');
    const canvas = document.createElement('canvas');
    try {
      // Cap captured frame resolution to prevent mobile low-memory crashes
      const scale = Math.min(1, MAX_DECODE_DIM / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        setError('Could not initialize image canvas.');
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      await stopCamera();

      const blob = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.86);
      });
      canvas.width = 0;
      canvas.height = 0;

      if (!blob) {
        if (mountedRef.current) setError('Could not capture frame from camera.');
        return;
      }
      // Try jsQR on downscaled captured frame first
      try {
        const qrText = await decodeWithJsQr(blob);
        if (qrText && mountedRef.current) {
          applyParsedResult(qrText, 'QR Code (jsQR)', null);
          return;
        }
      } catch {
        // Fall through to OCR
      }
      await runOcr(blob);
    } catch (err) {
      if (mountedRef.current) {
        setError(friendlyScannerError(err, 'Frame decoding failed. Please try again or enter manually.'));
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      scanLockRef.current = false;
      if (mountedRef.current) setProcessing(null);
    }
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || scanLockRef.current) return;
    setError(null);
    setResult(null);

    if (file.size > MAX_IMAGE_BYTES) {
      setError('Image file is too large (maximum 5 MB to protect mobile device memory).');
      e.target.value = '';
      return;
    }
    if (file.type && !ALLOWED_IMAGE_TYPES.includes(file.type)) {
      setError('Unsupported file format. Please upload a JPEG, PNG, WebP, BMP, or GIF image.');
      e.target.value = '';
      return;
    }

    scanLockRef.current = true;
    try {
      await stopCamera();

      if (captureImage && ['image/png', 'image/jpeg', 'image/webp'].includes(file.type) && file.size <= 3 * 1024 * 1024) {
        const reader = new FileReader();
        reader.onload = () => {
          if (mountedRef.current && typeof reader.result === 'string') {
            setCapturedImage({ dataUrl: reader.result, name: file.name });
          }
        };
        reader.readAsDataURL(file);
      } else if (captureImage) {
        setCapturedImage(null);
      }

      // 1. Native BarcodeDetector API (where supported)
      setProcessing('Checking image with BarcodeDetector...');
      try {
        const BD = (window as unknown as {
          BarcodeDetector?: new (opts?: { formats?: string[] }) => {
            detect: (src: ImageBitmap) => Promise<Array<{ rawValue?: string }>>;
          };
        }).BarcodeDetector;
        if (BD && typeof createImageBitmap === 'function') {
          const bitmap = await createImageBitmap(file);
          try {
            const detector = new BD({ formats: ['qr_code', 'code_128', 'code_39', 'ean_13', 'pdf417'] });
            const codes = await detector.detect(bitmap);
            const raw = codes.find((c) => c.rawValue)?.rawValue;
            if (raw && mountedRef.current) {
              applyParsedResult(raw, 'QR / Barcode (Native)', null);
              return;
            }
          } finally {
            bitmap.close();
          }
        }
      } catch {
        // Fallback to jsQR
      }

      // 2. jsQR fallback for QR codes (downscaled, low-memory)
      setProcessing('Scanning for QR code (jsQR)...');
      try {
        const qrDecoded = await decodeWithJsQr(file);
        if (qrDecoded && mountedRef.current) {
          applyParsedResult(qrDecoded, 'QR Code (jsQR)', null);
          return;
        }
      } catch {
        // Fallback to html5-qrcode
      }

      // 3. html5-qrcode fallback (always remove temp container afterwards)
      let tempEl: HTMLElement | null = null;
      try {
        tempEl = document.getElementById(tempFileDecoderId);
        if (!tempEl) {
          tempEl = document.createElement('div');
          tempEl.id = tempFileDecoderId;
          tempEl.style.display = 'none';
          document.body.appendChild(tempEl);
        }
        const qr = new Html5Qrcode(tempFileDecoderId);
        const decoded = await qr.scanFile(file, false);
        qr.clear();
        if (mountedRef.current) {
          applyParsedResult(decoded, 'QR / Barcode', null);
        }
        return;
      } catch {
        // Fallback to local OCR
      } finally {
        if (tempEl && tempEl.parentNode) {
          tempEl.parentNode.removeChild(tempEl);
        }
      }

      // 4. Local OCR via Tesseract.js (never uploaded to server)
      await runOcr(file);
    } catch (err) {
      if (mountedRef.current) {
        setError(friendlyScannerError(err, 'Unable to read text from image. Please try a clearer photo or enter manually.'));
      }
    } finally {
      scanLockRef.current = false;
      if (mountedRef.current) setProcessing(null);
      e.target.value = '';
    }
  };

  const liveIdCheck = editedId.trim() ? validateScannedId(editedId, activeBatchOnly) : null;
  const lowConfidence = result?.ocrConfidence !== null && result?.ocrConfidence !== undefined && result.ocrConfidence < 75;

  const handleConfirm = () => {
    const check = validateScannedId(editedId, activeBatchOnly);
    if (!check.ok) {
      setError(check.error || 'Please provide a valid Student ID before confirming.');
      return;
    }
    onConfirm({
      studentId: check.normalized,
      fullName: editedName.trim() || undefined,
      gender: editedGender || undefined,
      college: editedCollege.trim() || undefined,
      department: editedDepartment.trim() || undefined,
      program: editedProgram.trim() || undefined,
      admissionStatus: editedAdStatus.trim() || undefined,
      batchLabel: check.batchLabel,
      imageDataUrl: captureImage ? capturedImage?.dataUrl : undefined,
      imageFileName: captureImage ? capturedImage?.name : undefined,
      lowConfidence,
    });
    void stopCamera();
    if (!inline) onClose();
  };

  const body = (
    <div className="space-y-4">
      <p className="text-xs text-slate-600 leading-relaxed bg-blue-50 border border-blue-100 rounded-lg p-3">
        {captureImage ? (
          <>
            <strong>Privacy &amp; Verification Notice:</strong> Scanning uses <code>BarcodeDetector</code> → <code>jsQR</code> → <code>Tesseract.js</code> locally in your browser. If you upload a PNG, JPEG, or WebP ID image (≤ 3 MB), it is attached privately for authorized Admin reviewers only and is never publicly accessible. Scanning alone never activates an account.
          </>
        ) : (
          <>
            <strong>Privacy &amp; Verification Notice:</strong> Scanning uses <code>BarcodeDetector</code> → <code>jsQR</code> → <code>Tesseract.js</code> locally in your browser. Card images are <strong>never</strong> uploaded or stored on the server, and scanning alone never activates an account until confirmed and saved.
          </>
        )}
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={cameraActive ? captureFrameForDecode : startCamera}
          disabled={Boolean(processing)}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#1d4ed8] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#1e40af] disabled:opacity-60 cursor-pointer"
        >
          <Camera className="h-4 w-4" />
          {cameraActive ? 'Capture Frame (QR / OCR)' : 'Open Camera to Scan'}
        </button>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={Boolean(processing)}
          className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
        >
          <Upload className="h-4 w-4" />
          Upload ID Card Image
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/bmp,image/gif"
          capture="environment"
          onChange={handleFileUpload}
          className="hidden"
        />
      </div>

      <div
        id={regionId}
        className={`w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-900 ${
          cameraActive ? 'min-h-[240px]' : cameraRequested ? 'min-h-[40px] hidden' : 'hidden'
        }`}
      />

      {processing && (
        <div className="flex items-center gap-2.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-medium text-blue-900">
          <Loader2 className="h-4 w-4 animate-spin shrink-0 text-[#1d4ed8]" />
          <span>{processing}</span>
        </div>
      )}

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {result && (
        <div className={`space-y-3 rounded-xl border p-4 ${lowConfidence ? 'border-amber-300 bg-amber-50/70' : 'border-emerald-200 bg-emerald-50/60'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`inline-flex items-center gap-1.5 text-xs font-bold ${lowConfidence ? 'text-amber-900' : 'text-emerald-800'}`}>
              {lowConfidence ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
              Scan Result ({result.method})
              {result.ocrConfidence !== null && (
                <span className={`ml-1 rounded px-1.5 py-0.5 font-mono text-[10px] ${lowConfidence ? 'bg-amber-200 text-amber-900' : 'bg-emerald-200 text-emerald-900'}`}>
                  OCR {result.ocrConfidence}%
                </span>
              )}
            </p>
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setError(null);
                void startCamera();
              }}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-800 hover:underline cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" /> Scan Again
            </button>
          </div>

          {lowConfidence && (
            <p className="text-[11px] text-amber-900 font-medium">
              Low OCR confidence detected. Please carefully review and correct highlighted fields before confirming.
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Student ID *</label>
              <input
                type="text"
                value={editedId}
                onChange={(e) => setEditedId(e.target.value)}
                placeholder="SU1901277 or 1901277"
                className={`w-full rounded-lg border px-3 py-2 font-mono uppercase bg-white focus:outline-none ${
                  liveIdCheck && !liveIdCheck.ok
                    ? 'border-rose-400 focus:border-rose-500'
                    : lowConfidence
                      ? 'border-amber-400 focus:border-amber-500'
                      : 'border-slate-300 focus:border-[#1d4ed8]'
                }`}
              />
              {liveIdCheck && (
                <p className={`mt-1 text-[11px] ${liveIdCheck.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {liveIdCheck.ok ? `Normalized: ${liveIdCheck.normalized} · Batch ${liveIdCheck.batchLabel}` : liveIdCheck.error}
                </p>
              )}
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Full Name</label>
              <input
                type="text"
                value={editedName}
                onChange={(e) => setEditedName(e.target.value)}
                placeholder="Review or enter full name"
                className={`w-full rounded-lg border bg-white px-3 py-2 focus:outline-none ${
                  lowConfidence || !editedName ? 'border-amber-400' : 'border-slate-300'
                }`}
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Gender</label>
              <select
                value={editedGender}
                onChange={(e) => setEditedGender(e.target.value as '' | 'Female' | 'Male')}
                className={`w-full rounded-lg border bg-white px-3 py-2 focus:outline-none ${
                  lowConfidence || !editedGender ? 'border-amber-400' : 'border-slate-300'
                }`}
              >
                <option value="">Not detected</option>
                <option value="Female">Female</option>
                <option value="Male">Male</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Ad. Status</label>
              <input
                type="text"
                value={editedAdStatus}
                onChange={(e) => setEditedAdStatus(e.target.value)}
                placeholder="Regular / Degree, Extension..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">College</label>
              <input
                type="text"
                value={editedCollege}
                onChange={(e) => setEditedCollege(e.target.value)}
                placeholder="If printed on card"
                className={`w-full rounded-lg border bg-white px-3 py-2 focus:outline-none ${
                  lowConfidence && editedCollege ? 'border-amber-400' : 'border-slate-300'
                }`}
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Department</label>
              <input
                type="text"
                value={editedDepartment}
                onChange={(e) => setEditedDepartment(e.target.value)}
                placeholder="If printed on card"
                className={`w-full rounded-lg border bg-white px-3 py-2 focus:outline-none ${
                  lowConfidence && editedDepartment ? 'border-amber-400' : 'border-slate-300'
                }`}
              />
            </div>
          </div>

          {result.rawText && (
            <details className="text-[11px] text-slate-600">
              <summary className="cursor-pointer font-semibold">View raw decoded text</summary>
              <pre className="mt-1.5 max-h-24 overflow-auto whitespace-pre-wrap rounded-lg bg-white border border-slate-200 p-2 font-mono text-[10px]">
                {result.rawText}
              </pre>
            </details>
          )}

          <button
            type="button"
            onClick={handleConfirm}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 cursor-pointer"
          >
            <CheckCircle2 className="h-4 w-4" />
            Apply Scanned Fields to Registration Form
          </button>
        </div>
      )}

      {!inline && (
        <div className="flex justify-end pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={() => {
              void stopCamera();
              onClose();
            }}
            className="rounded-lg border border-slate-300 px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Use Manual Entry Instead
          </button>
        </div>
      )}
    </div>
  );

  if (inline) {
    return <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">{body}</div>;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 overflow-y-auto">
      <div className="w-full max-w-lg bg-white rounded-2xl border border-slate-200 shadow-xl overflow-hidden my-6">
        <div className="flex items-center justify-between px-5 py-4 bg-[#0f2140] text-white">
          <div className="flex items-center gap-2.5">
            <ScanLine className="h-5 w-5 text-sky-300" />
            <div>
              <h3 className="text-sm font-bold">Scan Student ID Card</h3>
              <p className="text-[11px] text-sky-200">BarcodeDetector · jsQR · Tesseract.js OCR</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              void stopCamera();
              onClose();
            }}
            aria-label="Close scanner"
            className="text-slate-300 hover:text-white cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="p-5">{body}</div>
      </div>
    </div>
  );
}
