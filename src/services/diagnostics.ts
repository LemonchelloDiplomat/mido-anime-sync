export type DiagnosticLevel = "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR";

export interface DiagnosticEvent {
  id?: number;
  timestamp: string;
  level: DiagnosticLevel;
  category: string;
  operation: string;
  message: string;
  correlationId?: string;
  durationMs?: number;
  details?: Record<string, unknown>;
}

const DATABASE_NAME = "mido-anime-sync-diagnostics";
const DATABASE_VERSION = 1;
const STORE_NAME = "events";
const MAX_EVENTS = 2_000;
const DEFAULT_LIMIT = 500;
let databasePromise: Promise<IDBDatabase> | null = null;
let writeTail: Promise<void> = Promise.resolve();
let globalHandlersInstalled = false;

const SECRET_KEY = /authorization|cookie|token|password|secret|credential|csrf|api.?key|session.?payload/i;
const SECRET_TEXT = /(Bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi;

export function normalizeDiagnosticError(cause: unknown): { name: string; message: string; stack?: string } {
  if (cause instanceof Error) {
    return {
      name: cause.name || "Error",
      message: redactDiagnosticText(cause.message || "Unknown error"),
      ...(cause.stack ? { stack: redactDiagnosticText(cause.stack).slice(0, 8_000) } : {}),
    };
  }
  if (typeof cause === "string") return { name: "NativeError", message: redactDiagnosticText(cause) };
  if (cause && typeof cause === "object") {
    const value = cause as { name?: unknown; message?: unknown; stack?: unknown };
    const message = typeof value.message === "string" ? value.message : safeStringify(cause);
    return {
      name: typeof value.name === "string" ? value.name.slice(0, 100) : "UnknownError",
      message: redactDiagnosticText(message),
      ...(typeof value.stack === "string" ? { stack: redactDiagnosticText(value.stack).slice(0, 8_000) } : {}),
    };
  }
  return { name: "UnknownError", message: redactDiagnosticText(String(cause)) };
}

export function redactDiagnosticText(value: string): string {
  return value
    .replace(SECRET_TEXT, "$1[REDACTED]")
    .replace(/((?:cookie|set-cookie|authorization|x-csrf-token)\s*[:=]\s*)[^\r\n,;]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|access_token|refresh_token|key|password|secret)=)[^&#\s]*/gi, "$1[REDACTED]")
    .replace(/((?:access_token|refresh_token|api_key|password|secret)=)[^&#\s,;]+/gi, "$1[REDACTED]")
    .slice(0, 12_000);
}

export function redactDiagnosticDetails(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[TRUNCATED]";
  if (value == null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return redactDiagnosticText(value).slice(0, 4_000);
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactDiagnosticDetails(item, depth + 1));
  if (typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 80)) {
      result[key] = SECRET_KEY.test(key) ? "[REDACTED]" : redactDiagnosticDetails(item, depth + 1);
    }
    return result;
  }
  return String(value);
}

export async function logDiagnostic(input: Omit<DiagnosticEvent, "id" | "timestamp"> & { timestamp?: string }): Promise<void> {
  const event: DiagnosticEvent = {
    ...input,
    timestamp: input.timestamp ?? new Date().toISOString(),
    category: redactDiagnosticText(input.category).slice(0, 80),
    operation: redactDiagnosticText(input.operation).slice(0, 120),
    message: redactDiagnosticText(input.message).slice(0, 2_000),
    ...(input.details ? { details: redactDiagnosticDetails(input.details) as Record<string, unknown> } : {}),
  };
  await writeNativeEvent(event);
  writeTail = writeTail.then(async () => {
    try {
      const db = await openDiagnosticsDatabase();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, "readwrite");
        const store = transaction.objectStore(STORE_NAME);
        store.add(event);
        const countRequest = store.count();
        countRequest.onsuccess = () => {
          const excess = countRequest.result - MAX_EVENTS;
          if (excess <= 0) return;
          const cursorRequest = store.openCursor();
          let removed = 0;
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor || removed >= excess) return;
            cursor.delete();
            removed += 1;
            cursor.continue();
          };
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } catch (error) {
      // Diagnostics must never take down the library if IndexedDB is unavailable.
      console.warn("[Mido diagnostics] Could not persist event:", error);
    }
  }).catch((error) => {
    console.warn("[Mido diagnostics] Queue failure:", error);
  });
  await writeTail;
}

