import {
  ChevronRight, File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, Folder,
  FolderOpen, HardDrive, RefreshCw,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { Check3, Empty, Spinner } from "../components/ui";
import { call, EngineError, onEngine } from "../lib/engine";
import { bytes, dateTime, num, relative } from "../lib/format";
import type { DriveItem } from "../lib/types";
import { useApp } from "../store/app";

const ICONS: Record<string, typeof File> = {
  pdf: FileText, doc: FileText, docx: FileText, txt: FileText, pages: FileText, md: FileText, rtf: FileText,
  xls: FileSpreadsheet, xlsx: FileSpreadsheet, numbers: FileSpreadsheet, csv: FileSpreadsheet,
  jpg: FileImage, jpeg: FileImage, png: FileImage, heic: FileImage, gif: FileImage, psd: FileImage,
  mp4: FileVideo, mov: FileVideo, mp3: FileAudio, m4a: FileAudio, wav: FileAudio,
  zip: FileArchive, rar: FileArchive, "7z": FileArchive, js: FileCode, py: FileCode, json: FileCode, html: FileCode,
};

export function DrivePage() {
  const sel = useApp((s) => s.sel);
  const updateSel = useApp((s) => s.updateSel);
  const [path, setPath] = useState("");
  const [items, setItems] = useState<DriveItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dir, setDir] = useState(1);
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (p: string, refresh = false) => {
    if (refresh) setRefreshing(true);
    else setItems(null);
    setError(null);
    try {
      const r = await call<{ items: DriveItem[] }>("drive.list", { path: p, refresh });
      setItems(r.items);
      setRefreshedAt(Date.now() / 1000);
    } catch (e) {
      setError((e as EngineError).message);
      setItems([]);
    } finally {
      setRefreshing(false);
    }
  }, []);
  useEffect(() => { void load(path); }, [path, load]);
  // After a delete, show the folder as iCloud has it now.
  useEffect(() => onEngine((ev) => { if (ev.name === "drive.changed") void load(path, true); }), [path, load]);

  const open = (p: string, forward: boolean) => { setDir(forward ? 1 : -1); setPath(p); };
  const parts = path ? path.split("/") : [];
  // A file is picked if it, or any folder above it, is picked.
  const pickedBy = (p: string) => {
    const segs = p.split("/");
    for (let i = segs.length; i > 0; i--) if (sel.drive.has(segs.slice(0, i).join("/"))) return segs.slice(0, i).join("/");
    return null;
  };
  const inheritFrom = path ? pickedBy(path) : null;
  // Unticking something inside a picked folder: pick the folder's other contents instead, level by level.
  const splitOut = async (top: string, it: DriveItem) => {
    const add: DriveItem[] = [];
    const rel = path.slice(top.length).split("/").filter(Boolean);
    let at = top;
    for (const seg of rel) {
      const r = await call<{ items: DriveItem[] }>("drive.list", { path: at, refresh: false });
      const next = `${at}/${seg}`;
      add.push(...r.items.filter((c) => c.path !== next));
      at = next;
    }
    add.push(...(items ?? []).filter((c) => c.path !== it.path));
    updateSel((s) => {
      s.drive.delete(top);
      add.forEach((c) => s.drive.set(c.path, c));
    });
  };
  const toggle = (it: DriveItem) => {
    if (inheritFrom) { void splitOut(inheritFrom, it); return; }
    updateSel((s) => {
    if (s.drive.has(it.path)) s.drive.delete(it.path);
    else {
      for (const k of [...s.drive.keys()]) if (k.startsWith(`${it.path}/`)) s.drive.delete(k);
      s.drive.set(it.path, it);
    }
  });
  };
  const allHere = !!items?.length && (!!inheritFrom || items.every((i) => sel.drive.has(i.path)));
  const pickedHere = items?.filter((i) => sel.drive.has(i.path)) ?? [];

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1 className="page-title">iCloud Drive</h1>
          <div className="sub">
            Folders download with everything inside them, keeping their structure and dates.
            <span className="faint scope-synced">
              <span className="scope-refresh-wrap">
                <button className="icon-btn scope-refresh" onClick={() => !refreshing && void load(path, true)}
                  aria-disabled={refreshing} data-busy={refreshing} aria-label={refreshing ? "Refreshing this folder" : "Refresh this folder"}>
                  <RefreshCw aria-hidden />
                </button>
                <span className="scope-tip" role="tooltip">{refreshing ? "Refreshing…" : "Refresh from iCloud"}</span>
              </span>
              {refreshing ? "Refreshing from iCloud…" : refreshedAt ? `Refreshed ${relative(refreshedAt)}` : ""}
            </span>
          </div>
        </div>
      </div>
      <div className="toolbar">
        <nav className="crumbs" aria-label="Folder path">
          <button className="crumb" aria-current={!path ? "page" : undefined} onClick={() => open("", false)}>
            <HardDrive size={14} style={{ verticalAlign: -2, marginRight: 6 }} aria-hidden />iCloud Drive
          </button>
          {parts.map((p, i) => (
            <span key={i} className="row" style={{ gap: 2 }}>
              <ChevronRight size={14} className="faint" aria-hidden />
              <button className="crumb" aria-current={i === parts.length - 1 ? "page" : undefined}
                onClick={() => open(parts.slice(0, i + 1).join("/"), false)}>{p}</button>
            </span>
          ))}
        </nav>
        <div className="spacer" />
        {inheritFrom
          ? <button className="btn btn-sm" title="Unpick the whole folder this is in" onClick={() => updateSel((s) => { s.drive.delete(inheritFrom); })}>
              Unselect whole folder
            </button>
          : items && items.length > 0 && (
            <button className="btn btn-sm" onClick={() => updateSel((s) => {
              items.forEach((i) => (allHere ? s.drive.delete(i.path) : s.drive.set(i.path, i)));
            })}>{allHere ? "Clear" : `Select all ${num(items.length)}`}</button>
          )}
      </div>
      <div className="page-scroll scroll" style={{ paddingTop: 0 }}>
        <div className="panel">
          <div className="file-head"><span /><span /><span>Name</span><span>Size</span><span>Modified</span></div>
          <AnimatePresence mode="wait" custom={dir}>
            <motion.div key={path} className="file-list" custom={dir}
              initial={{ opacity: 0, x: 24 * dir }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 * dir }} transition={{ duration: 0.2 }}>
              {!items && <div style={{ padding: 40, display: "grid", placeItems: "center" }}><Spinner label="Loading folder" /></div>}
              {error && <Empty icon={<FolderOpen />} title="Couldn’t open this folder" text={error}
                action={<button className="btn" onClick={() => void load(path, true)}>Try again</button>} />}
              {items && !error && items.length === 0 && <Empty icon={<FolderOpen />} title="This folder is empty" />}
              {items?.map((it, idx) => {
                const Icon = it.isFolder ? Folder : ICONS[it.ext?.toLowerCase()] ?? File;
                const picked = !!inheritFrom || sel.drive.has(it.path);
                return (
                  <motion.div key={it.id} className="file-row" data-picked={picked}
                    initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(idx, 20) * 0.012 }}>
                    <Check3 plain on={picked} label={`Select ${it.name}`} onClick={() => toggle(it)} />
                    <span className={`ficon${it.isFolder ? " folder" : ""}`}><Icon aria-hidden /></span>
                    {it.isFolder
                      ? <button className="name ellipsis" style={{ textAlign: "left" }} onClick={() => open(it.path, true)}>{it.name}</button>
                      : <span className="name ellipsis">{it.name}</span>}
                    <span className="meta num">{it.isFolder ? (it.size ? bytes(it.size) : "Folder") : bytes(it.size)}</span>
                    <span className="meta num">{it.modified ? dateTime(it.modified) : ""}</span>
                  </motion.div>
                );
              })}
            </motion.div>
          </AnimatePresence>
        </div>
        {pickedHere.length > 0 && !inheritFrom && (
          <p className="faint small" style={{ marginTop: 10 }}>{num(pickedHere.length)} selected in this folder.</p>
        )}
      </div>
    </div>
  );
}
