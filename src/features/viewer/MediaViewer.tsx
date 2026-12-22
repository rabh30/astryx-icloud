/**
 * The photo and video viewer, opened from the grid with a double-click or Enter.
 *
 * Six looks, picked in Settings › Appearance (viewerStyle). They share everything but layout:
 * the media, the video controls, the keys (← → move, Space plays, Esc closes, ↑ ↓ for the details
 * sheet, I for info) and the actions (Save to PC, or Show in folder once it's downloaded).
 * Favourites come from iCloud and can't be changed from here, so the heart only shows them.
 */
import {
  ChevronDown, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, FastForward, FolderOpen, Heart, Info, Rewind, X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { call, EngineError } from "../../lib/engine";
import { bytes, clock, num } from "../../lib/format";
import { openFolder, revealFile } from "../../lib/native";
import { thumbFor } from "../../lib/thumbs";
import type { AssetItem, ViewerStyle } from "../../lib/types";
import { useApp } from "../../store/app";
import { useAssetStatus } from "../../store/status";
import { batchFromSettings, planOptions } from "../review/plan";
import { prefetch, refreshLocal, useMedia, type MediaState } from "./useMedia";
import { MuteButton, Left, Now, PlayButton, Scrubber, useVideo, VolumeBar, type VideoCtl } from "./video";

export const VIEWER_STYLES: { id: ViewerStyle; name: string; blurb: string }[] = [
  { id: "classic", name: "Classic", blurb: "Like Photos on iPhone: black, see-through bars, a strip to jump around." },
  { id: "glass", name: "Glass", blurb: "Floats over your library, blurred behind, with glass controls." },
  { id: "sheet", name: "Details sheet", blurb: "A panel rises from the bottom with the date and one main button." },
  { id: "inspector", name: "Side inspector", blurb: "Photo on the left, details and actions always on the right." },
  { id: "immersive", name: "Immersive", blurb: "Fills the window; controls fade away until you move the mouse." },
  { id: "ambient", name: "Ambient colour", blurb: "The background glows with the photo's own colours." },
];

const SUBTYPE: Record<string, string> = {
  live: "Live Photo", panorama: "Panorama", screenshot: "Screenshot", slomo: "Slo-mo", timelapse: "Time-lapse", burst: "Burst",
};

export function MediaViewer({ index, item, count, itemAt, ensure, onIndex, onClose }: {
  index: number; item: AssetItem; count: number;
  itemAt: (i: number) => AssetItem | undefined;
  ensure: (i: number) => void;
  onIndex: (i: number) => void;
  onClose: (at: number) => void;
}) {
  const settings = useApp((s) => s.settings);
  const style: ViewerStyle = settings?.viewerStyle ?? "classic";
  const media = useMedia(item?.id);
  const status = useAssetStatus(item?.id);
  const video = item?.kind === "video";
  const ctl = useVideo(video && media.state === "ready" ? media.src : undefined, item?.duration ?? 0);
  const [info, setInfo] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [chrome, setChrome] = useState(true);
  const [note, setNote] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const noteTimer = useRef(0);
  const chromeTimer = useRef(0);

  useEffect(() => { ensure(index); }, [index]); // eslint-disable-line react-hooks/exhaustive-deps
  // Get the neighbouring photos ready, so moving along is instant. (Videos wait until opened.)
  useEffect(() => {
    for (const i of [index + 1, index - 1]) {
      const it = itemAt(i);
      if (it && it.kind === "photo") prefetch(it.id);
    }
  }, [index, item?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    root.current?.focus();
    const html = document.documentElement;
    const was = html.style.overflow;
    html.style.overflow = "hidden";
    return () => { html.style.overflow = was; void prev; };
  }, []);
  useEffect(() => () => { window.clearTimeout(noteTimer.current); window.clearTimeout(chromeTimer.current); }, []);

  const say = useCallback((text: string) => {
    setNote(text);
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(""), 2400);
  }, []);
  // Immersive: controls fade after a few seconds without the mouse moving.
  const wake = useCallback(() => {
    setChrome(true);
    window.clearTimeout(chromeTimer.current);
    chromeTimer.current = window.setTimeout(() => setChrome(false), 2600);
  }, []);
  useEffect(() => { if (style === "immersive") wake(); }, [style, index, wake]);

  const go = useCallback((d: number) => {
    // When the open item has left the list, the next one already sits at its old place.
    const gone = itemAt(index)?.id !== item.id;
    const n = gone && d > 0 ? index : index + d;
    if (n < 0 || n >= count) return;
    onIndex(n);
  }, [index, count, onIndex, itemAt, item.id]);
  const close = useCallback(() => onClose(index), [onClose, index]);

  const onPc = status.state === "done";
  // Saved while open: find out where the file went, so the button becomes "Show in folder".
  useEffect(() => {
    if (onPc && !media.local && media.state === "ready") refreshLocal(item.id);
  }, [onPc, media.local, media.state, item.id]);
  const save = useCallback(async () => {
    if (!item) return;
    if (onPc && media.local) {
      void revealFile(media.local);
      return;
    }
    if (status.state === "queued" || status.state === "downloading") {
      say("Already downloading.");
      return;
    }
    const st = useApp.getState();
    const s = st.settings;
    if (!s) return;
    try {
      const dest = s.destination || (await call<{ path: string }>("system.defaultDestination")).path;
      await call("jobs.start", {
        selection: {
          photos: { all: false, fresh: false, years: [], months: [], albums: [], assets: [item.id], hidden: false, deleted: false },
          drive: { items: [] },
          extras: { contacts: false, calendars: [], reminders: [] },
        },
        options: planOptions(s, { ...batchFromSettings(s), mode: "one" }),
        dest,
        title: item.name,
      });
      void st.refreshJobs();
      say(`Saving ${item.name} to your PC.`);
    } catch (e) {
      say((e as EngineError).message);
    }
  }, [item, onPc, media.local, status.state, say]);
  const copyName = useCallback(async () => {
    if (!item) return;
    try {
      await navigator.clipboard.writeText(item.name);
      say("File name copied.");
    } catch {
      say("Couldn't copy the file name.");
    }
  }, [item, say]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    if (style === "immersive") wake();
    const k = e.key;
    const inside = !!root.current?.contains(e.target as Node);
    // Focus somewhere behind the viewer: bring it back, and keep the key from acting on the grid.
    if (!inside && k !== "Tab") { e.preventDefault(); root.current?.focus(); }
    if (k === "Escape") { e.preventDefault(); close(); }
    else if (k === "ArrowLeft") { e.preventDefault(); go(-1); }
    else if (k === "ArrowRight") { e.preventDefault(); go(1); }
    else if (k === " " && video && !(inside && (e.target as HTMLElement).closest("button"))) { e.preventDefault(); ctl.toggle(); }
    else if (k === "ArrowUp" && style === "sheet") { e.preventDefault(); setSheet(true); }
    else if (k === "ArrowDown" && style === "sheet") { e.preventDefault(); setSheet(false); }
    else if (k.toLowerCase() === "i" && !e.ctrlKey) setInfo((v) => !v);
    else if (k.toLowerCase() === "m" && video && !e.ctrlKey) { e.preventDefault(); ctl.setMuted(!ctl.muted); }
    else if (k === "Tab") trapTab(e, root.current);
  };
  // Keys are heard window-wide while the viewer is open, wherever focus happens to be.
  const keys = useRef(onKeyDown);
  keys.current = onKeyDown;
  useEffect(() => {
    const fn = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", fn);
    return () => window.removeEventListener("keydown", fn);
  }, []);

  const v: View | null = !item ? null : {
    item, media, ctl, video: !!video, onPc, status: status.state, info, sheet, note, chrome: chrome || (video && !ctl.playing),
    first: index === 0, last: index >= count - 1 && itemAt(index)?.id === item.id, pos: `${num(index + 1)} of ${num(count)}`,
    index, itemAt, onIndex, go, close, save, copyName, setInfo, setSheet, wake,
    openLocal: () => { if (media.local) void openFolder(media.local); },
  };
  const Layout = LAYOUTS[style] ?? Classic;
  return createPortal(
    <div ref={root} className="mv" data-style={style} role="dialog" aria-modal="true"
      aria-label={v ? `${v.item.name}, ${v.pos}` : "Viewer"} tabIndex={-1}
      onPointerMove={style === "immersive" ? wake : undefined}>
      {v ? <Layout v={v} /> : <div className="mv-wait"><span className="spinner" role="status" aria-label="Loading" /></div>}
    </div>,
    document.body,
  );
}