export async function withDiagnosticSpan<T>(
  category: string,
  operation: string,
  task: () => Promise<T>,
  details?: Record<string, unknown>,
): Promise<T> {
  const correlationId = createCorrelationId();
  const startedAt = performance.now();
  await logDiagnostic({ level: "INFO", category, operation, message: "Операция начата.", correlationId, details });
  try {
    const result = await task();
    await logDiagnostic({
      level: "INFO", category, operation, message: "Операция завершена успешно.",
      correlationId, durationMs: Math.round(performance.now() - startedAt),
    });
    return result;
  } catch (cause) {
    const error = normalizeDiagnosticError(cause);
    await logDiagnostic({
      level: "ERROR", category, operation, message: error.message, correlationId,
      durationMs: Math.round(performance.now() - startedAt),
      details: { ...details, errorName: error.name, ...(error.stack ? { stack: error.stack } : {}) },
    });
    throw cause;
  }
}

export async function getDiagnosticEvents(limit = DEFAULT_LIMIT): Promise<DiagnosticEvent[]> {
  const db = await openDiagnosticsDatabase();
  const stored = await new Promise<DiagnosticEvent[]>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as DiagnosticEvent[]);
    request.onerror = () => reject(request.error);
  });
  const native = await readNativeEvents();
  const unique = new Map<string, DiagnosticEvent>();
  for (const event of [...stored, ...native]) {
    const key = [event.timestamp, event.level, event.category, event.operation, event.message].join("|");
    unique.set(key, event);
  }
  return [...unique.values()]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp) || (b.id ?? 0) - (a.id ?? 0))
    .slice(0, Math.max(1, Math.min(MAX_EVENTS, limit)));
}

async function unusedPreviousImplementation(limit: number): Promise<DiagnosticEvent[]> {
  const db = await openDiagnosticsDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
    request.onsuccess = () => {
      const events = (request.result as DiagnosticEvent[])
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp) || (b.id ?? 0) - (a.id ?? 0));
      resolve(events.slice(0, Math.max(1, Math.min(MAX_EVENTS, limit))));
    };
    request.onerror = () => reject(request.error);
  });
}

export async function clearDiagnosticEvents(): Promise<void> {
  await invokeNativeDiagnostics("diagnostics_clear_logs").catch(() => undefined);
  const db = await openDiagnosticsDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).clear();
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function exportDiagnosticEvents(): Promise<string> {
  const events = await getDiagnosticEvents(MAX_EVENTS);
  return JSON.stringify({
    application: "Mido Anime Sync",
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    eventCount: events.length,
    events,
  }, null, 2);
}

export function installGlobalDiagnosticHandlers(): void {
  if (globalHandlersInstalled || typeof window === "undefined") return;
  globalHandlersInstalled = true;
  window.addEventListener("error", (event) => {
    void logDiagnostic({
      level: "ERROR", category: "Frontend", operation: "window.error",
      message: event.message || "Необработанная ошибка интерфейса.",
      details: { filename: event.filename, line: event.lineno, column: event.colno },
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    const error = normalizeDiagnosticError(event.reason);
    void logDiagnostic({
      level: "ERROR", category: "Frontend", operation: "unhandledrejection",
      message: error.message, details: { errorName: error.name, ...(error.stack ? { stack: error.stack } : {}) },
    });
  });
}


interface DiagnosticsHost {
  __TAURI__?: { core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> } };
}

function invokeNativeDiagnostics(command: string, args?: Record<string, unknown>): Promise<unknown> {
  if (typeof window === "undefined") return Promise.reject(new Error("Native bridge unavailable."));
  const invoke = (window as Window & DiagnosticsHost).__TAURI__?.core?.invoke;
  if (!invoke) return Promise.reject(new Error("Native bridge unavailable."));
  return invoke(command, args);
}

async function writeNativeEvent(event: DiagnosticEvent): Promise<void> {
  try { await invokeNativeDiagnostics("diagnostics_write_log", { event }); }
  catch { /* Browser-only runs keep their IndexedDB diagnostics. */ }
}

async function readNativeEvents(): Promise<DiagnosticEvent[]> {
  try {
    const raw = await invokeNativeDiagnostics("diagnostics_read_logs");
    if (typeof raw !== "string" || !raw.trim()) return [];
    return raw.split(/\\r?\\n/).filter(Boolean).flatMap((line) => {
      try {
        const event = JSON.parse(line) as DiagnosticEvent;
        if (event.timestamp.startsWith("unix-ms:")) {
          event.timestamp = new Date(Number(event.timestamp.slice("unix-ms:".length))).toISOString();
        }
        if (!event.level || !event.category || !event.operation || !event.message || !event.timestamp) return [];
        return [event];
      } catch { return []; }
    });
  } catch { return []; }
}
\nfunction openDiagnosticsDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB is unavailable."));
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id", autoIncrement: true });
        store.createIndex("timestamp", "timestamp");
        store.createIndex("level", "level");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      databasePromise = null;
      reject(request.error);
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error("Diagnostics database upgrade is blocked."));
    };
  });
  return databasePromise;
}

function createCorrelationId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : "diag-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function safeStringify(value: unknown): string {
  try { return JSON.stringify(value); } catch { return String(value); }
}
