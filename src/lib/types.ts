// Shapes of the data the engine sends. Field names match the engine's JSON.

export type ThemeId = "glass" | "neu" | "vibrant" | "swiss" | "aurora" | "oled";
export type ModePref = "light" | "dark" | "system";

export type ReadingStyle = "years" | "ring" | "rain" | "mosaic" | "orbit" | "scan" | "quiet" | "stacks" | "off";
export type ViewerStyle = "classic" | "glass" | "sheet" | "inspector" | "immersive" | "ambient";
export interface Settings {
  theme: ThemeId;
  mode: ModePref;
  motion: "full" | "reduced";
  readingAnimation: ReadingStyle;
  viewerStyle: ViewerStyle;
  destination: string;
  concurrency: number;
  speedLimitMbps: number;
  retries: number;
  verify: boolean;
  keepAwake: boolean;
  pauseOnMetered: boolean;
  layout: Layout;
  livePhotos: boolean;
  editedVersions: boolean;
  jpgCopy: boolean;
  keepDates: boolean;
  skipExisting: boolean;
  includeHidden: boolean;
  batchMode: BatchMode;
  batchSize: number;
  batchGb: number;
  batchOrder: "new" | "old";
  pauseEachBatch: boolean;
  batchFolders: boolean;
  closeToTray: boolean;
  notifyDone: boolean;
  rememberAccount: boolean;
}

export type Layout = "year-month" | "year-day" | "album" | "flat";
export type BatchMode = "one" | "count" | "size" | "month" | "year";

export interface Account {
  appleId?: string;
  name?: string;
  storageUsed?: number;
  storageTotal?: number;
  demo?: boolean;
}

export interface Hello {
  version: string;
  demo: boolean;
  backend: string;
  dataDir: string;
  thumbDir: string;
  settings: Settings;
  signedIn: boolean;
}

export interface AuthReply {
  status: "signedIn" | "needs2fa" | "signedOut";
  delivery?: "trusted_device" | "sms" | "security_key" | "";
  account?: Account;
  reason?: string;
}

export interface MonthSummary {
  ym: number;
  month: number;
  count: number;
  bytes: number;
}
export interface YearSummary {
  year: number;
  count: number;
  bytes: number;
  videos: number;
  months: MonthSummary[];
  covers: string[];
}
export interface SyncState {
  running: boolean;
  phase: "idle" | "starting" | "library" | "albums" | "done" | "cancelled" | "error";
  done: number;
  total: number;
  error: { code: string; message: string } | null;
  /** "quick" looks only at newly added items; it turns into "full" when it has to read everything. */
  mode?: "quick" | "full";
  /** New items a finished quick check found. */
  found?: number;
}
export interface LibrarySummary {
  count: number;
  bytes: number;
  photos: number;
  videos: number;
  /** Live Photos and screenshots, both also counted in photos. */
  live: number;
  screenshots: number;
  years: YearSummary[];
  hidden: { count: number; bytes: number };
  deleted: { count: number; bytes: number };
  lastSync: number | null;
  sync: SyncState;
  /** Library items Astryx hasn't saved yet ("New since last download"). */
  fresh: { count: number; bytes: number; lastDownload: number | null; everDownloaded: boolean };
}

export interface AssetItem {
  id: string;
  name: string;
  kind: "photo" | "video";
  subtype: string;
  size: number;
  created: number;
  ym: number;
  w: number;
  h: number;
  duration: number;
  fav: boolean;
  deleted: boolean;
  added: number;
}

export interface Section {
  ym: number;
  count: number;
  bytes: number;
  /** How many of these are already on this PC. */
  onPc: number;
}

export interface AlbumInfo {
  id: string;
  name: string;
  kind: "user" | "smart" | "shared" | "folder";
  count: number;
  /** iCloud's own count at the last full read; can be stale. */
  icloud?: number;
  cover: string | null;
  bytes: number;
}