/** Keep Tab inside the viewer. */
function trapTab(e: KeyboardEvent, root: HTMLElement | null) {
  if (!root) return;
  const items = [...root.querySelectorAll<HTMLElement>("button:not([disabled]), [tabindex='0']")].filter((x) => x.offsetParent);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  if (e.shiftKey && (document.activeElement === first || document.activeElement === root)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

interface View {
  item: AssetItem; media: MediaState; ctl: VideoCtl; video: boolean; onPc: boolean;
  status: string | null; info: boolean; sheet: boolean; note: string; chrome: boolean;
  first: boolean; last: boolean; pos: string; index: number;
  itemAt: (i: number) => AssetItem | undefined;
  onIndex: (i: number) => void; go: (d: number) => void; close: () => void;
  save: () => void; copyName: () => void; openLocal: () => void;
  setInfo: (f: (v: boolean) => boolean) => void; setSheet: (f: (v: boolean) => boolean) => void; wake: () => void;
}

// ---- shared pieces ------------------------------------------------------------
function when(item: AssetItem) {
  const d = new Date(item.created * 1000);
  return {
    weekday: d.toLocaleDateString(undefined, { weekday: "long" }),
    date: d.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }),
    short: d.toLocaleDateString(undefined, { day: "numeric", month: "long" }),
    time: d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }),
  };
}
function kindOf(item: AssetItem) {
  if (item.kind === "video") return `${SUBTYPE[item.subtype] ?? "Video"}, ${clock(item.duration)}`;
  return SUBTYPE[item.subtype] ?? "Photo";
}
function statusOf(v: View): { text: string; color: string } {
  if (v.onPc) return { text: "On this PC", color: "var(--good)" };
  if (v.status === "downloading" || v.status === "queued") return { text: "Downloading", color: "var(--accent)" };
  if (v.status === "failed") return { text: "Download failed", color: "var(--warn)" };
  return { text: "Not on this PC yet", color: "var(--mv-ink-3)" };
}
const saveLabel = (v: View) => (v.onPc && v.media.local ? "Show in folder" : "Save to PC");
const dims = (item: AssetItem) => (item.w && item.h ? `${item.w} × ${item.h}` : "Unknown");

