import { useEffect, useRef, useState } from "react";
import { call } from "../../lib/engine";
import { num, ymShort } from "../../lib/format";
import type { BatchMode, PlanPreview, Settings } from "../../lib/types";
import { selectionIsEmpty, selectionPayload, type Selection } from "../../store/app";

export interface BatchChoice {
  mode: BatchMode;
  size: number;
  gb: number;
  order: "new" | "old";
  pauseEach: boolean;
  folders: boolean;
}

export function batchFromSettings(s: Settings): BatchChoice {
  return { mode: s.batchMode, size: s.batchSize, gb: s.batchGb, order: s.batchOrder, pauseEach: s.pauseEachBatch, folders: s.batchFolders };
}

export function planOptions(s: Settings, batch: BatchChoice) {
  return { layout: s.layout, livePhotos: s.livePhotos, editedVersions: s.editedVersions, batch };
}

/** Ask the engine what a selection adds up to, debounced and cancel-safe. */
export function usePlan(sel: Selection, settings: Settings | null, batch: BatchChoice | null, dest: string, checkExisting: boolean) {
  const [plan, setPlan] = useState<PlanPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const seq = useRef(0);
  const selKey = JSON.stringify(selectionPayload(sel));
  const optKey = settings && batch ? JSON.stringify(planOptions(settings, batch)) : "";

  useEffect(() => {
    if (!settings || !batch || selectionIsEmpty(sel)) {
      setPlan(null);
      return;
    }
    const n = ++seq.current;
    setLoading(true);
    setFailed(false);
    const t = window.setTimeout(async () => {
      try {
        const params = { selection: JSON.parse(selKey), options: JSON.parse(optKey), dest };
        const quick = await call<PlanPreview>("plan.preview", { ...params, checkExisting: false });
        if (n !== seq.current) return;
        setPlan(quick);
        if (checkExisting && dest) {
          const full = await call<PlanPreview>("plan.preview", { ...params, checkExisting: true });
          if (n === seq.current) setPlan(full);
        }
      } catch {
        if (n === seq.current) { setPlan(null); setFailed(true); }
      } finally {
        if (n === seq.current) setLoading(false);
      }
    }, 180);
    return () => window.clearTimeout(t);
  }, [selKey, optKey, dest, checkExisting, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  return { plan, loading, failed, retry: () => setRetry((r) => r + 1) };
}

/** A short name for a download, from what's in it. */
export function titleFor(sel: Selection, albumName: (id: string) => string | undefined): string {
  const parts: string[] = [];
  if (sel.all) parts.push("Whole library");
  if (sel.fresh && !sel.all) parts.push("New since last download");
  const years = [...sel.years].sort((a, b) => b - a);
  if (years.length === 1) parts.push(String(years[0]));
  else if (years.length > 1) parts.push(`${years[years.length - 1]}–${years[0]} (${years.length} years)`);
  const months = [...sel.months].sort((a, b) => b - a);
  if (months.length === 1) parts.push(ymShort(months[0]));
  else if (months.length > 1) parts.push(`${months.length} months`);
  const albums = [...sel.albums];
  if (albums.length === 1) parts.push(albumName(albums[0]) ?? "1 album");
  else if (albums.length > 1) parts.push(`${albums.length} albums`);
  if (sel.assets.size) parts.push(`${num(sel.assets.size)} picked ${sel.assets.size === 1 ? "item" : "items"}`);
  if (sel.hidden) parts.push("Hidden");
  if (sel.deleted) parts.push("Recently Deleted");
  if (sel.drive.size) parts.push(sel.drive.size === 1 ? `Drive: ${[...sel.drive.values()][0].name}` : `${sel.drive.size} Drive items`);
  if (sel.contacts) parts.push("Contacts");
  if (sel.calendars.size) parts.push(`${sel.calendars.size} calendar${sel.calendars.size === 1 ? "" : "s"}`);
  if (sel.reminders.size) parts.push(`${sel.reminders.size} reminder list${sel.reminders.size === 1 ? "" : "s"}`);
  if (!parts.length) return "Download";
  return parts.length > 3 ? `${parts.slice(0, 2).join(", ")} and more` : parts.join(", ");
}
