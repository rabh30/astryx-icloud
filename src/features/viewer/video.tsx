/**
 * Video playback for the viewer: a small controller around the <video> element, play and mute
 * buttons, and the progress bar. Hovering the bar shows a preview of that moment above the pointer
 * (taken from a second, hidden copy of the video, so the one playing isn't disturbed). The Classic
 * style's bar is a strip of frames from the clip, as on iPhone.
 */
import { Pause, Play, Volume1, Volume2, VolumeX } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { clock } from "../../lib/format";

// Sound settings carry over from one video to the next, and between sessions.
let mutedPref = localStorage.getItem("astryx.viewer.muted") === "1";
let volumePref = Math.min(1, Math.max(0, Number(localStorage.getItem("astryx.viewer.volume") ?? "1") || 0));
function remember() {
  localStorage.setItem("astryx.viewer.muted", mutedPref ? "1" : "0");
  localStorage.setItem("astryx.viewer.volume", String(volumePref));
}

export interface VideoCtl {
  attach: (el: HTMLVideoElement | null) => void;
  playing: boolean;
  time: number;
  duration: number;
  muted: boolean;
  /** 0 to 1, kept even while muted. */
  volume: number;
  toggle: () => void;
  seek: (t: number) => void;
  skip: (d: number) => void;
  setMuted: (m: boolean) => void;
  setVolume: (v: number) => void;
}

export function useVideo(src: string | undefined, knownDuration: number): VideoCtl {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(knownDuration);
  const [muted, setMutedState] = useState(mutedPref);
  const [volume, setVolumeState] = useState(volumePref);

  useEffect(() => {
    setTime(0);
    setPlaying(false);
    setDuration(knownDuration);
  }, [src, knownDuration]);

  useEffect(() => {
    if (!el) return;
    el.muted = mutedPref;
    el.volume = volumePref;
    let raf = 0;
    const tick = () => {
      setTime(el.currentTime);
      if (!el.paused) raf = requestAnimationFrame(tick);
    };
    const onPlay = () => { setPlaying(true); cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); };
    const onPause = () => { setPlaying(false); setTime(el.currentTime); };
    const onMeta = () => { if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration); };
    const onSeeked = () => setTime(el.currentTime);
    const onVolume = () => { setMutedState(el.muted); setVolumeState(el.volume); };
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onPause);
    el.addEventListener("loadedmetadata", onMeta);
    el.addEventListener("seeked", onSeeked);
    el.addEventListener("volumechange", onVolume);
    onMeta();
    // Opened videos start playing, as on iPhone.
    void el.play().catch(() => {});
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onPause);
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("seeked", onSeeked);
      el.removeEventListener("volumechange", onVolume);
    };
  }, [el]);

  const toggle = useCallback(() => {
    if (!el) return;
    if (el.paused) {
      if (el.ended) el.currentTime = 0;
      void el.play().catch(() => {});
    } else el.pause();
  }, [el]);
  const seek = useCallback((t: number) => {
    if (!el) return;
    const d = Number.isFinite(el.duration) ? el.duration : duration;
    el.currentTime = Math.max(0, Math.min(d || 0, t));
    setTime(el.currentTime);
  }, [el, duration]);
  const skip = useCallback((d: number) => el && seek(el.currentTime + d), [el, seek]);
  const setMuted = useCallback((m: boolean) => {
    mutedPref = m;
    // Unmuting at zero volume would stay silent; bring it back to a usable level.
    if (!m && volumePref === 0) { volumePref = 0.5; if (el) el.volume = 0.5; setVolumeState(0.5); }
    remember();
    setMutedState(m);
    if (el) el.muted = m;
  }, [el]);
  const setVolume = useCallback((v: number) => {
    const next = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    volumePref = next;
    mutedPref = next === 0;
    remember();
    setVolumeState(next);
    setMutedState(mutedPref);
    if (el) { el.volume = next; el.muted = mutedPref; }
  }, [el]);

  return { attach: setEl, playing, time, duration, muted, volume, toggle, seek, skip, setMuted, setVolume };
}

// ---- buttons -----------------------------------------------------------------
export function PlayButton({ ctl, size = 22, className = "mv-ib", style, color }: {
  ctl: VideoCtl; size?: number; className?: string; style?: CSSProperties; color?: string;
}) {
  const Icon = ctl.playing ? Pause : Play;
  return (
    <button type="button" className={className} style={style} aria-label={ctl.playing ? "Pause" : "Play"} onClick={ctl.toggle}>
      <Icon size={size} fill={color ?? "currentColor"} strokeWidth={0} color={color} style={ctl.playing ? undefined : { marginLeft: size * 0.1 }} />
    </button>
  );
}

function speakerIcon(ctl: VideoCtl) {
  if (ctl.muted || ctl.volume === 0) return VolumeX;
  return ctl.volume < 0.5 ? Volume1 : Volume2;
}

