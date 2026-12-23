import { create } from "zustand";
import { call, onEngine } from "../lib/engine";
import { notify, shell, win } from "../lib/native";
import { resetThumbs } from "../lib/thumbs";
import { applyJobProgress, applyStatusChanges, forgetJob, refreshStatus } from "./status";
import type {
  Account, AlbumInfo, AuthReply, DriveItem, Hello, JobSnapshot, LibrarySummary, ModePref, Settings, SyncState, ThemeId,
} from "../lib/types";

export type PageId =
  | "overview" | "library" | "album" | "albums" | "hidden" | "deleted" | "drive" | "extras"
  | "transfers" | "history" | "settings";

export interface Route {
  page: PageId;
  param?: string;
}

export interface Selection {
  all: boolean;
  /** "New since last download": every library photo not yet on this PC. */
  fresh: boolean;
  years: Set<number>;
  months: Set<number>;
  albums: Set<string>;
  assets: Set<string>;
  hidden: boolean;
  deleted: boolean;
  drive: Map<string, DriveItem>;
  contacts: boolean;
  calendars: Set<string>;
  reminders: Set<string>;
}

export interface Toast {
  id: number;
  text: string;
  tone?: "info" | "good" | "warn" | "bad";
  action?: { label: string; run: () => void };
}

export const emptySelection = (): Selection => ({
  all: false, fresh: false, years: new Set(), months: new Set(), albums: new Set(), assets: new Set(), hidden: false,
  deleted: false, drive: new Map(), contacts: false, calendars: new Set(), reminders: new Set(),
});

export function selectionIsEmpty(s: Selection): boolean {
  return !s.all && !s.fresh && !s.years.size && !s.months.size && !s.albums.size && !s.assets.size && !s.hidden && !s.deleted
    && !s.drive.size && !s.contacts && !s.calendars.size && !s.reminders.size;
}

export function selectionPayload(s: Selection) {
  return {
    photos: {
      all: s.all, fresh: s.fresh, years: [...s.years], months: [...s.months], albums: [...s.albums], assets: [...s.assets],
      hidden: s.hidden, deleted: s.deleted,
    },
    drive: { items: [...s.drive.values()] },
    extras: { contacts: s.contacts, calendars: [...s.calendars], reminders: [...s.reminders] },
  };
}

interface AppState {
  boot: "connecting" | "ready" | "lost";
  bootError: string | null;
  hello: Hello | null;
  auth: "unknown" | "signedOut" | "needs2fa" | "signedIn";
  delivery: string;
  account: Account;
  settings: Settings | null;
  resolvedMode: "light" | "dark";
  route: Route;
  history: Route[];
  summary: LibrarySummary | null;
  sync: SyncState | null;
  albums: AlbumInfo[];
  sel: Selection;
  reviewOpen: boolean;
  jobs: Record<string, JobSnapshot>;
  toasts: Toast[];
  hiddenUnlocked: boolean;
  /** A delete or free-up running now. */
  deleting: { done: number; failed: number; total: number } | null;
  sidebarCollapsed: boolean;
  libraryVersion: number;

  go: (page: PageId, param?: string) => void;
  back: () => void;
  setSettings: (patch: Partial<Settings>) => Promise<void>;
  applyAppearance: (theme?: ThemeId, mode?: ModePref, motion?: "full" | "reduced") => void;
  toast: (text: string, tone?: Toast["tone"], action?: Toast["action"]) => void;
  dismissToast: (id: number) => void;
  refreshSummary: () => Promise<void>;
  refreshAlbums: () => Promise<void>;
  refreshJobs: () => Promise<void>;
  /** "auto": a quick check for new items, with a full read at least weekly. "full": read everything. */
  startSync: (mode?: "auto" | "full") => Promise<void>;
  signedIn: (reply: AuthReply) => void;
  signOut: () => Promise<void>;
  updateSel: (fn: (s: Selection) => void) => void;
  clearSel: () => void;
  setReview: (open: boolean) => void;
  unlockHidden: (on: boolean) => void;
  toggleSidebar: () => void;
}