export interface DriveItem {
  id: string;
  name: string;
  path: string;
  isFolder: boolean;
  size: number;
  modified: number;
  ext: string;
}

export interface Calendar {
  guid: string;
  title: string;
  color: string;
  events: number | null;
}

export interface ReminderList {
  guid: string;
  title: string;
  color: string;
  count: number;
}

export interface BatchPreview {
  n: number;
  label: string;
  range: string;
  items: number;
  bytes: number;
  folder: string;
}

export interface PlanPreview {
  units: number;
  files: number;
  bytes: number;
  haveUnits: number;
  haveBytes: number;
  batchCount: number;
  batches: BatchPreview[];
  warnings: string[];
  disk: DiskInfo | null;
  ms: number;
}

export interface DiskInfo {
  path: string;
  free: number;
  total: number;
  used?: number;
  drive: string;
  ok: boolean;
}

export interface ActiveFile {
  slot: number;
  name: string;
  rel: string;
  size: number;
  done: number;
  speed: number;
  /** Photo id, when the file is a photo. */
  ref: string | null;
}

export type JobStatus = "queued" | "running" | "paused" | "done" | "cancelled" | "failed";

export interface JobSnapshot {
  id: string;
  title: string;
  status: JobStatus;
  note: string | null;
  dest: string;
  created: number;
  started: number | null;
  finished: number | null;
  elapsed: number;
  batchMode: BatchMode;
  totalItems: number;
  totalBytes: number;
  doneItems: number;
  doneBytes: number;
  failedItems: number;
  skippedItems: number;
  speed: number;
  eta: number | null;
  active: ActiveFile[];
  concurrency: number;
  effectiveConcurrency: number;
  pauseEach: boolean;
  throttled: boolean;
  batch: { n: number; count: number; label: string; range: string; items: number; doneItems: number; bytes: number; doneBytes: number };
  speedHistory: number[];
  recentErrors: { name: string; message: string; retrying: boolean; at: number }[];
}

export interface JobBatch {
  n: number;
  label: string;
  range: string;
  items: number;
  bytes: number;
  files: number;
  doneFiles: number;
  failedFiles: number;
  state: "done" | "partial" | "waiting";
}

export interface JobFailure {
  seq: number;
  path: string;
  error: string;
  attempts: number;
  size: number;
}

export type EngineEvent =
  | { name: "engine.ready"; data: Hello }
  | { name: "engine.exit"; data: Record<string, never> }
  | { name: "engine.error"; data: { message: string } }
  | { name: "library.sync"; data: SyncState }
  | { name: "library.changed"; data: Record<string, never> }
  | { name: "thumbs.ready"; data: { items: { id: string; path: string }[] } }
  | { name: "media.ready"; data: { id: string; path: string; kind: string } }
  | { name: "media.progress"; data: { id: string; done: number; total: number } }
  | { name: "media.failed"; data: { id: string; message: string } }
  | { name: "drive.changed"; data: Record<string, never> }
  | { name: "scope.sync"; data: { scope: string; running: boolean; done?: number; error?: string | null; found?: number } }
  | { name: "delete.progress"; data: { done: number; failed: number; total: number } }
  | { name: "delete.done"; data: { deleted: number; failed: number; freeUp: boolean; bytes: number | null; error: string | null } }
  | { name: "job.progress"; data: JobSnapshot }
  | { name: "job.finished"; data: { id: string; status: string; failed?: number; title?: string } }
  | { name: "job.batchDone"; data: { id: string; batch: number; of: number } }
  | { name: "job.throttled"; data: { id: string; seconds: number } }
  | { name: "job.stopped"; data: { id: string; title?: string } }
  | { name: "job.attention"; data: { id: string; reason: string } }
  | { name: "jobs.changed"; data: Record<string, never> }
  | { name: "assets.status"; data: { changes: Record<string, "done" | "failed"> } }
  | { name: "settings.changed"; data: Settings }
  | { name: "app.navigate"; data: { page: string } }
  | { name: "app.hiddenToTray"; data: Record<string, never> };