function useThumb(id: string) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { setSrc(null); return thumbFor(id, setSrc); }, [id]);
  return src;
}

/** The photo or video, fitted inside its box, with the small preview standing in until it arrives. */
function Media({ v, radius = 0, shadow, onClick, anim = "pop" }: {
  v: View; radius?: number; shadow?: string; onClick?: () => void; anim?: "pop" | "zoom" | "rise" | "none";
}) {
  const { item, media, ctl } = v;
  const thumb = useThumb(item.id);
  const [nat, setNat] = useState<{ id: string; ar: number } | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const ar = nat?.id === item.id ? nat.ar : item.w && item.h ? item.w / item.h : 4 / 3;
  const full = media.state === "ready" ? media.src : undefined;
  return (
    <div className="mv-fit" onClick={onClick}>
      <div className="mv-media" data-anim={anim} key={item.id}
        style={{ ["--ar" as string]: ar, borderRadius: radius, boxShadow: shadow } as CSSProperties}
        role={v.video ? undefined : "img"} aria-label={v.video ? undefined : item.name}>
        {thumb && <img className="mv-thumb" src={thumb} alt="" draggable={false} />}
        {full && !v.video && (
          <img className="mv-full" src={full} alt="" draggable={false} data-on={shown === full}
            onLoad={(e) => {
              const im = e.currentTarget;
              if (im.naturalWidth) setNat({ id: item.id, ar: im.naturalWidth / im.naturalHeight });
              setShown(full);
            }} />
        )}
        {full && v.video && (
          <video ref={ctl.attach} className="mv-full" data-on src={full} playsInline preload="auto" aria-label={item.name}
            onLoadedMetadata={(e) => {
              const el = e.currentTarget;
              if (el.videoWidth) setNat({ id: item.id, ar: el.videoWidth / el.videoHeight });
            }} onClick={(e) => { if (!onClick) { e.stopPropagation(); ctl.toggle(); } }} />
        )}
        {full && !v.video && item.subtype === "live" && <LiveMotion id={item.id} />}
        {media.state === "loading" && <Loading progress={media.progress} video={v.video} />}
        {media.state === "failed" && (
          <div className="mv-failed" role="alert">
            <strong>Couldn't open this {v.video ? "video" : "photo"}</strong>
            <span>{media.error}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A Live Photo's motion, laid over the still. As on iPhone it plays once when the photo opens, and
 * again while the pointer is on the LIVE badge, while the photo is held down, or on L. Sound follows
 * the viewer's mute setting.
 */
function LiveMotion({ id }: { id: string }) {
  const motion = useMedia(`${id}#live`);
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const autoplayed = useRef(false);
  const holdTimer = useRef(0);
  const src = motion.state === "ready" ? motion.src : undefined;

  const play = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.muted = localStorage.getItem("astryx.viewer.muted") === "1";
    el.volume = Math.min(1, Math.max(0, Number(localStorage.getItem("astryx.viewer.volume") ?? "1") || 0));
    el.currentTime = 0;
    setPlaying(true);
    void el.play().catch(() => {
      // Autoplay with sound can be refused; play silently instead.
      el.muted = true;
      void el.play().catch(() => setPlaying(false));
    });
  }, []);
  const stop = useCallback(() => {
    ref.current?.pause();
    setPlaying(false);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "l" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.defaultPrevented) {
        e.preventDefault();
        play();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); window.clearTimeout(holdTimer.current); };
  }, [play]);

  return (
    <>
      {src && (
        <video ref={ref} className="mv-full mv-live" src={src} playsInline preload="auto" data-on={playing} aria-hidden
          onCanPlay={() => { if (!autoplayed.current) { autoplayed.current = true; play(); } }}
          onEnded={() => setPlaying(false)}
          onPointerDown={(e) => { if (e.button === 0) { e.stopPropagation(); holdTimer.current = window.setTimeout(play, 180); } }}
          onPointerUp={() => { window.clearTimeout(holdTimer.current); }}
          onPointerLeave={() => { window.clearTimeout(holdTimer.current); }} />
      )}
      <button type="button" className="mv-live-badge" data-playing={playing} data-state={motion.state}
        aria-label={playing ? "Playing Live Photo" : "Play Live Photo (L)"} title="Play Live Photo (L)"
        disabled={!src} onPointerEnter={() => { if (src) play(); }} onPointerLeave={stop}
        onClick={(e) => { e.stopPropagation(); if (src) play(); }}>
        <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden>
          <circle cx="10" cy="10" r="2.6" fill="currentColor" />
          <circle cx="10" cy="10" r="5.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="10" cy="10" r="8.4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="1.4 2.2" />
        </svg>
        LIVE
      </button>
    </>
  );
}

