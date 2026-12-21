import crypto from 'crypto';

export interface StructuredLogEntry {
  level: 'info' | 'warn' | 'error';
  requestId: string;
  endpoint: string;
  status: number;
  category: string;
  message: string;
  durationMs?: number;
  meta?: Record<string, string | number | boolean | null>;
}

export function newRequestId(): string {
  return crypto.randomBytes(6).toString('hex');
}

export function logStructured(entry: StructuredLogEntry): void {
  const payload = {
    timestamp: new Date().toISOString(),
    level: entry.level,
    requestId: entry.requestId,
    endpoint: entry.endpoint,
    status: entry.status,
    category: entry.category,
    message: entry.message,
    ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
    ...(entry.meta ? { meta: entry.meta } : {}),
  };
  const line = JSON.stringify(payload);
  if (entry.level === 'error') {
    console.error(line);
  } else if (entry.level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function isMemoryError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /out of memory|allocation failed|enomem|heap/i.test(msg);
}
