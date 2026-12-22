/**
 * In-app updates, shared by the sidebar chip and Settings › Updates and about.
 * The desktop shell does the work (src-tauri/src/updates.rs): it checks GitHub, downloads the new
 * installer, verifies its signature and installs it. In a plain browser (development) nothing runs.
 */
import { create } from "zustand";
import { isTauri } from "../lib/engine";

export type UpdateFound = { version: string; notes: string | null; date: string | null; ready: boolean };
export type UpdateInfo = {
  version: string;
  autoCheck: boolean;
  lastCheck: number | null;
  justUpdated: string | null;
  justUpdatedNotes: string | null;
  available: UpdateFound | null;
};
export type UpdateStage = "idle" | "checking" | "latest" | "available" | "downloading" | "ready" | "installing" | "error";

type UpdatesState = {
  info: UpdateInfo | null;
  stage: UpdateStage;
  found: UpdateFound | null;
  got: number;
  total: number | null;
  error: string | null;
};

export const useUpdates = create<UpdatesState>(() => ({
  info: null,
  stage: "idle",
  found: null,
  got: 0,
  total: null,
  error: null,
}));

const SIX_HOURS = 6 * 60 * 60 * 1000;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

const errorText = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "Something went wrong. Try again.");
const set = useUpdates.setState;
const get = useUpdates.getState;

async function reloadInfo() {
  if (!isTauri) return;
  try {
    set({ info: await call<UpdateInfo>("update_info") });
  } catch {
    /* the next check tries again */
  }
}

async function run(quiet: boolean) {
  if (!isTauri) return;
  // Never interrupt a download or an install with a check.
  if (["checking", "downloading", "installing"].includes(get().stage)) return;
  const before = get().stage;
  if (!quiet) set({ stage: "checking", error: null });
  try {
    const f = await call<UpdateFound | null>("check_update", { quiet });
    set({ found: f, stage: f ? (f.ready ? "ready" : "available") : quiet && before === "idle" ? "idle" : "latest" });
  } catch (e) {
    if (quiet) set({ stage: before });
    else set({ stage: "error", error: errorText(e) });
  } finally {
    void reloadInfo();
  }
}

let started = false;

/** Called once when the app starts: loads the state and, unless turned off, checks every 6 hours. */
export async function startUpdates() {
  if (!isTauri || started) return;
  started = true;
  const { listen } = await import("@tauri-apps/api/event");
  void listen<{ stage: string; got?: number; total?: number | null }>("update://event", (e) => {
    if (e.payload.stage === "downloading") set({ got: e.payload.got ?? 0, total: e.payload.total ?? null });
    else if (e.payload.stage === "ready") set({ stage: "ready" });
  });
  try {
    const info = await call<UpdateInfo>("update_info");
    set({ info });
    if (info.available) set({ found: info.available, stage: info.available.ready ? "ready" : "available" });
    if (info.autoCheck) {
      // A short delay so the first check doesn't compete with signing in and loading the library.
      window.setTimeout(() => void run(true), 8000);
      window.setInterval(() => {
        if (get().info?.autoCheck) void run(true);
      }, SIX_HOURS);
    }
  } catch {
    /* updates stay idle */
  }
}

export const updates = {
  check: () => run(false),
  async download() {
    set({ stage: "downloading", got: 0, total: null, error: null });
    try {
      await call("download_update");
      set({ stage: "ready" });
    } catch (e) {
      set({ stage: "error", error: errorText(e) });
    }
  },
  async install() {
    set({ stage: "installing", error: null });
    try {
      await call("install_update"); // on success Astryx closes and the installer takes over
    } catch (e) {
      set({ stage: "ready", error: errorText(e) });
    }
  },
  async setAuto(on: boolean) {
    await call("set_auto_check", { on });
    await reloadInfo();
  },
  async dismissUpdated() {
    await call("dismiss_updated");
    await reloadInfo();
  },
};