function Loading({ progress, video }: { progress?: number; video: boolean }) {
  const r = 15;
  const c = 2 * Math.PI * r;
  return (
    <div className="mv-loading" role="status" aria-label={video ? "Loading the video" : "Loading the full photo"}>
      <svg viewBox="0 0 40 40" width="40" height="40">
        <circle cx="20" cy="20" r={r} className="track" />
        {progress != null
          ? <circle cx="20" cy="20" r={r} className="fill" style={{ strokeDasharray: c, strokeDashoffset: c * (1 - progress) }} />
          : <circle cx="20" cy="20" r={r} className="spin" style={{ strokeDasharray: `${c * 0.28} ${c}` }} />}
      </svg>
    </div>
  );
}

function FavMark({ item, size = 21, style }: { item: AssetItem; size?: number; style?: CSSProperties }) {
  if (!item.fav) return null;
  return (
    <span className="mv-fav" role="img" aria-label="In Favourites" title="In Favourites" style={style}>
      <Heart size={size} fill="currentColor" strokeWidth={1.9} />
    </span>
  );
}

function Btn({ label, onClick, children, className = "mv-ib", style, disabled, pressed, expanded }: {
  label: string; onClick: () => void; children: ReactNode; className?: string; style?: CSSProperties;
  disabled?: boolean; pressed?: boolean; expanded?: boolean;
}) {
  return (
    <button type="button" className={className} style={style} aria-label={label} title={label} disabled={disabled}
      aria-pressed={pressed} aria-expanded={expanded} onClick={(e) => { e.stopPropagation(); onClick(); }}>
      {children}
    </button>
  );
}

function InfoCard({ v, className, style }: { v: View; className: string; style?: CSSProperties }) {
  const s = statusOf(v);
  return (
    <div className={className} style={style}>
      <div className="mv-info-name">{v.item.name}</div>
      <div>{kindOf(v.item)}, {bytes(v.item.size)}</div>
      <div>{dims(v.item)}</div>
      <div className="mv-info-status"><span className="mv-dot" style={{ background: s.color }} />{s.text}</div>
    </div>
  );
}

function Note({ v, className, style }: { v: View; className?: string; style?: CSSProperties }) {
  return v.note ? <div className={`mv-note ${className ?? ""}`} role="status" style={style}>{v.note}</div> : null;
}

function Details({ v }: { v: View }) {
  const s = statusOf(v);
  return (
    <div className="mv-grp">
      <div className="r"><span>File</span><span className="val">{v.item.name}</span></div>
      <div className="r"><span>Kind</span><span className="val">{kindOf(v.item)}</span></div>
      <div className="r"><span>Size</span><span className="val">{bytes(v.item.size)}</span></div>
      <div className="r"><span>Dimensions</span><span className="val">{dims(v.item)}</span></div>
      <div className="r"><span>Download</span><span className="val"><span className="mv-dot" style={{ background: s.color }} />{s.text}</span></div>
    </div>
  );
}