/** A level from 0 to 1 that can be dragged, clicked or moved with the arrow keys. */
function LevelSlider({ ctl, className }: { ctl: VideoCtl; className: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const level = ctl.muted ? 0 : ctl.volume;
  const set = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    ctl.setVolume((clientX - r.left) / r.width);
  };
  return (
    <div ref={ref} className={className} role="slider" tabIndex={0} aria-label="Volume"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)} aria-valuetext={`${Math.round(level * 100)}%`}
      onPointerDown={(e) => { if (e.button !== 0) return; e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); set(e.clientX); }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) set(e.clientX); }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -0.05, ArrowDown: -0.05, ArrowRight: 0.05, ArrowUp: 0.05 }[e.key];
        if (step != null) { e.preventDefault(); e.stopPropagation(); ctl.setVolume(level + step); }
        if (e.key === "Home") { e.preventDefault(); e.stopPropagation(); ctl.setVolume(0); }
        if (e.key === "End") { e.preventDefault(); e.stopPropagation(); ctl.setVolume(1); }
      }}>
      <span className="mv-lvl-rail" />
      <span className="mv-lvl-fill" style={{ width: `${level * 100}%` }} />
      <span className="mv-lvl-knob" style={{ left: `${level * 100}%` }} />
    </div>
  );
}

/** Speaker button (mute) with a volume slider that slides out on hover or focus, as on YouTube. */
export function MuteButton({ ctl, size = 21, className = "mv-ib", style }: { ctl: VideoCtl; size?: number; className?: string; style?: CSSProperties }) {
  const Icon = speakerIcon(ctl);
  return (
    <div className="mv-vol">
      <LevelSlider ctl={ctl} className="mv-lvl" />
      <button type="button" className={className} style={style} aria-label={ctl.muted ? "Unmute (M)" : "Mute (M)"} title={ctl.muted ? "Unmute (M)" : "Mute (M)"}
        aria-pressed={ctl.muted} onClick={(e) => { e.stopPropagation(); ctl.setMuted(!ctl.muted); }}>
        <Icon size={size} strokeWidth={1.9} />
      </button>
    </div>
  );
}

/** Apple Music-style volume bar: quiet speaker, a full-width slider, loud speaker. */
export function VolumeBar({ ctl }: { ctl: VideoCtl }) {
  return (
    <div className="mv-volbar">
      <button type="button" className="mv-ib mv-volbar-btn" aria-label={ctl.muted ? "Unmute (M)" : "Mute (M)"} title={ctl.muted ? "Unmute (M)" : "Mute (M)"}
        aria-pressed={ctl.muted} onClick={(e) => { e.stopPropagation(); ctl.setMuted(!ctl.muted); }}>
        {ctl.muted || ctl.volume === 0 ? <VolumeX size={17} strokeWidth={2} /> : <Volume1 size={17} strokeWidth={2} />}
      </button>
      <LevelSlider ctl={ctl} className="mv-lvl mv-lvl-wide" />
      <button type="button" className="mv-ib mv-volbar-btn" aria-label="Full volume" title="Full volume" onClick={(e) => { e.stopPropagation(); ctl.setVolume(1); }}>
        <Volume2 size={17} strokeWidth={2} />
      </button>
    </div>
  );
}

export function Now({ ctl, className = "mv-time", style }: { ctl: VideoCtl; className?: string; style?: CSSProperties }) {
  return <span className={className} style={style}>{clock(ctl.time)}</span>;
}
export function Left({ ctl, className = "mv-time", style }: { ctl: VideoCtl; className?: string; style?: CSSProperties }) {
  return <span className={className} style={style}>-{clock(Math.max(0, ctl.duration - ctl.time))}</span>;
}

// ---- frames from a hidden copy of the video ------------------------------------
/** A muted, never-shown copy of the video, used to grab frames without touching playback. */
function useShadowVideo(src: string | undefined) {
  const [v, setV] = useState<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (!src) return;
    const el = document.createElement("video");
    el.muted = true;
    el.preload = "auto";
    el.playsInline = true;
    el.src = src;
    setV(el);
    return () => {
      el.removeAttribute("src");
      el.load();
      setV(null);
    };
  }, [src]);
  return v;
}

function whenReady(v: HTMLVideoElement): Promise<void> {
  if (v.readyState >= 1) return Promise.resolve();
  return new Promise((res) => v.addEventListener("loadedmetadata", () => res(), { once: true }));
}

function seekTo(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((res) => {
    const done = () => { v.removeEventListener("seeked", done); res(); };
    v.addEventListener("seeked", done);
    v.currentTime = t;
    window.setTimeout(done, 1500);
  });
}

/** Draw the frame with "cover" cropping, so it fills the canvas whatever the clip's shape. */
function drawCover(ctx: CanvasRenderingContext2D, v: HTMLVideoElement, w: number, h: number) {
  const vw = v.videoWidth || w;
  const vh = v.videoHeight || h;
  const s = Math.max(w / vw, h / vh);
  const dw = vw * s;
  const dh = vh * s;
  try { ctx.drawImage(v, (w - dw) / 2, (h - dh) / 2, dw, dh); } catch { /* not decodable yet */ }
}

