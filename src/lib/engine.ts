/**
 * Talks to the download engine.
 *
 * In the desktop app, messages go through Tauri to the engine's stdin/stdout.
 * In a plain browser (development), they go over HTTP to the engine's dev
 * server, so the interface can be built against the demo account.
 */
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { EngineEvent } from "./types";

type Pending = { resolve: (v: unknown) => void; reject: (e: EngineError) => void; method: string };
type Listener = (event: EngineEvent) => void;

export class EngineError extends Error {
  code: string;
  retryAfter?: number;
  constructor(code: string, message: string, retryAfter?: number) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const DEV_URL = (import.meta.env.VITE_ENGINE_URL as string | undefined) ?? "http://127.0.0.1:8765";

let nextId = 1;
const pending = new Map<number, Pending>();
const listeners = new Set<Listener>();
let started = false;

function dispatch(raw: string | Record<string, unknown>) {
  let msg: Record<string, unknown>;
  try {
    msg = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return;
  }
  if (typeof msg.event === "string") {
    const ev = { name: msg.event, data: (msg.data ?? {}) as Record<string, unknown> } as EngineEvent;
    listeners.forEach((l) => l(ev));
    return;
  }
  const id = msg.id as number;
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (msg.error) {
    const e = msg.error as { code: string; message: string; retryAfter?: number };
    p.reject(new EngineError(e.code, e.message, e.retryAfter));
  } else p.resolve(msg.result);
}

async function startTransport() {
  if (started) return;
  started = true;
  if (isTauri) {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<string>("engine://message", (e) => dispatch(e.payload));
    await listen<number | null>("engine://exit", () => {
      for (const [id, p] of pending) {
        p.reject(new EngineError("engine_restarting", "The engine restarted. Try again."));
        pending.delete(id);
      }
      listeners.forEach((l) => l({ name: "engine.exit", data: {} } as EngineEvent));
    });
    await listen<string>("engine://error", (e) =>
      listeners.forEach((l) => l({ name: "engine.error", data: { message: e.payload } } as EngineEvent)),
    );
    await listen<string>("app://navigate", (e) =>
      listeners.forEach((l) => l({ name: "app.navigate", data: { page: e.payload } } as EngineEvent)),
    );
    await listen("app://hidden-to-tray", () =>
      listeners.forEach((l) => l({ name: "app.hiddenToTray", data: {} } as EngineEvent)),
    );
  } else {
    const connect = () => {
      const es = new EventSource(`${DEV_URL}/events`);
      es.onmessage = (m) => dispatch(m.data);
      es.onerror = () => {
        es.close();
        listeners.forEach((l) => l({ name: "engine.exit", data: {} } as EngineEvent));
        setTimeout(connect, 1500);
      };
    };
    connect();
  }
}

export function onEngine(listener: Listener): () => void {
  listeners.add(listener);
  void startTransport();
  return () => listeners.delete(listener);
}

export async function call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  await startTransport();
  const id = nextId++;
  const message = { id, method, params };
  if (!isTauri) {
    const res = await fetch(`${DEV_URL}/rpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(message),
    }).catch(() => {
      throw new EngineError("offline_engine", "Can’t reach the Astryx engine.");
    });
    const body = await res.json();
    if (body.error) throw new EngineError(body.error.code, body.error.message, body.error.retryAfter);
    return body.result as T;
  }
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
    invoke("engine_send", { line: JSON.stringify(message) }).catch((err) => {
      pending.delete(id);
      reject(new EngineError("engine_unavailable", String(err)));
    });
  });
}

/** A URL the web view can load for a file in the engine's cache folder. */
export function fileSrc(path: string): string {
  if (isTauri) return convertFileSrc(path);
  return `${DEV_URL}/file?path=${encodeURIComponent(path)}`;
}