// ---- 1. Classic -------------------------------------------------------------------
function Classic({ v }: { v: View }) {
  const w = when(v.item);
  return (
    <>
      <div className="mv-area" style={{ top: 56, bottom: 116 }}><Media v={v} /></div>
      <div className="mv-bar" style={{ top: 0, height: 56 }} data-edge="top">
        <button type="button" className="mv-txt" onClick={v.close}><ChevronLeft size={24} strokeWidth={2.2} />Library</button>
        <div className="mv-title"><div>{w.weekday}, {w.date}</div><div className="sub">{w.time}</div></div>
        <button type="button" className="mv-txt" style={{ justifySelf: "end" }} onClick={v.save}>{saveLabel(v)}</button>
      </div>
      {v.video ? (
        <div className="mv-classic-video">
          <PlayButton ctl={v.ctl} size={22} />
          <Scrubber ctl={v.ctl} src={v.media.src} variant="frames" />
          <Now ctl={v.ctl} style={{ width: 44, textAlign: "right", color: "var(--mv-ink-2)", fontSize: 13 }} />
          <MuteButton ctl={v.ctl} />
        </div>
      ) : <Strip v={v} />}
      {v.info && <InfoCard v={v} className="mv-info mv-info-classic" />}
      <div className="mv-bar mv-toolbar" style={{ bottom: 0, height: 52 }} data-edge="bottom">
        <Btn label={saveLabel(v)} onClick={v.save} style={{ color: "var(--mv-accent)" }}>{v.onPc && v.media.local ? <FolderOpen size={23} strokeWidth={1.9} /> : <Download size={24} strokeWidth={1.9} />}</Btn>
        {v.item.fav ? <FavMark item={v.item} size={23} style={{ color: "var(--mv-accent)" }} /> : <span className="mv-ib" aria-hidden />}
        <Btn label="Info" onClick={() => v.setInfo((x) => !x)} expanded={v.info} style={{ color: "var(--mv-accent)" }}><Info size={24} strokeWidth={1.9} /></Btn>
      </div>
      <Note v={v} style={{ top: 68 }} />
    </>
  );
}

function Strip({ v }: { v: View }) {
  const span = 18;
  const from = Math.max(0, v.index - span);
  const cells: { i: number; item: AssetItem }[] = [];
  for (let i = from; i <= v.index + span; i++) {
    const it = v.itemAt(i);
    if (it) cells.push({ i, item: it });
  }
  let before = 0;
  for (const c of cells) {
    if (c.i === v.index) break;
    before += 32;
  }
  return (
    <div className="mv-strip-wrap">
      <div className="mv-strip" style={{ transform: `translateX(${-(before + 6 + 29)}px)` }}>
        {cells.map((c) => <StripThumb key={c.item.id} item={c.item} current={c.i === v.index} onPick={() => v.onIndex(c.i)} />)}
      </div>
    </div>
  );
}
function StripThumb({ item, current, onPick }: { item: AssetItem; current: boolean; onPick: () => void }) {
  const src = useThumb(item.id);
  return (
    <button type="button" className="mv-strip-cell" data-current={current} aria-label={item.name} aria-current={current || undefined}
      onClick={onPick} style={src ? { backgroundImage: `url("${src}")` } : undefined} />
  );
}

