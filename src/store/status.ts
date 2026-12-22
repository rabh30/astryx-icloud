/**
 * Where each photo stands: on this PC, waiting in a download, downloading, or failed.
 *
 * The engine sends the full picture once (library.status) and then only changes
 * (assets.status events). Statuses live in a plain Map so a 100,000-photo library
 * doesn't get copied on every update; tiles subscribe to their own id only.
 */
import { create } from "zustand";
import { call } from "../lib/engine";
import type { JobSnapshot } from "../lib/types";

export type AssetState = "done" | "queued" | "failed";

interface StatusStore {
  version: number;
  byId: Map<string, AssetState>;
  /** Progress (0–1) of photos downloading right now, across all jobs. */
  active: Map<string, number>;
}

export const useStatus = create<StatusStore>(() => ({ version: 0, byId: new Map(), active: new Map() }));

const activeByJob = new Map<string, Map<string, number>>();

function bump() {
  useStatus.setState((s) => ({ version: s.version + 1 }));
}

let pending: Promise<void> | null = null;
let again = false;

/** Reload every status from the engine. Calls made while one is running collapse into one more. */
export function refreshStatus(): Promise<void> {
  if (pending) {
    again = true;
    return pending;
  }
  pending = (async () => {
    try {
      const r = await call<{ done: string[]; queued: string[]; failed: string[] }>("library.status");
      const map = new Map<string, AssetState>();
      for (const id of r.queued) map.set(id, "queued");
      for (const id of r.failed) map.set(id, "failed");
      for (const id of r.done) map.set(id, "done");
      useStatus.setState((s) => ({ byId: map, version: s.version + 1 }));
    } catch {
      // Signed out or engine restarting; the next event tries again.
    } finally {
      pending = null;
      if (again) {
        again = false;
        void refreshStatus();
      }
    }
  })();
  return pending;
}

export function applyStatusChanges(changes: Record<string, "done" | "failed">) {
  const map = useStatus.getState().byId;
  for (const [id, state] of Object.entries(changes)) map.set(id, state);
  bump();
}

export function applyJobProgress(job: JobSnapshot) {
  const mine = new Map<string, number>();
  if (job.status === "running") {
    for (const a of job.active) {
      if (a.ref) mine.set(a.ref, a.size ? Math.min(1, a.done / a.size) : 0);
    }
  }
  activeByJob.set(job.id, mine);
  const all = new Map<string, number>();
  for (const m of activeByJob.values()) for (const [k, v] of m) all.set(k, v);
  useStatus.setState((s) => ({ active: all, version: s.version + 1 }));
}

export function forgetJob(id: string) {
  activeByJob.delete(id);
}

/** Status of one photo; re-renders only when that photo changes. */
export function useAssetStatus(id: string | undefined): { state: AssetState | "downloading" | null; progress: number } {
  const state = useStatus((s) => (id ? s.byId.get(id) ?? null : null));
  // Rounded so a tile re-renders a few dozen times per file, not on every chunk.
  const progress = useStatus((s) => (id && s.active.has(id) ? Math.round((s.active.get(id) ?? 0) * 40) / 40 : -1));
  if (progress >= 0 && state !== "done") return { state: "downloading", progress };
  return { state, progress: 0 };
}