let toastId = 1;
let countsTimer = 0;

function systemDark() {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
}

export const useApp = create<AppState>((set, get) => ({
  boot: "connecting",
  bootError: null,
  hello: null,
  auth: "unknown",
  delivery: "",
  account: {},
  settings: null,
  resolvedMode: "dark",
  route: { page: "overview" },
  history: [],
  summary: null,
  sync: null,
  albums: [],
  sel: emptySelection(),
  reviewOpen: false,
  jobs: {},
  toasts: [],
  hiddenUnlocked: false,
  deleting: null,
  sidebarCollapsed: false,
  libraryVersion: 0,

  go: (page, param) => {
    const { route, history } = get();
    if (route.page === page && route.param === param) return;
    // Hidden locks again as soon as you leave it.
    set({ route: { page, param }, history: [...history.slice(-30), route], ...(route.page === "hidden" ? { hiddenUnlocked: false } : {}) });
  },
  back: () => {
    const h = get().history;
    const lock = get().route.page === "hidden" ? { hiddenUnlocked: false } : {};
    if (!h.length) return set({ route: { page: "overview" }, ...lock });
    set({ route: h[h.length - 1], history: h.slice(0, -1), ...lock });
  },

  setSettings: async (patch) => {
    const prev = get().settings;
    if (prev) set({ settings: { ...prev, ...patch } });
    if ("theme" in patch || "mode" in patch || "motion" in patch) get().applyAppearance(patch.theme, patch.mode, patch.motion);
    if ("closeToTray" in patch) shell.setCloseToTray(!!patch.closeToTray);
    try {
      const next = await call<Settings>("settings.set", { values: patch });
      set({ settings: next });
    } catch (e) {
      if (prev) set({ settings: prev });
      get().toast((e as Error).message, "bad");
    }
  },

  applyAppearance: (theme, mode, motion) => {
    const s = get().settings;
    const t = theme ?? s?.theme ?? "glass";
    const m = mode ?? s?.mode ?? "system";
    const mo = motion ?? s?.motion ?? "full";
    const resolved = m === "system" ? (systemDark() ? "dark" : "light") : m;
    const root = document.documentElement;
    const changing = root.dataset.theme !== t || root.dataset.mode !== resolved;
    if (changing && root.dataset.ready === "1" && mo !== "reduced") {
      root.classList.add("theme-shift");
      window.setTimeout(() => root.classList.remove("theme-shift"), 700);
    }
    root.dataset.theme = t;
    root.dataset.mode = resolved;
    if (mo === "reduced") root.dataset.motion = "reduced";
    else delete root.dataset.motion;
    localStorage.setItem("astryx.appearance", JSON.stringify({ theme: t, mode: m, motion: mo }));
    set({ resolvedMode: resolved });
  },

  toast: (text, tone = "info", action) => {
    const id = toastId++;
    set({ toasts: [...get().toasts.slice(-3), { id, text, tone, action }] });
    window.setTimeout(() => get().dismissToast(id), action ? 7000 : 4200);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  refreshSummary: async () => {
    try {
      const summary = await call<LibrarySummary>("library.summary");
      set({ summary, sync: summary.sync });
    } catch {
      /* the engine reports problems through events */
    }
  },
  refreshAlbums: async () => {
    try {
      set({ albums: await call<AlbumInfo[]>("library.albums") });
    } catch {
      /* ignore */
    }
  },
  refreshJobs: async () => {
    try {
      const list = await call<JobSnapshot[]>("jobs.list");
      set({ jobs: Object.fromEntries(list.map((j) => [j.id, j])) });
    } catch {
      /* ignore */
    }
  },
  startSync: async (mode = "auto") => {
    try {
      const sync = await call<SyncState>("library.sync", { mode });
      set({ sync });
    } catch (e) {
      get().toast((e as Error).message, "bad");
    }
  },

  signedIn: (reply) => {
    set({ auth: "signedIn", account: reply.account ?? {} });
    void get().refreshSummary().then(() => {
      const s = get().summary;
      // The first time reads everything; after that a quick look for new items, unless one just ran.
      if (!s || !s.lastSync || Date.now() / 1000 - s.lastSync > 10 * 60) void get().startSync("auto");
    });
    void get().refreshAlbums();
    void get().refreshJobs();
    void refreshStatus();
  },
  signOut: async () => {
    await call("auth.signOut", { forget: true }).catch(() => {});
    resetThumbs();
    set({
      auth: "signedOut", account: {}, summary: null, albums: [], sel: emptySelection(), route: { page: "overview" },
      history: [], hiddenUnlocked: false, jobs: {},
    });
  },

  updateSel: (fn) => {
    const s = get().sel;
    const next: Selection = {
      ...s, years: new Set(s.years), months: new Set(s.months), albums: new Set(s.albums), assets: new Set(s.assets),
      drive: new Map(s.drive), calendars: new Set(s.calendars), reminders: new Set(s.reminders),
    };
    fn(next);
    set({ sel: next });
  },
  clearSel: () => set({ sel: emptySelection() }),
  setReview: (open) => set({ reviewOpen: open }),
  unlockHidden: (on) => set({ hiddenUnlocked: on }),
  toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
}));

/** Wire engine events into the store. Called once at startup. */
export function connectEngine() {
  const st = useApp;
  let lastStatus: Record<string, string> = {};
  let lastSummaryAt = 0;

  onEngine((ev) => {
    const s = st.getState();
    switch (ev.name) {
      case "engine.ready": {
        st.setState({ boot: "ready", bootError: null, hello: ev.data, settings: ev.data.settings });
        s.applyAppearance(ev.data.settings.theme, ev.data.settings.mode, ev.data.settings.motion);
        shell.setCloseToTray(ev.data.settings.closeToTray);
        void restore();
        break;
      }
      case "engine.exit":
        st.setState({ boot: "lost" });
        break;
      case "engine.error":
        st.setState({ boot: "lost", bootError: ev.data.message });
        void win.show();
        break;
      case "library.sync":
        st.setState({ sync: ev.data });
        // While reading, refresh the counts every few seconds so the reading animation can grow with them.
        if (ev.data.running && ev.data.phase === "library" && Date.now() - lastSummaryAt > 2500) {
          lastSummaryAt = Date.now();
          void s.refreshSummary();
        }
        if (ev.data.phase === "done" && ev.data.mode === "quick" && (ev.data.found ?? 0) > 0) {
          s.toast(`Found ${ev.data.found!.toLocaleString("en-US")} new ${ev.data.found === 1 ? "item" : "items"} in iCloud.`, "info");
        }
        if (ev.data.phase === "done") {
          void s.refreshSummary();
          void s.refreshAlbums();
        }
        if (ev.data.phase === "error" && ev.data.error) s.toast(ev.data.error.message, "bad");
        break;
      case "library.changed":
        st.setState({ libraryVersion: s.libraryVersion + 1 });
        void refreshStatus();
        // Sidebar, Albums and Overview counts follow too (after a Refresh, delete or quick check).
        window.clearTimeout(countsTimer);
        countsTimer = window.setTimeout(() => { void s.refreshSummary(); void s.refreshAlbums(); }, 400);
        break;
      case "job.stopped": {
        const resume = { label: "Resume", run: () => void call("jobs.resume", { id: ev.data.id }) };
        s.toast("A download stopped because of an unexpected problem. Resume to try again.", "bad", resume);
        void notify("Astryx", `${ev.data.title ?? "Download"} stopped. Open Astryx and press Resume.`);
        break;
      }
      case "delete.progress":
        st.setState({ deleting: ev.data });
        break;
      case "delete.done": {
        st.setState({ deleting: null });
        const d = ev.data;
        const n = (x: number) => `${x.toLocaleString("en-US")} ${x === 1 ? "item" : "items"}`;
        if (d.deleted) s.toast(`Moved ${n(d.deleted)} to Recently Deleted. You can restore them on any device for 30 days.`, "good");
        if (d.failed) s.toast(d.error ?? `${n(d.failed)} couldn't be deleted. Try again in a minute.`, "bad");
        void s.refreshSummary();
        void s.refreshAlbums();
        break;
      }
      case "assets.status":
        applyStatusChanges(ev.data.changes);
        break;
      case "job.progress": {
        const j = ev.data;
        st.setState({ jobs: { ...st.getState().jobs, [j.id]: j } });
        applyJobProgress(j);
        const prev = lastStatus[j.id];
        lastStatus[j.id] = j.status;
        if (prev && prev !== j.status && j.status === "paused" && j.note?.startsWith("Paused after batch")) {
          s.toast(j.note, "info", { label: "Resume", run: () => void call("jobs.resume", { id: j.id }) });
        }
        updateTaskbar();
        break;
      }
      case "job.finished": {
        void s.refreshJobs();
        forgetJob(ev.data.id);
        void refreshStatus();
        // Month counts ("38 on this PC") and the New since last download card.
        void s.refreshSummary();
        st.setState({ libraryVersion: st.getState().libraryVersion + 1 });
        if (ev.data.status === "done") {
          const failed = ev.data.failed ?? 0;
          const text = failed
            ? `Download finished. ${failed} file${failed === 1 ? "" : "s"} couldn’t be downloaded.`
            : "Download finished. Every file was checked.";
          s.toast(text, failed ? "warn" : "good");
          if (s.settings?.notifyDone) void notify("Astryx", `${ev.data.title ?? "Download"}: ${text}`);
        }
        updateTaskbar();
        break;
      }
      case "job.throttled":
        s.toast(`iCloud asked us to slow down. Waiting ${ev.data.seconds} seconds, then continuing.`, "warn");
        break;
      case "job.attention": {
        const j = s.jobs[ev.data.id];
        if (ev.data.reason === "space") s.toast("Download paused: the drive is almost full.", "warn");
        if (j && s.settings?.notifyDone) void notify("Astryx needs you", "Download paused: the drive is almost full.");
        break;
      }
      case "jobs.changed":
        void s.refreshJobs();
        void refreshStatus();
        break;
      case "settings.changed": {
        const prev = s.settings;
        st.setState({ settings: ev.data });
        if (!prev || prev.theme !== ev.data.theme || prev.mode !== ev.data.mode || prev.motion !== ev.data.motion) {
          st.getState().applyAppearance(ev.data.theme, ev.data.mode, ev.data.motion);
        }
        break;
      }
      case "app.navigate":
        s.go(ev.data.page as PageId);
        break;
      case "app.hiddenToTray":
        void notify("Astryx is still running", "Downloads continue in the background. Open Astryx from the tray icon.");
        break;
    }
  });

  // Show the window even if the engine never answers, so problems are visible.
  window.setTimeout(() => void win.show(), 4000);

  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (st.getState().settings?.mode === "system") st.getState().applyAppearance();
  });

  async function restore() {
    try {
      const reply = await call<AuthReply>("auth.restore");
      if (reply.status === "signedIn") st.getState().signedIn(reply);
      else st.setState({ auth: "signedOut", account: reply.account ?? {} });
    } catch {
      st.setState({ auth: "signedOut" });
    } finally {
      requestAnimationFrame(() => {
        document.documentElement.dataset.ready = "1";
        void win.show();
      });
    }
  }

  function updateTaskbar() {
    const jobs = Object.values(st.getState().jobs);
    const running = jobs.find((j) => j.status === "running") ?? jobs.find((j) => j.status === "paused" && j.doneItems < j.totalItems);
    if (!running) {
      win.progress(null);
      shell.setTrayTooltip("Astryx");
      return;
    }
    const f = running.totalBytes ? running.doneBytes / running.totalBytes : 0;
    win.progress(f, running.status !== "running");
    shell.setTrayTooltip(`Astryx: ${Math.round(f * 100)}% downloaded${running.status === "paused" ? " (paused)" : ""}`);
  }
}