// ---- 2. Glass ---------------------------------------------------------------------
function Glass({ v }: { v: View }) {
  const w = when(v.item);
  return (
    <>
      <div className="mv-area" style={{ top: 80, bottom: v.video ? 100 : 40, left: 84, right: 84 }}
        onClick={(e) => { if (!(e.target as HTMLElement).closest(".mv-media")) v.close(); }}>
        <Media v={v} radius={18} shadow="0 30px 80px rgba(0,0,0,.5)" anim="zoom" />
      </div>
      <Btn label="Close" onClick={v.close} className="mv-ib mv-glass" style={{ left: 20, top: 20, position: "absolute" }}><X size={18} strokeWidth={2.4} /></Btn>
      <div className="mv-glass mv-pill mv-center-top">
        <div className="t">{w.weekday}, {w.date}</div><div className="sub">{w.time}, {v.pos}</div>
      </div>
      <div className="mv-glass mv-pill-group" style={{ right: 20, top: 20 }}>
        <FavMark item={v.item} style={{ color: "#FF375F", width: 44 }} />
        <Btn label="Info" onClick={() => v.setInfo((x) => !x)} expanded={v.info}><Info size={21} strokeWidth={1.9} /></Btn>
        <Btn label={saveLabel(v)} onClick={v.save}>{v.onPc && v.media.local ? <FolderOpen size={20} strokeWidth={1.9} /> : <Download size={21} strokeWidth={1.9} />}</Btn>
      </div>
      {v.info && <InfoCard v={v} className="mv-info mv-info-glass" />}
      <Btn label="Previous" onClick={() => v.go(-1)} disabled={v.first} className="mv-ib mv-glass mv-side" style={{ left: 20 }}><ChevronLeft size={20} strokeWidth={2.4} /></Btn>
      <Btn label="Next" onClick={() => v.go(1)} disabled={v.last} className="mv-ib mv-glass mv-side" style={{ right: 20 }}><ChevronRight size={20} strokeWidth={2.4} /></Btn>
      {v.video && (
        <div className="mv-glass mv-glass-bar">
          <PlayButton ctl={v.ctl} size={18} color="var(--mv-fill-ink)" style={{ background: "var(--mv-fill)" }} />
          <Now ctl={v.ctl} style={{ width: 44, textAlign: "right" }} />
          <Scrubber ctl={v.ctl} src={v.media.src} rail="var(--mv-rail)" fill="var(--mv-ink)" height={5} />
          <Left ctl={v.ctl} style={{ width: 48, color: "var(--mv-ink-2)" }} />
          <MuteButton ctl={v.ctl} />
        </div>
      )}
      <Note v={v} className="mv-note-glass" style={{ top: 80 }} />
    </>
  );
}

// ---- 3. Details sheet -----------------------------------------------------------------
function Sheet({ v }: { v: View }) {
  const w = when(v.item);
  const h = v.sheet ? 364 : 136;
  return (
    <>
      <div className="mv-area mv-ease" style={{ top: 64, bottom: h + 16, left: 40, right: 40 }}><Media v={v} radius={10} /></div>
      <Btn label="Close" onClick={v.close} className="mv-ib mv-chip" style={{ left: 18, top: 18, position: "absolute" }}><X size={16} strokeWidth={2.6} /></Btn>
      <FavMark item={v.item} size={19} style={{ position: "absolute", right: 18, top: 18, color: "#FF375F", width: 40, height: 40 }} />
      <Btn label="Previous" onClick={() => v.go(-1)} disabled={v.first} className="mv-ib mv-chip mv-side" style={{ left: 18, marginTop: -(h / 2) }}><ChevronLeft size={20} strokeWidth={2.4} /></Btn>
      <Btn label="Next" onClick={() => v.go(1)} disabled={v.last} className="mv-ib mv-chip mv-side" style={{ right: 18, marginTop: -(h / 2) }}><ChevronRight size={20} strokeWidth={2.4} /></Btn>
      <div className="mv-sheet mv-ease" style={{ height: h }}>
        <button type="button" className="mv-grabber" aria-label={v.sheet ? "Hide details" : "Show details"} aria-expanded={v.sheet}
          onClick={() => v.setSheet((x) => !x)}><span /></button>
        <div className="mv-sheet-head">
          <div><div className="big">{w.weekday}</div><div className="sub">{w.date} at {w.time}</div></div>
          <button type="button" className="mv-blue-pill" onClick={v.save}>{saveLabel(v)}</button>
        </div>
        {v.video ? (
          <div className="mv-row">
            <PlayButton ctl={v.ctl} size={15} style={{ width: 36, height: 36, background: "var(--mv-group)" }} />
            <Now ctl={v.ctl} style={{ width: 40, textAlign: "right", color: "var(--mv-ink-2)" }} />
            <Scrubber ctl={v.ctl} src={v.media.src} rail="var(--mv-rail)" fill="var(--mv-fill)" height={4} knob />
            <Left ctl={v.ctl} style={{ width: 44, color: "var(--mv-ink-2)" }} />
            <MuteButton ctl={v.ctl} size={20} style={{ width: 36, height: 36 }} />
          </div>
        ) : (
          <div className="mv-row mv-sheet-file">
            <span>{v.item.name}, {bytes(v.item.size)}</span>
            <button type="button" className="mv-link" onClick={() => v.setSheet((x) => !x)}>{v.sheet ? "Less" : "Details"}</button>
          </div>
        )}
        <div style={{ marginTop: 14 }}><Details v={v} /></div>
      </div>
      <Note v={v} style={{ top: 22 }} />
    </>
  );
}

