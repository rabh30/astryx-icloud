/**
 * Confirming a delete. Two kinds:
 *  - "delete": everything selected goes to Recently Deleted in iCloud.
 *  - "freeUp": only what is safely on this PC goes; the rest stays, with the reason shown.
 * Either way items land in Recently Deleted on every device and can be restored there for 30 days.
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
}

const items = (n: number) => `${num(n)} ${n === 1 ? "item" : "items"}`;

export function DeleteDialog({ kind, onClose }: { kind: DeleteKind | null; onClose: () => void }) {
  const sel = useApp((s) => s.sel);
  const clearSel = useApp((s) => s.clearSel);
  const toast = useApp((s) => s.toast);
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const freeUp = kind === "freeUp";

  useEffect(() => {
    if (!kind) return;
    setCheck(null);
    setError(null);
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
      toast(`Moving ${items(r.count)} to Recently Deleted…`, "info");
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
    check.alreadyDeleted ? `${items(check.alreadyDeleted)} already in Recently Deleted` : "",
  ].filter(Boolean) : [];
  const title = freeUp ? "Free up iCloud space" : "Delete from iCloud";
  const none = check != null && check.count === 0;

  return (
    <Dialog open={kind != null} onClose={busy ? () => {} : onClose} title={title}
      actions={<>
        <button className="btn btn-quiet" onClick={onClose} disabled={busy}>{none ? "Close" : "Cancel"}</button>
        {!none && (
          <button className={freeUp ? "btn btn-primary" : "btn btn-primary btn-delete"} onClick={go} disabled={!check || busy}>
            {check ? `Move ${items(check.count)} to Recently Deleted` : "Checking…"}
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
              <strong style={{ color: "var(--text)" }}>{items(check.count)}</strong>{check.bytes ? ` (${bytes(check.bytes)})` : ""}{" "}
              {freeUp ? "are safely on this PC and" : ""} will be removed from your library on iPhone, iPad, Mac and iCloud.com.
            </p>
          )}
          {kept.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <p>{freeUp ? "Staying in iCloud:" : "Skipped:"}</p>
              <ul className="del-kept">{kept.map((k) => <li key={k}>{k}</li>)}</ul>
            </div>
          )}
          {!none && (
            <p className="small faint" style={{ marginTop: 10 }}>
              They go to Recently Deleted, where you can restore them for 30 days. The space is freed once they leave Recently Deleted.
              {freeUp ? " Files on this PC aren't touched." : ""}
            </p>
          )}
        </>
      )}
      {error && <p style={{ color: "var(--bad)", marginTop: 8 }}>{error}</p>}
    </Dialog>
  );
}
