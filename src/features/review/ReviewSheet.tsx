/**
 * Review download: what's included, where it goes, how it's split into
 * batches, and a live preview of those batches before anything starts.
 */
import {
  AlertTriangle, ArrowDownToLine, CalendarDays, CalendarRange, FolderOpen, HardDrive, Hash, Layers, Loader2, Scale, X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { CountUp, Segmented, Switch } from "../../components/ui";
import { call, EngineError } from "../../lib/engine";
import { bytes, num, plural } from "../../lib/format";
import { pickFolder } from "../../lib/native";
import type { BatchMode, DiskInfo } from "../../lib/types";
import { selectionIsEmpty, selectionPayload, useApp } from "../../store/app";
import { batchFromSettings, planOptions, titleFor, usePlan, type BatchChoice } from "./plan";

const MODES: { value: BatchMode; label: string; hint: string; icon: typeof Layers }[] = [
  { value: "one", label: "One go", hint: "Everything at once", icon: ArrowDownToLine },
  { value: "count", label: "By count", hint: "N items each", icon: Hash },
  { value: "size", label: "By size", hint: "Up to N GB each", icon: Scale },
  { value: "month", label: "By month", hint: "One per month", icon: CalendarDays },
  { value: "year", label: "By year", hint: "One per year", icon: CalendarRange },
];

export function ReviewSheet() {
  const open = useApp((s) => s.reviewOpen);
  const setReview = useApp((s) => s.setReview);
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="scrim" onClick={() => setReview(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <motion.aside
            className="sheet" role="dialog" aria-modal="true" aria-label="Review download"
            initial={{ x: "105%" }} animate={{ x: 0 }} exit={{ x: "105%" }}
            transition={{ type: "spring", stiffness: 320, damping: 34 }}
          >
            <SheetBody onClose={() => setReview(false)} />
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

function SheetBody({ onClose }: { onClose: () => void }) {
  const sel = useApp((s) => s.sel);
  const settings = useApp((s) => s.settings)!;
  const albums = useApp((s) => s.albums);
  const setSettings = useApp((s) => s.setSettings);
  const clearSel = useApp((s) => s.clearSel);
  const toast = useApp((s) => s.toast);
  const go = useApp((s) => s.go);
  const [batch, setBatch] = useState<BatchChoice>(() => batchFromSettings(settings));
  const [dest, setDest] = useState(settings.destination);
  const [disk, setDisk] = useState<DiskInfo | null>(null);
  const [starting, setStarting] = useState(false);
  const { plan, loading } = usePlan(sel, settings, batch, dest, settings.skipExisting);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dest) call<{ path: string }>("system.defaultDestination").then((r) => setDest(r.path)).catch(() => {});
  }, [dest]);
  useEffect(() => {
    if (dest) call<DiskInfo>("system.disk", { path: dest }).then(setDisk).catch(() => setDisk(null));
  }, [dest]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLElement>("button")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const need = plan ? Math.max(0, plan.bytes - plan.haveBytes) : 0;
  const newUnits = plan ? Math.max(0, plan.units - plan.haveUnits) : 0;
  const short = disk?.ok && need > disk.free - 300_000_000;
  const title = titleFor(sel, (id) => albums.find((a) => a.id === id)?.name);

  const start = async () => {
    if (!dest) return;
    setStarting(true);
    try {
      const res = await call<{ id: string }>("jobs.start", { selection: selectionPayload(sel), options: planOptions(settings, batch), dest, title });
      void setSettings({ destination: dest, batchMode: batch.mode, batchSize: batch.size, batchGb: batch.gb, batchOrder: batch.order, pauseEachBatch: batch.pauseEach, batchFolders: batch.folders });
      void useApp.getState().refreshJobs();
      toast(`Download started: ${title}.`, "good");
      clearSel();
      onClose();
      go("transfers");
      return res;
    } catch (e) {
      toast((e as EngineError).message, "bad");
    } finally {
      setStarting(false);
    }
  };

  return (
    <div ref={ref} style={{ display: "contents" }}>
      <div className="sheet-head">
        <div className="grow">
          <h2 style={{ fontSize: 22, fontWeight: 800 }}>Review download</h2>
          <div className="small muted ellipsis">{title}</div>
        </div>
        <button className="icon-btn" aria-label="Close" onClick={onClose}><X /></button>
      </div>

      <div className="sheet-body scroll">
        <div className="summary-strip">
          <div><div className="k">To download</div><div className="v num"><CountUp value={newUnits} /></div></div>
          <div><div className="k">Size</div><div className="v num">{plan ? bytes(need) : "—"}</div></div>
          <div><div className="k">Batches</div><div className="v num"><CountUp value={plan?.batchCount ?? 0} /></div></div>
        </div>
        {plan && plan.files !== plan.units && (
          <p className="small faint" style={{ marginTop: 8 }}>{num(plan.files)} files in all, counting Live Photo videos{settings.editedVersions ? " and edited versions" : ""}.</p>
        )}
        {plan && plan.haveUnits > 0 && (
          <motion.div className="note-banner info" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            <Layers aria-hidden />
            <span className="small">{newUnits === 0
              ? `All ${num(plan.haveUnits)} are already in this folder. There's nothing new to download.`
              : `${plural(plan.haveUnits, "item")} (${bytes(plan.haveBytes)}) already in this folder will be skipped.`}</span>
          </motion.div>
        )}
        {plan?.warnings.map((w) => (
          <div key={w} className="note-banner"><AlertTriangle aria-hidden /><span className="small">{w}</span></div>
        ))}

        <div className="rv-section">
          <span className="label">Save to</span>
          <div className="dest-box">
            <HardDrive aria-hidden />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="ellipsis" style={{ fontWeight: 650 }}>{dest || "Choose a folder"}</div>
              {disk?.ok && (
                <>
                  <div className="small faint num">{bytes(disk.free)} free on {disk.drive}{need ? `, this needs ${bytes(need)}` : ""}</div>
                  <div className="disk-bar" aria-hidden>
                    <span style={{ width: `${((disk.total - disk.free) / disk.total) * 100}%`, background: "color-mix(in oklab, var(--text) 30%, transparent)" }} />
                    <span style={{ width: `${Math.min(need, disk.free) / disk.total * 100}%`, background: short ? "var(--bad)" : "var(--accent)" }} />
                  </div>
                </>
              )}
            </div>
            <button className="btn btn-sm" onClick={async () => { const p = await pickFolder(dest); if (p) setDest(p); }}>
              <FolderOpen aria-hidden /> Change
            </button>
          </div>
          {short && (
            <div className="note-banner"><AlertTriangle aria-hidden />
              <span className="small">Not enough space on {disk?.drive}. Choose another drive, or use batches with pause after each so you can move files between batches.</span></div>
          )}
        </div>

        <div className="rv-section">
          <span className="label">Batches</span>
          <div className="mode-grid" role="radiogroup" aria-label="How to split the download">
            {MODES.map((m) => (
              <button key={m.value} className="mode-card" role="radio" aria-checked={batch.mode === m.value}
                onClick={() => setBatch({ ...batch, mode: m.value })}>
                <m.icon aria-hidden /><b>{m.label}</b><span className="small faint">{m.hint}</span>
              </button>
            ))}
          </div>

          <AnimatePresence initial={false}>
            {batch.mode !== "one" && (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: "hidden" }}>
                <div style={{ paddingTop: 10 }}>
                  {batch.mode === "count" && (
                    <div className="opt-row">
                      <div className="grow"><div className="t">Items per batch</div><div className="d">Or set how many batches you want.</div></div>
                      <NumberBox value={batch.size} min={1} onChange={(v) => setBatch({ ...batch, size: v })} label="Items per batch" />
                      <span className="faint small">or</span>
                      <NumberBox value={plan?.units ? Math.ceil(plan.units / batch.size) : 1} min={1} label="Number of batches"
                        onChange={(v) => plan?.units && setBatch({ ...batch, size: Math.max(1, Math.ceil(plan.units / v)) })} suffix="batches" />
                    </div>
                  )}
                  {batch.mode === "size" && (
                    <div className="opt-row">
                      <div className="grow"><div className="t">Size per batch</div><div className="d">A photo and its Live video always stay together.</div></div>
                      <NumberBox value={batch.gb} min={1} onChange={(v) => setBatch({ ...batch, gb: v })} label="GB per batch" suffix="GB" />
                    </div>
                  )}
                  <div className="opt-row">
                    <div className="grow"><div className="t">Order</div></div>
                    <Segmented label="Order" value={batch.order} onChange={(order) => setBatch({ ...batch, order })}
                      options={[{ value: "new", label: "Newest first" }, { value: "old", label: "Oldest first" }]} />
                  </div>
                  <div className="opt-row">
                    <div className="grow"><div className="t">Pause after each batch</div><div className="d">Move files to another drive in between, then press Start.</div></div>
                    <Switch label="Pause after each batch" checked={batch.pauseEach} onChange={(v) => setBatch({ ...batch, pauseEach: v })} />
                  </div>
                  <div className="opt-row">
                    <div className="grow"><div className="t">A folder per batch</div><div className="d">{batch.mode === "month" ? "2024-06" : batch.mode === "year" ? "2024" : "Batch 001"}, and so on.</div></div>
                    <Switch label="A folder per batch" checked={batch.folders} onChange={(v) => setBatch({ ...batch, folders: v })} />
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {plan && plan.batches.length > 1 && (
            <div className="batch-preview" aria-label="Batch preview">
              {plan.batches.slice(0, 60).map((b, i) => (
                <motion.div key={b.n} className="bp-row" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 12) * 0.02 }}>
                  <span className="n num">#{b.n}</span>
                  <span className="ellipsis">{b.label}{b.range && b.range !== b.label ? <span className="faint"> {b.range}</span> : null}</span>
                  <span className="r num">{num(b.items)} items</span>
                  <span className="r num">{bytes(b.bytes)}</span>
                </motion.div>
              ))}
              {plan.batchCount > 60 && <div className="bp-row faint"><span /><span>And {num(plan.batchCount - 60)} more batches</span></div>}
            </div>
          )}
        </div>

        <div className="rv-section">
          <span className="label">Include</span>
          <div className="opt-row">
            <div className="grow"><div className="t">Live Photo videos</div></div>
            <Switch label="Live Photo videos" checked={settings.livePhotos} onChange={(v) => void setSettings({ livePhotos: v })} />
          </div>
          <div className="opt-row">
            <div className="grow"><div className="t">Edited versions</div><div className="d">Saved next to the untouched originals.</div></div>
            <Switch label="Edited versions" checked={settings.editedVersions} onChange={(v) => void setSettings({ editedVersions: v })} />
          </div>
        </div>
      </div>

      <div className="sheet-foot">
        <button className="btn btn-quiet" onClick={() => { clearSel(); onClose(); }}>Clear selection</button>
        <div className="grow" />
        {loading && <Loader2 className="spin faint" size={18} aria-label="Updating" />}
        <button className="btn btn-primary btn-lg" disabled={!plan || !newUnits || !dest || starting || selectionIsEmpty(sel)} onClick={() => void start()}>
          <ArrowDownToLine aria-hidden />
          {starting ? "Starting…" : !plan ? "Download" : newUnits === 0 ? "Nothing new to download" : `Download ${plural(newUnits, "item")}`}
        </button>
      </div>
    </div>
  );
}

function NumberBox({ value, min, onChange, label, suffix }: { value: number; min: number; onChange: (v: number) => void; label: string; suffix?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const v = Math.max(min, Math.round(Number(text) || min));
    setText(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <span className="stepper">
      <input className="input num" aria-label={label} value={text} inputMode="numeric"
        onChange={(e) => setText(e.target.value.replace(/[^\d]/g, ""))} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
      {suffix && <span className="small faint">{suffix}</span>}
    </span>
  );
}