// ---- 4. Side inspector -----------------------------------------------------------------
function Inspector({ v }: { v: View }) {
  const w = when(v.item);
  const s = statusOf(v);
  return (
    <>
      <div className="mv-insp-main">
        <div className="mv-insp-top">
          <button type="button" className="mv-txt" onClick={v.close}><ChevronLeft size={24} strokeWidth={2.2} />Library</button>
          <div className="mv-time" style={{ fontSize: 13, color: "var(--mv-ink-2)" }}>{v.pos}</div>
          <div style={{ display: "flex" }}>
            <Btn label="Previous" onClick={() => v.go(-1)} disabled={v.first} style={{ color: "var(--mv-accent)" }}><ChevronLeft size={22} strokeWidth={2.2} /></Btn>
            <Btn label="Next" onClick={() => v.go(1)} disabled={v.last} style={{ color: "var(--mv-accent)" }}><ChevronRight size={22} strokeWidth={2.2} /></Btn>
          </div>
        </div>
        <div className="mv-area" style={{ top: 52, bottom: v.video ? 72 : 24, left: 24, right: 24 }}><Media v={v} radius={6} /></div>
        {v.video && (
          <div className="mv-insp-video">
            <PlayButton ctl={v.ctl} size={22} />
            <Now ctl={v.ctl} style={{ width: 40, textAlign: "right", color: "var(--mv-ink-2)" }} />
            <Scrubber ctl={v.ctl} src={v.media.src} rail="var(--mv-rail)" fill="var(--mv-fill)" height={4} knob />
            <Left ctl={v.ctl} style={{ width: 44, color: "var(--mv-ink-2)" }} />
            <MuteButton ctl={v.ctl} size={20} />
          </div>
        )}
      </div>
      <aside className="mv-insp-side" aria-label="Details">
        <div className="mv-insp-name">{v.item.name}</div>
        <div className="sub">{w.weekday}, {w.date} at {w.time}</div>
        <div className="mv-cap">Details</div>
        <div className="mv-grp">
          <div className="r"><span>Kind</span><span className="val">{kindOf(v.item)}</span></div>
          <div className="r"><span>Size</span><span className="val">{bytes(v.item.size)}</span></div>
          <div className="r"><span>Dimensions</span><span className="val">{dims(v.item)}</span></div>
          {v.item.fav && <div className="r"><span>Favourite</span><span className="val"><Heart size={15} fill="#FF375F" color="#FF375F" />Yes</span></div>}
        </div>
        <div className="mv-cap">On this PC</div>
        <div className="mv-grp"><div className="r" style={{ justifyContent: "flex-start", gap: 10 }}><span className="mv-dot" style={{ background: s.color, width: 9, height: 9 }} />{v.onPc ? "Downloaded" : s.text}</div></div>
        <div className="mv-grp mv-acts" style={{ marginTop: 20 }}>
          <button type="button" className="mv-act" onClick={v.save}>{v.onPc && v.media.local ? <FolderOpen size={20} strokeWidth={1.9} /> : <Download size={20} strokeWidth={1.9} />}{saveLabel(v)}</button>
          {v.onPc && v.media.local && <button type="button" className="mv-act" onClick={v.openLocal}><ExternalLink size={20} strokeWidth={1.9} />Open in default app</button>}
          <button type="button" className="mv-act" onClick={v.copyName}><Copy size={20} strokeWidth={1.9} />Copy file name</button>
        </div>
        {v.note && <div role="status" className="mv-insp-note">{v.note}</div>}
      </aside>
    </>
  );
}

