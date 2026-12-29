import { Check, Download, FolderOpen, Loader2, LogOut, Monitor, Moon, RefreshCw, RotateCw, Sun } from "lucide-react";
import { motion } from "motion/react";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog, Segmented, Switch } from "../components/ui";
import { call } from "../lib/engine";
import { bytes, maskId, relative } from "../lib/format";
import { openFolder, pickFolder } from "../lib/native";
import { THEMES, withThemeTransition } from "../lib/themes";
import type { Layout, ModePref, ReadingStyle, Settings, ThemeId } from "../lib/types";
import { READING_STYLES, ReadingPreview } from "../features/reading/ReadingShow";
import { ViewerPicker } from "../features/viewer/ViewerPicker";
import { useApp } from "../store/app";
import { updates, useUpdates } from "../store/updates";
import { isTauri } from "../lib/engine";

const SECTIONS = [
  { id: "appearance", label: "Appearance" },
  { id: "downloads", label: "Downloads" },
  { id: "files", label: "Files and folders" },
  { id: "batches", label: "Batches" },
  { id: "behaviour", label: "App behaviour" },
  { id: "account", label: "Account" },
  { id: "about", label: "About" },
];

/** Which section is open: each one is its own page, not a stop on one long scroll. */
const Open = createContext("appearance");
// Older links ("updates") open the section that holds them now.
const ALIAS: Record<string, string> = { updates: "about" };
const pick = (id?: string) => {
  const x = id ? ALIAS[id] ?? id : "";
  return SECTIONS.some((s) => s.id === x) ? x : lastSection;
};
let lastSection = "appearance";