/** Frames along the clip, for Classic's strip. */
function FrameStrip({ src, n = 12 }: { src?: string; n?: number }) {
  const v = useShadowVideo(src);
  const refs = useRef<(HTMLCanvasElement | null)[]>([]);
  useEffect(() => {
    if (!v) return;
    let live = true;
    (async () => {
      await whenReady(v);
      const d = v.duration || 0;
      for (let k = 0; k < n && live; k++) {
        await seekTo(v, Math.min(d - 0.05, (d * (k + 0.5)) / n));
        const c = refs.current[k];
        const ctx = c?.getContext("2d");
        if (live && c && ctx) drawCover(ctx, v, c.width, c.height);
      }
    })();
    return () => { live = false; };
  }, [v, n]);
  return (
    <div className="mv-frames" aria-hidden>
      {Array.from({ length: n }, (_, k) => <canvas key={k} width={72} height={44} ref={(c) => { refs.current[k] = c; }} />)}
    </div>
  );
}

// ---- the progress bar ---------------------------------------------------------
export function Scrubber({ ctl, src, variant = "line", rail, fill, height = 4, knob = false, className = "" }: {
  ctl: VideoCtl; src?: string;
  variant?: "line" | "frames";
  rail?: string; fill?: string; height?: number; knob?: boolean; className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const shadow = useShadowVideo(src);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const [ar, setAr] = useState(16 / 9);
  const dragging = useRef(false);
  const busy = useRef(false);
  const want = useRef<number | null>(null);
  const pct = ctl.duration ? Math.min(100, (ctl.time / ctl.duration) * 100) : 0;

  // Seek the hidden copy to wherever the pointer is, dropping the in-between spots when it moves fast.
  const preview = useCallback(async (t: number) => {
    want.current = t;
    if (!shadow || busy.current) return;
    busy.current = true;
    try {
      await whenReady(shadow);
      if (shadow.videoWidth) setAr(shadow.videoWidth / shadow.videoHeight);
      while (want.current != null) {
        const next = want.current;
        want.current = null;
        await seekTo(shadow, next);
        const c = canvas.current;
        const ctx = c?.getContext("2d");
        if (c && ctx) drawCover(ctx, shadow, c.width, c.height);
      }
    } finally {
      busy.current = false;
    }
  }, [shadow]);

  const at = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, clientX - r.left));
    return { x, t: ctl.duration ? (x / r.width) * ctl.duration : 0, w: r.width };
  };
  const onMove = (e: React.PointerEvent) => {
    const p = at(e.clientX);
    setHover({ x: p.x, t: p.t });
    void preview(p.t);
    if (dragging.current) ctl.seek(p.t);
  };

  const w = ref.current?.clientWidth ?? 0;
  // Same height for every video (what a 9:16 portrait clip gets at 84 px wide); landscape clips grow wider.
  const bubbleH = 150;
  const bubbleW = Math.round(bubbleH * ar);
  const left = hover ? Math.max(bubbleW / 2, Math.min(w - bubbleW / 2, hover.x)) : 0;
  return (
    <div
      ref={ref}
      className={`mv-scrub ${className}`}
      data-variant={variant}
      role="slider"
      tabIndex={0}
      aria-label="Playback position"
      aria-valuemin={0}
      aria-valuemax={Math.round(ctl.duration)}
      aria-valuenow={Math.round(ctl.time)}
      aria-valuetext={`${clock(ctl.time)} of ${clock(ctl.duration)}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        dragging.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        ctl.seek(at(e.clientX).t);
      }}
      onPointerMove={onMove}
      onPointerUp={() => { dragging.current = false; }}
      onPointerLeave={() => { if (!dragging.current) setHover(null); }}
      onLostPointerCapture={() => { dragging.current = false; setHover(null); }}
      onKeyDown={(e) => {
        const step = { ArrowLeft: -5, ArrowRight: 5, ArrowDown: -5, ArrowUp: 5 }[e.key];
        if (step) { e.preventDefault(); e.stopPropagation(); ctl.skip(step); }
        if (e.key === "Home") { e.preventDefault(); e.stopPropagation(); ctl.seek(0); }
        if (e.key === "End") { e.preventDefault(); e.stopPropagation(); ctl.seek(ctl.duration); }
      }}
    >
      {variant === "frames" ? (
        <>
          <FrameStrip src={src} />
          <div className="mv-head" style={{ left: `${pct}%` }} />
        </>
      ) : (
        <>
          <div className="mv-rail" style={{ height, borderRadius: height, background: rail }} />
          <div className="mv-fill" style={{ height, borderRadius: height, background: fill, width: `${pct}%` }} />
          {knob && <div className="mv-knob" style={{ left: `${pct}%` }} />}
        </>
      )}
      <div className="mv-peek" data-on={hover != null} style={{ left }} aria-hidden>
        <canvas ref={canvas} width={bubbleW * 2} height={bubbleH * 2} style={{ width: bubbleW, height: bubbleH }} />
        <span>{hover ? clock(hover.t) : ""}</span>
      </div>
    </div>
  );
}