// ---- 5. Immersive ------------------------------------------------------------------
function Immersive({ v }: { v: View }) {
  const w = when(v.item);
  const on = v.chrome;
  return (
    <>
      <div className="mv-area" style={{ inset: 0, cursor: on ? "default" : "none" }}
        onClick={() => (v.video ? v.ctl.toggle() : v.wake())}>
        <Media v={v} onClick={undefined} />
      </div>
      <div className="mv-chrome" data-on={on}>
        <Btn label="Close" onClick={v.close} className="mv-ib mv-dark" style={{ position: "absolute", left: 20, top: 20 }}><X size={18} strokeWidth={2.4} /></Btn>
        <div className="mv-dark mv-tag" style={{ top: 26 }}>{w.date}, {w.time}</div>
        <div style={{ position: "absolute", right: 20, top: 20, display: "flex", gap: 10 }}>
          {v.item.fav && <FavMark item={v.item} size={20} style={{ color: "#FF375F", width: 44, height: 44, borderRadius: 22 }} />}
          <Btn label={saveLabel(v)} onClick={v.save} className="mv-ib mv-dark">{v.onPc && v.media.local ? <FolderOpen size={19} strokeWidth={2} /> : <Download size={20} strokeWidth={2} />}</Btn>
        </div>
        <Btn label="Previous" onClick={() => v.go(-1)} disabled={v.first} className="mv-ib mv-dark mv-side" style={{ left: 20 }}><ChevronLeft size={20} strokeWidth={2.4} /></Btn>
        <Btn label="Next" onClick={() => v.go(1)} disabled={v.last} className="mv-ib mv-dark mv-side" style={{ right: 20 }}><ChevronRight size={20} strokeWidth={2.4} /></Btn>
        {v.video ? (
          <>
            {!v.ctl.playing && v.media.state === "ready" && (
              <PlayButton ctl={v.ctl} size={32} color="#fff" className="mv-ib mv-bigplay" />
            )}
            <div className="mv-dark mv-imm-bar">
              <PlayButton ctl={v.ctl} size={20} color="#fff" style={{ width: 40, height: 40 }} />
              <Now ctl={v.ctl} style={{ width: 40, textAlign: "right" }} />
              <Scrubber ctl={v.ctl} src={v.media.src} rail="rgba(255,255,255,.3)" fill="#fff" height={3} />
              <Left ctl={v.ctl} style={{ width: 44, color: "rgba(255,255,255,.8)" }} />
              <MuteButton ctl={v.ctl} size={20} style={{ width: 40, height: 40 }} />
            </div>
          </>
        ) : <div className="mv-dark mv-tag" style={{ bottom: 26 }}>{v.pos}</div>}
      </div>
      <Note v={v} className="mv-note-dark" style={{ top: 76 }} />
    </>
  );
}

// ---- 6. Ambient colour ----------------------------------------------------------------
function Ambient({ v }: { v: View }) {
  const w = when(v.item);
  const thumb = useThumb(v.item.id);
  return (
    <>
      <div className="mv-glow" aria-hidden style={thumb ? { backgroundImage: `url("${thumb}")` } : undefined} />
      <div className="mv-glow-dim" aria-hidden />
      <Btn label="Close" onClick={v.close} className="mv-ib mv-frost" style={{ position: "absolute", left: 20, top: 20 }}><ChevronDown size={20} strokeWidth={2.4} /></Btn>
      <div style={{ position: "absolute", right: 20, top: 20, display: "flex", gap: 10, zIndex: 2 }}>
        {v.item.fav && <FavMark item={v.item} size={20} style={{ color: "#FF375F", width: 44, height: 44 }} />}
        <Btn label="Info" onClick={() => v.setInfo((x) => !x)} expanded={v.info} className="mv-ib mv-frost"><Info size={20} strokeWidth={1.9} /></Btn>
      </div>
      <div className="mv-amb">
        <div className="mv-amb-media"><Media v={v} radius={16} shadow="0 24px 70px rgba(0,0,0,.55)" anim="rise" /></div>
        <div className="mv-amb-title">
          <div className="big">{w.weekday}, {w.short}</div>
          <div className="sub">{v.item.name}, {w.time}</div>
        </div>
        {v.video && (
          <div className="mv-amb-progress">
            <Scrubber ctl={v.ctl} src={v.media.src} rail="rgba(255,255,255,.26)" fill="rgba(255,255,255,.92)" height={7} />
            <div className="times"><Now ctl={v.ctl} /><Left ctl={v.ctl} /></div>
          </div>
        )}
        <div className="mv-amb-controls">
          <Btn label="Previous" onClick={() => v.go(-1)} disabled={v.first} style={{ width: 52, height: 52 }}><Rewind size={30} fill="currentColor" strokeWidth={0} /></Btn>
          {v.video
            ? <PlayButton ctl={v.ctl} size={44} color="#fff" style={{ width: 64, height: 64 }} />
            : <button type="button" className="mv-white-pill" onClick={v.save}>{saveLabel(v)}</button>}
          <Btn label="Next" onClick={() => v.go(1)} disabled={v.last} style={{ width: 52, height: 52 }}><FastForward size={30} fill="currentColor" strokeWidth={0} /></Btn>
        </div>
        {v.video && <VolumeBar ctl={v.ctl} />}
      </div>
      {v.info && <InfoCard v={v} className="mv-info mv-info-amb" />}
      <Note v={v} className="mv-note-frost" style={{ top: 26 }} />
    </>
  );
}

const LAYOUTS: Record<ViewerStyle, (p: { v: View }) => ReactNode> = {
  classic: Classic, glass: Glass, sheet: Sheet, inspector: Inspector, immersive: Immersive, ambient: Ambient,
};