export function SettingsPage({ section }: { section?: string }) {
  const settings = useApp((s) => s.settings);
  const set = useApp((s) => s.setSettings);
  const [current, setCurrent] = useState(() => pick(section));
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (section) setCurrent(pick(section));
  }, [section]);
  useEffect(() => {
    lastSection = current;
    scroller.current?.scrollTo({ top: 0 });
  }, [current]);

  if (!settings) return null;
  const s = settings;

  return (
    <div className="page">
      <div className="page-head"><h1 className="page-title">Settings</h1></div>
      <div className="scroll" ref={scroller} style={{ flex: 1, minHeight: 0 }}>
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections">
            {SECTIONS.map((x) => (
              <button key={x.id} aria-current={current === x.id} onClick={() => setCurrent(x.id)}>
                {x.label}
              </button>
            ))}
          </nav>
          <Open.Provider value={current}>
          <motion.div key={current} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }}>
            <Card id="appearance" title="Appearance">
              <ThemePicker theme={s.theme} onPick={(theme, e) => withThemeTransition(() => void set({ theme }), { x: e.clientX, y: e.clientY })} />
              <Row t="Light or dark" d="Every theme has both. System follows Windows.">
                <Segmented<ModePref> label="Light or dark" value={s.mode}
                  onChange={(mode) => withThemeTransition(() => void set({ mode }))}
                  options={[
                    { value: "light", label: "Light", icon: <Sun size={14} aria-hidden /> },
                    { value: "dark", label: "Dark", icon: <Moon size={14} aria-hidden /> },
                    { value: "system", label: "System", icon: <Monitor size={14} aria-hidden /> },
                  ]} />
              </Row>
              <Row t="Reduce motion" d="Stops moving backgrounds and shortens animations. Windows’ own setting is always respected too.">
                <Switch label="Reduce motion" checked={s.motion === "reduced"} onChange={(v) => void set({ motion: v ? "reduced" : "full" })} />
              </Row>
              {THEMES.find((t) => t.id === s.theme)?.note && <p className="motion-note">{THEMES.find((t) => t.id === s.theme)!.note}</p>}
              <ReadingPicker value={s.readingAnimation ?? "years"} onPick={(readingAnimation) => void set({ readingAnimation })} />
              <ViewerPicker value={s.viewerStyle ?? "classic"} onPick={(viewerStyle) => void set({ viewerStyle })} />
            </Card>

            <Card id="downloads" title="Downloads">
              <Row t="Save downloads in" d={s.destination || "Not chosen yet"}>
                <div className="row">
                  {s.destination && <button className="icon-btn" aria-label="Open folder" onClick={() => void openFolder(s.destination)}><FolderOpen /></button>}
                  <button className="btn btn-sm" onClick={async () => { const p = await pickFolder(s.destination); if (p) void set({ destination: p }); }}>Change…</button>
                </div>
              </Row>
              <Row t="Files at once" d="More is faster on a good connection. Astryx lowers it by itself if iCloud pushes back.">
                <Stepper value={s.concurrency} min={1} max={16} onChange={(v) => void set({ concurrency: v })} />
              </Row>
              <Row t="Speed limit" d={s.speedLimitMbps ? `About ${s.speedLimitMbps} Mbit/s, leaving room for other things` : "No limit"}>
                <Stepper value={s.speedLimitMbps} min={0} max={1000} step={10} suffix="Mbit/s" onChange={(v) => void set({ speedLimitMbps: v })} />
              </Row>
              <Row t="Tries per file" d="Network hiccups and expired links are retried automatically before a file counts as failed.">
                <Stepper value={s.retries} min={1} max={10} onChange={(v) => void set({ retries: v })} />
              </Row>
              <Row t="Check every file" d="Compares each download with the size iCloud reports before keeping it.">
                <Switch label="Check every file" checked={s.verify} onChange={(v) => void set({ verify: v })} />
              </Row>
              <Row t="Keep the PC awake" d="Stops Windows sleeping while a download runs. The screen can still turn off.">
                <Switch label="Keep the PC awake" checked={s.keepAwake} onChange={(v) => void set({ keepAwake: v })} />
              </Row>
            </Card>

            <Card id="files" title="Files and folders">
              <Row t="Folder layout" d={layoutHint(s.layout)}>
                <select className="input" style={{ height: 36, width: 200 }} value={s.layout} aria-label="Folder layout"
                  onChange={(e) => void set({ layout: e.target.value as Layout })}>
                  <option value="year-month">Year, then month</option>
                  <option value="year-day">Year, then day</option>
                  <option value="album">By album</option>
                  <option value="flat">All in one folder</option>
                </select>
              </Row>
              <Row t="Live Photos" d="Also save the short video that goes with each Live Photo.">
                <Switch label="Live Photos" checked={s.livePhotos} onChange={(v) => void set({ livePhotos: v })} />
              </Row>
              <Row t="Edited versions" d="Save your edits too, next to the untouched original.">
                <Switch label="Edited versions" checked={s.editedVersions} onChange={(v) => void set({ editedVersions: v })} />
              </Row>
              <Row t="Also save a JPG copy of HEIC photos" d="Handy for older apps. The original HEIC is always kept.">
                <Switch label="JPG copy" checked={s.jpgCopy} onChange={(v) => void set({ jpgCopy: v })} />
              </Row>
              <Row t="Keep original dates" d="Sets each file’s date to when the photo was taken, so it sorts right in Explorer.">
                <Switch label="Keep original dates" checked={s.keepDates} onChange={(v) => void set({ keepDates: v })} />
              </Row>
              <Row t="Skip files I already have" d="Files already downloaded with the right size aren’t downloaded again.">
                <Switch label="Skip existing" checked={s.skipExisting} onChange={(v) => void set({ skipExisting: v })} />
              </Row>
            </Card>

            <Card id="batches" title="Batches">
              <Row t="Default batch style" d="Used when you open Review download. You can change it there each time.">
                <select className="input" style={{ height: 36, width: 200 }} value={s.batchMode} aria-label="Default batch style"
                  onChange={(e) => void set({ batchMode: e.target.value as Settings["batchMode"] })}>
                  <option value="one">One go</option>
                  <option value="count">By number of items</option>
                  <option value="size">By size</option>
                  <option value="month">By month</option>
                  <option value="year">By year</option>
                </select>
              </Row>
              <Row t="Items per batch" d="When batching by number."><Stepper value={s.batchSize} min={10} max={100000} step={100} onChange={(v) => void set({ batchSize: v })} /></Row>
              <Row t="Size per batch" d="When batching by size."><Stepper value={s.batchGb} min={1} max={2000} step={5} suffix="GB" onChange={(v) => void set({ batchGb: v })} /></Row>
              <Row t="Pause after each batch" d="Good for moving each batch to another drive before the next one starts.">
                <Switch label="Pause after each batch" checked={s.pauseEachBatch} onChange={(v) => void set({ pauseEachBatch: v })} />
              </Row>
              <Row t="A folder per batch" d="Puts each batch in its own folder, like Batch 001 or 2024-06.">
                <Switch label="A folder per batch" checked={s.batchFolders} onChange={(v) => void set({ batchFolders: v })} />
              </Row>
            </Card>

            <Card id="behaviour" title="App behaviour">
              <Row t="Keep running in the tray when closed" d="Downloads carry on with the window closed. Quit from the tray icon.">
                <Switch label="Close to tray" checked={s.closeToTray} onChange={(v) => void set({ closeToTray: v })} />
              </Row>
              <Row t="Notify me when a download finishes">
                <Switch label="Notify when done" checked={s.notifyDone} onChange={(v) => void set({ notifyDone: v })} />
              </Row>
            </Card>

            <AccountCard />

            <Card id="about" title="Updates and about">
              <UpdatesPanel />
              <About />
            </Card>
          </motion.div>
          </Open.Provider>
        </div>
      </div>
    </div>
  );
}

