import { ArrowDownToLine, HardDriveDownload, Trash2, X } from "lucide-react";
import { useState } from "react";
import { DeleteDialog, type DeleteKind } from "../../features/library/DeleteDialog";
import { AnimatePresence, motion } from "motion/react";
import { batchFromSettings, usePlan } from "../../features/review/plan";
import { bytes, num } from "../../lib/format";
import { selectionIsEmpty, useApp } from "../../store/app";
import { CountUp } from "../ui";

/** Floating bar that appears as soon as anything is picked. */
export function SelectionBar() {
  const sel = useApp((s) => s.sel);
  const settings = useApp((s) => s.settings);
  const reviewOpen = useApp((s) => s.reviewOpen);
  const setReview = useApp((s) => s.setReview);
  const clearSel = useApp((s) => s.clearSel);
  const empty = selectionIsEmpty(sel);
  const { plan, failed, retry } = usePlan(sel, settings, settings ? { ...batchFromSettings(settings), mode: "one" } : null, "", false);
  const show = !empty && !reviewOpen;
  const [del, setDel] = useState<DeleteKind | null>(null);
  // Deleting is for photos, videos and iCloud Drive; hide it when only contacts, calendars etc. are picked.
  const hasPhotos = sel.all || sel.fresh || sel.years.size > 0 || sel.months.size > 0 || sel.albums.size > 0 || sel.assets.size > 0
    || sel.hidden || sel.drive.size > 0;

  return (
    <>
    <div className="selbar-wrap">
      <AnimatePresence>
        {show && (
          <motion.div className="selbar" role="region" aria-label="Selection"
            initial={{ y: 90, opacity: 0, scale: 0.96 }} animate={{ y: 0, opacity: 1, scale: 1 }} exit={{ y: 90, opacity: 0, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 380, damping: 30 }}>
            <div className="grow">
              <div className="sel-count"><CountUp value={plan?.units ?? 0} /> selected</div>
              <div className="sel-meta num">{plan ? `${bytes(plan.bytes)}${plan.files !== plan.units ? `, ${num(plan.files)} files` : ""}`
                : failed ? <>Couldn’t add up the size. <button className="link-btn" onClick={retry}>Try again</button></> : "Adding up…"}</div>
            </div>
            <button className="btn btn-quiet" onClick={clearSel} title="Clear selection"><X aria-hidden /><span className="sel-lbl">Clear</span></button>
            {hasPhotos && <>
              <button className="btn btn-quiet" onClick={() => setDel("freeUp")} title="Remove from iCloud only what is safely on this PC">
                <HardDriveDownload aria-hidden /><span className="sel-lbl">Free up space</span>
              </button>
              <button className="btn btn-quiet btn-danger" onClick={() => setDel("delete")} title="Move to Recently Deleted in iCloud">
                <Trash2 aria-hidden /><span className="sel-lbl">Delete</span>
              </button>
            </>}
            <button className="btn btn-primary" onClick={() => setReview(true)}><ArrowDownToLine aria-hidden /> Review download</button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
    {/* Outside the bar's wrapper, which lets clicks through to the grid. */}
    <DeleteDialog kind={del} onClose={() => setDel(null)} />
    </>
  );
}

/** While a delete or free-up runs: how far it's got. */
export function DeleteProgress() {
  const d = useApp((s) => s.deleting);
  if (!d || !d.total) return null;
  const frac = Math.min(1, (d.done + d.failed) / d.total);
  return (
    <div className="del-progress" role="status" aria-live="polite">
      <Trash2 aria-hidden />
      <div className="grow">
        <div className="small"><b>Moving to Recently Deleted</b> {num(d.done)} of {num(d.total)}{d.failed ? `, ${num(d.failed)} failed` : ""}</div>
        <div className="del-progress-bar"><span style={{ width: `${Math.round(frac * 100)}%` }} /></div>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  return (
    <div className="toasts" role="status" aria-live="polite">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div key={t.id} className="toast" data-tone={t.tone} layout
            initial={{ opacity: 0, y: -16, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -10, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}>
            <span className="dot" aria-hidden />
            <span className="grow">{t.text}</span>
            {t.action && <button className="btn btn-sm" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
            <button className="icon-btn" style={{ width: 26, height: 26 }} aria-label="Dismiss" onClick={() => dismiss(t.id)}><X size={14} /></button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
