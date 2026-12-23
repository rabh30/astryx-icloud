/**
 * Confirming a delete. Two kinds:
 *  - "delete": everything selected goes to Recently Deleted in iCloud.
 *  - "freeUp": only what is safely on this PC goes; the rest stays, with the reason shown.
 * Either way items land in Recently Deleted (Photos, or Files for iCloud Drive) on every device and can
 * be restored there for 30 days. Drive folders picked for a plain delete go as one item.
 */
import { useEffect, useState } from "react";
import { call } from "../../lib/engine";
import { bytes, num } from "../../lib/format";
import { selectionPayload, useApp } from "../../store/app";
import { Dialog, Spinner } from "../../components/ui";

export type DeleteKind = "delete" | "freeUp";

interface Check {
  selected: number;
  count: number;
  bytes: number;
  alreadyDeleted: number;
  notOnPc: number;
  changed: number;
  liveMissing: number;
  editsMissing?: number;
  sharedByOthers?: number;
  photos: number;
  driveFiles: number;
}

const items = (n: number) => `${num(n)} ${n === 1 ? "item" : "items"}`;
const files = (n: number) => `${num(n)} iCloud Drive ${n === 1 ? "file" : "files"}`;

function what(c: Check) {
  if (c.photos && c.driveFiles) return `${items(c.photos)} and ${files(c.driveFiles)}`;
  return c.driveFiles ? files(c.driveFiles) : items(c.photos);
}

export function DeleteDialog({ kind, onClose }: { kind: DeleteKind | null; onClose: () => void }) {
  const sel = useApp((s) => s.sel);
  const clearSel = useApp((s) => s.clearSel);
  const toast = useApp((s) => s.toast);
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const freeUp = kind === "freeUp";

  useEffect(() => {
    if (!kind) return;
    setCheck(null);
    setError(null);
    setTyped("");
    let live = true;
    call<Check>("photos.deletePreview", { selection: selectionPayload(sel), freeUp })
      .then((c) => live && setCheck(c))
      .catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [kind, sel, freeUp]);

  const go = async () => {
    setBusy(true);
    try {
      const r = await call<Check>("photos.delete", { selection: selectionPayload(sel), freeUp });
      toast(`Moving ${what(r)} to Recently Deleted…`, "info");
      clearSel();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const kept = check ? [
    check.notOnPc ? `${items(check.notOnPc)} not on this PC yet` : "",
    check.changed ? `${items(check.changed)} whose copy on this PC is missing or doesn't match` : "",
    check.liveMissing ? `${items(check.liveMissing)} whose Live Photo video isn't on this PC` : "",
    check.editsMissing ? `${items(check.editsMissing)} edited on your iPhone whose edited copy isn't on this PC (turn on Edited versions in Settings and download again)` : "",
    check.alreadyDeleted ? `${items(check.alreadyDeleted)} already in Recently Deleted` : "",
    check.sharedByOthers ? `${items(check.sharedByOthers)} in albums other people share with you (only they can delete those)` : "",
  ].filter(Boolean) : [];
  const title = freeUp ? "Free up iCloud space" : "Delete from iCloud";
  const none = check != null && check.count === 0;
  // A big delete asks you to type how many, so a stray click can't empty a library.
  const big = check != null && check.count >= (freeUp ? 2000 : 200);
  const confirmed = !big || typed.replace(/[^0-9]/g, "") === String(check?.count ?? "");

  return (
    <Dialog open={kind != null} onClose={busy ? () => {} : onClose} title={title}
      actions={<>
        <button className="btn btn-quiet" onClick={onClose} disabled={busy}>{none ? "Close" : "Cancel"}</button>
        {!none && (
          <button className={freeUp ? "btn btn-primary" : "btn btn-primary btn-delete"} onClick={go} disabled={!check || busy || !confirmed}>
            {check ? `Move ${what(check)} to Recently Deleted` : "Checking…"}
          </button>
        )}
      </>}>
      {!check && !error && <div className="row" style={{ gap: 10 }}><Spinner label="Checking" /> {freeUp ? "Checking the copies on this PC…" : "Counting…"}</div>}
      {check && (
        <>
          {none ? (
            <p>{freeUp ? "None of these are safely on this PC yet, so nothing can be removed from iCloud. Download them first." : "There's nothing here that can be deleted."}</p>
          ) : (
            <p>
              <strong style={{ color: "var(--text)" }}>{what(check)}</strong>{check.bytes ? ` (${bytes(check.bytes)})` : ""}{" "}
              {freeUp ? "are safely on this PC and" : ""} will be removed from iCloud on your iPhone, iPad, Mac and iCloud.com.
            </p>
          )}
          {kept.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <p>{freeUp ? "Staying in iCloud:" : "Skipped:"}</p>
              <ul className="del-kept">{kept.map((k) => <li key={k}>{k}</li>)}</ul>
            </div>
          )}
          {big && (
            <label className="del-type" style={{ display: "block", marginTop: 12 }}>
              <span className="small">That's a lot. To go ahead, type <strong>{num(check.count)}</strong> below.</span>
              <input className="input" inputMode="numeric" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)}
                aria-label={`Type ${check.count} to confirm`} style={{ marginTop: 6, width: "100%" }} />
            </label>
          )}
          {!none && (
            <p className="small faint" style={{ marginTop: 10 }}>
              They go to Recently Deleted{check.driveFiles ? (check.photos ? " (in Photos, and in Files for iCloud Drive)" : " in the Files app") : ""}, where you can restore them for 30 days. The space is freed once they leave Recently Deleted.
              {freeUp ? " Files on this PC aren't touched." : ""}
            </p>
          )}
        </>
      )}
      {error && <p style={{ color: "var(--bad)", marginTop: 8 }}>{error}</p>}
    </Dialog>
  );
}