function layoutHint(l: Layout) {
  return {
    "year-month": "Photos\\2024\\2024-06\\IMG_1234.HEIC",
    "year-day": "Photos\\2024\\2024-06-18\\IMG_1234.HEIC",
    album: "Photos\\Albums\\Goa trip\\IMG_1234.HEIC",
    flat: "Photos\\IMG_1234.HEIC",
  }[l];
}

function ReadingPicker({ value, onPick }: { value: ReadingStyle; onPick: (v: ReadingStyle) => void }) {
  return (
    <div className="rd-preview">
      <div className="set-row" style={{ borderBottom: 0, paddingBottom: 4 }}>
        <div className="grow">
          <div className="t">While Astryx reads your library</div>
          <div className="d">Shown on the Overview while your library is read. The preview runs on made-up numbers.</div>
        </div>
      </div>
      <div className="rd-picker" role="radiogroup" aria-label="While Astryx reads your library">
        {READING_STYLES.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={o.id === value} className="rd-pick" onClick={() => onPick(o.id)}>
            <div className="t">{o.name}</div>
            <div className="d">{o.blurb}</div>
          </button>
        ))}
      </div>
      <ReadingPreview style={value} />
    </div>
  );
}

function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  if (useContext(Open) !== id) return null;
  return (
    <section id={`set-${id}`} className="panel set-card" aria-labelledby={`h-${id}`} style={{ scrollMarginTop: 12 }}>
      <h2 className="set-card-title" id={`h-${id}`}>{title}</h2>
      {children}
    </section>
  );
}

function Row({ t, d, children }: { t: string; d?: string; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="t">{t}</div>
        {d && <div className="d ellipsis" title={d}>{d}</div>}
      </div>
      {children}
    </div>
  );
}

