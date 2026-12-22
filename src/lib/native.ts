/**
 * Desktop features (window, folders, notifications, Windows Hello) with quiet
 * fallbacks when the interface runs in a plain browser during development.
 */
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, ProgressBarStatus } from "@tauri-apps/api/window";
import { isTauri } from "./engine";

export const win = {
  minimize: () => (isTauri ? getCurrentWindow().minimize() : Promise.resolve()),
  toggleMaximize: () => (isTauri ? getCurrentWindow().toggleMaximize() : Promise.resolve()),
  close: () => (isTauri ? getCurrentWindow().close() : Promise.resolve()),
  show: async () => {
    if (!isTauri) return;
    const w = getCurrentWindow();
    await w.show();
    await w.setFocus();
  },
  isMaximized: () => (isTauri ? getCurrentWindow().isMaximized() : Promise.resolve(false)),
  onResized: (fn: () => void) => (isTauri ? getCurrentWindow().onResized(fn) : Promise.resolve(() => {})),
  progress: (fraction: number | null, paused = false) => {
    if (!isTauri) return;
    const w = getCurrentWindow();
    if (fraction == null) void w.setProgressBar({ status: ProgressBarStatus.None });
    else void w.setProgressBar({ status: paused ? ProgressBarStatus.Paused : ProgressBarStatus.Normal, progress: Math.round(fraction * 100) });
  },
};

export async function pickFolder(defaultPath?: string): Promise<string | null> {
  if (!isTauri) return window.prompt("Folder to save downloads in", defaultPath ?? "D:\\iCloud Backup");
  const { open } = await import("@tauri-apps/plugin-dialog");
  const res = await open({ directory: true, multiple: false, defaultPath, title: "Choose where to save your iCloud downloads" });
  return typeof res === "string" ? res : null;
}

export async function pickSaveFile(name: string): Promise<string | null> {
  if (!isTauri) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({ defaultPath: name, filters: [{ name: "CSV", extensions: ["csv"] }] });
}

export async function openFolder(path: string) {
  if (!isTauri) return;
  const { openPath } = await import("@tauri-apps/plugin-opener");
  await openPath(path).catch(() => {});
}

export async function revealFile(path: string) {
  if (!isTauri) return;
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path).catch(() => {});
}

export async function openUrl(url: string) {
  if (!isTauri) {
    window.open(url, "_blank", "noopener");
    return;
  }
  const { openUrl: open } = await import("@tauri-apps/plugin-opener");
  await open(url).catch(() => {});
}

export async function notify(title: string, body: string) {
  if (!isTauri) return;
  const n = await import("@tauri-apps/plugin-notification");
  let ok = await n.isPermissionGranted();
  if (!ok) ok = (await n.requestPermission()) === "granted";
  if (ok) n.sendNotification({ title, body });
}

/** "verified" | "canceled" | "unavailable" | "disabled" | "busy" | "failed" */
export async function windowsHello(reason: string): Promise<string> {
  if (!isTauri) return "unavailable";
  try {
    return await invoke<string>("windows_hello", { reason });
  } catch {
    return "failed";
  }
}

export const shell = {
  setCloseToTray: (on: boolean) => (isTauri ? invoke("set_close_to_tray", { on }).catch(() => {}) : undefined),
  setTrayTooltip: (text: string) => (isTauri ? invoke("set_tray_tooltip", { text }).catch(() => {}) : undefined),
  quit: () => (isTauri ? invoke("quit_app") : undefined),
  restartEngine: () => (isTauri ? invoke("engine_restart").catch(() => {}) : undefined),
};