function Stepper({ value, min, max, step = 1, suffix, onChange }: {
  value: number; min: number; max: number; step?: number; suffix?: string; onChange: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = (v: number) => onChange(Math.max(min, Math.min(max, Math.round(v))));
  return (
    <div className="stepper">
      <button className="icon-btn" aria-label="Less" onClick={() => commit(value - step)} disabled={value <= min}>−</button>
      <input className="input num" value={text} inputMode="numeric" aria-label={suffix ?? "Value"}
        onChange={(e) => setText(e.target.value.replace(/[^\d]/g, ""))}
        onBlur={() => commit(Number(text) || min)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      <button className="icon-btn" aria-label="More" onClick={() => commit(value + step)} disabled={value >= max}>+</button>
      {suffix && <span className="small faint">{suffix}</span>}
    </div>
  );
}

function ThemePicker({ theme, onPick }: { theme: ThemeId; onPick: (t: ThemeId, e: React.MouseEvent) => void }) {
  const mode = useApp((s) => s.resolvedMode);
  return (
    <div className="theme-grid" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => {
        const [bg, panel, accent, text] = mode === "dark" ? t.dark : t.light;
        const on = theme === t.id;
        return (
          <button key={t.id} className="theme-card" role="radio" aria-checked={on} onClick={(e) => onPick(t.id, e)}>
            <div className={`tc-preview tc-${t.id}`} style={{ background: bg }}>
              <div className="tc-side" style={{ background: panel, border: t.id === "vibrant" ? `2px solid ${text}` : undefined }}>
                {[0, 1, 2, 3].map((i) => <i key={i} style={{ background: i === 1 ? accent : text, opacity: i === 1 ? 1 : 0.35 }} />)}
              </div>
              <div className="tc-main">
                {Array.from({ length: 8 }).map((_, i) => (
                  <i key={i} style={{
                    background: `hsl(${(i * 47 + 200) % 360} 45% ${mode === "dark" ? 32 : 72}%)`,
                    borderRadius: t.id === "swiss" ? 0 : t.id === "neu" ? 5 : 3,
                    outline: t.id === "vibrant" ? `1.5px solid ${text}` : undefined,
                    boxShadow: t.id === "neu" ? (mode === "dark" ? "2px 2px 4px #1a1d23,-2px -2px 4px #343a45" : "2px 2px 4px #bec6d2,-2px -2px 4px #fff") : undefined,
                  }} />
                ))}
              </div>
              <span className="tc-btn" style={{ background: accent, borderRadius: t.id === "swiss" ? 0 : 6, boxShadow: t.id === "vibrant" ? `2px 2px 0 ${text}` : t.id === "oled" && mode === "dark" ? `0 0 10px ${accent}` : undefined }} />
              {on && (
                <motion.span className="tc-check" layoutId="theme-check" initial={false}>
                  <span className="check" data-on="true"><Check /></span>
                </motion.span>
              )}
            </div>
            <div className="tc-name">{t.name}</div>
            <div className="tc-blurb">{t.blurb}</div>
          </button>
        );
      })}
    </div>
  );
}

function AccountCard() {
  const account = useApp((s) => s.account);
  const signOut = useApp((s) => s.signOut);
  const hello = useApp((s) => s.hello);
  const toast = useApp((s) => s.toast);
  const [confirm, setConfirm] = useState(false);
  const [reset, setReset] = useState(false);
  return (
    <Card id="account" title="Account">
      <Row t={account.name || "iCloud account"} d={maskId(account.appleId)}>
        <button className="btn btn-sm" onClick={() => setConfirm(true)}><LogOut aria-hidden /> Sign out</button>
      </Row>
      {account.storageTotal ? (
        <Row t="iCloud storage" d={`${bytes(account.storageUsed ?? 0)} used of ${bytes(account.storageTotal)}`}><span /></Row>
      ) : null}
      <Row t="Read the library again" d="Clears Astryx’s index and previews, then rebuilds them. Your downloads aren’t touched.">
        <button className="btn btn-sm" onClick={() => setReset(true)}>Rebuild index</button>
      </Row>
      <Row t="App data" d={hello?.dataDir ?? ""}>
        <button className="icon-btn" aria-label="Open app data folder" onClick={() => hello && void openFolder(hello.dataDir)}><FolderOpen /></button>
      </Row>
      <Dialog open={confirm} onClose={() => setConfirm(false)} title="Sign out of iCloud?"
        actions={<><button className="btn" onClick={() => setConfirm(false)}>Stay signed in</button>
          <button className="btn btn-primary" onClick={() => { setConfirm(false); void signOut(); }}>Sign out</button></>}>
        Running downloads stop. Files you’ve downloaded stay where they are. Next time you’ll need your password and a code from your Apple device.
      </Dialog>
      <Dialog open={reset} onClose={() => setReset(false)} title="Rebuild the library index?"
        actions={<><button className="btn" onClick={() => setReset(false)}>Cancel</button>
          <button className="btn btn-primary" onClick={async () => {
            setReset(false);
            try {
              await call("app.resetLibrary");
            } catch (e) {
              toast((e as Error).message, "bad");
              return;
            }
            await useApp.getState().startSync("full");
            toast("Reading your library again.", "info");
          }}>Rebuild index</button></>}>
        Astryx reads your library from iCloud again. This takes a few minutes for big libraries. Download history is kept.
      </Dialog>
    </Card>
  );
}

function UpdatesPanel() {
  const { info, stage, found, got, total, error } = useUpdates();
  if (!isTauri) return <p className="muted small" style={{ padding: "6px 0 10px" }}>Updates are checked in the installed app.</p>;
  const pct = total ? Math.min(100, Math.round((got / total) * 100)) : null;
  return (
    <div className="update-panel">
      {info?.justUpdated && (
        <div className="note-banner info small update-done">
          <Check aria-hidden />
          <div className="grow">
            <b>Updated to {info.justUpdated}.</b>
            {info.justUpdatedNotes && <div className="update-notes">{info.justUpdatedNotes}</div>}
          </div>
          <button className="btn btn-quiet" onClick={() => void updates.dismissUpdated()}>Got it</button>
        </div>
      )}
      <Row t={`Astryx ${info?.version ?? ""}`} d={statusLine(stage, found?.version, info?.lastCheck ?? null, error)}>
        {(stage === "idle" || stage === "latest" || stage === "error") && (
          <button className="btn" onClick={() => void updates.check()}><RefreshCw aria-hidden /> Check now</button>
        )}
        {stage === "checking" && <button className="btn" disabled><Loader2 className="spin" aria-hidden /> Checking…</button>}
        {stage === "available" && (
          <button className="btn btn-primary" onClick={() => void updates.download()}><Download aria-hidden /> Download {found?.version}</button>
        )}
        {stage === "downloading" && <button className="btn" disabled><Loader2 className="spin" aria-hidden /> {pct != null ? `${pct}%` : "Downloading…"}</button>}
        {stage === "ready" && (
          <button className="btn btn-primary" onClick={() => void updates.install()}><RotateCw aria-hidden /> Install and restart</button>
        )}
        {stage === "installing" && <button className="btn" disabled><Loader2 className="spin" aria-hidden /> Restarting…</button>}
      </Row>
      {stage === "downloading" && (
        <div className="update-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
          <div style={{ width: `${pct ?? 8}%` }} />
        </div>
      )}
      {found && (stage === "available" || stage === "downloading" || stage === "ready") && found.notes && (
        <details className="update-whats-new">
          <summary>What’s new in {found.version}</summary>
          <div className="update-notes">{found.notes}</div>
        </details>
      )}
      <Row t="Check for updates automatically" d="Every few hours, from Astryx’s GitHub releases. Nothing about you or your files is sent.">
        <Switch checked={info?.autoCheck ?? true} onChange={(on) => void updates.setAuto(on)} label="Check for updates automatically" />
      </Row>
    </div>
  );
}

function statusLine(stage: string, version: string | undefined, lastCheck: number | null, error: string | null): string {
  switch (stage) {
    case "checking": return "Looking for a newer version…";
    case "latest": return "You have the latest version.";
    case "available": return `Version ${version} is available.`;
    case "downloading": return `Downloading ${version}. Its signature is checked before it can be installed.`;
    case "ready": return `Version ${version} is downloaded and checked. Astryx closes, updates and opens again; downloads carry on.`;
    case "installing": return "Closing Astryx to install the update…";
    case "error": return error ?? "Couldn’t check for updates.";
    default: return lastCheck ? `Last checked ${relative(lastCheck)}.` : "Not checked yet.";
  }
}

function About() {
  const hello = useApp((s) => s.hello);
  return (
    <div style={{ padding: "6px 0 16px" }}>
      <div className="row"><b>Astryx</b><span className="faint num">version {hello?.version ?? "1.0.0"}</span></div>
      <p className="muted small" style={{ marginTop: 8 }}>
        Downloads straight from iCloud using the same sign-in Apple’s own website uses. Your Apple password is never stored. Not made by or affiliated with Apple.
      </p>
      <p className="muted small" style={{ marginTop: 8 }}>
        Not available through iCloud’s web service, so not downloaded: Memories, iCloud Links and Shared Library suggestions. Accounts with Advanced Data Protection need “Access iCloud Data on the Web” turned on.
      </p>
      {hello?.dataDir && (
        <button className="btn btn-quiet" style={{ marginTop: 10 }} onClick={() => openFolder(`${hello.dataDir}\\logs`)}>
          <FolderOpen aria-hidden /> Open the log folder
        </button>
      )}
    </div>
  );
}
