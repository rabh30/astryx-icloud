/**
 * What the Overview shows while Astryx reads the library: eight styles, picked in
 * Settings › Appearance. They only use what the app knows while reading: how many items
 * have been read, the total, and the per-year and per-kind counts, which refresh every
 * few seconds (see connectEngine).
 *
 * On a first read those counts grow for real. On a later "Check again" they're already
 * complete, so the animation fills them in step with the read instead.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { num } from "../../lib/format";
import type { LibrarySummary, ReadingStyle, SyncState } from "../../lib/types";
import { useApp } from "../../store/app";

export const READING_STYLES: { id: ReadingStyle; name: string; blurb: string }[] = [
  { id: "years", name: "Years rising", blurb: "A bar per year grows as its photos are found." },
  { id: "ring", name: "Sorting ring", blurb: "A ring fills, split into photos, Live Photos, videos and screenshots." },
  { id: "rain", name: "Cloud rain", blurb: "Photo tiles drop out of a cloud and fill a grid." },
  { id: "mosaic", name: "Mosaic wave", blurb: "A grid of tiles lights up in a wave as reading moves on." },
  { id: "orbit", name: "Orbit", blurb: "Your photos circle the Astryx icon and get pulled in." },
  { id: "scan", name: "Contact sheet", blurb: "Thumbnails slide under a scan line and turn to colour." },
  { id: "quiet", name: "Quiet counter", blurb: "A big number, a bar and the time left. Nothing else moves." },
  { id: "stacks", name: "Year stacks", blurb: "Photo cards fly in and land on a stack for each year." },
  { id: "off", name: "Just the line", blurb: "Only the reading line under the greeting." },
];

const KIND_HEX = ["", "#c084fc", "#f472b6", "#22d3ee"]; // the first is the theme's accent
const PHOTO = [["#f6d365", "#fda085"], ["#84fab0", "#8fd3f4"], ["#a18cd1", "#fbc2eb"], ["#5ee7df", "#b490ca"],
  ["#30cfd0", "#4a3a8a"], ["#fbc2eb", "#a6c1ee"], ["#43e97b", "#38f9d7"], ["#fa709a", "#fee140"],
  ["#667eea", "#764ba2"], ["#89f7fe", "#66a6ff"], ["#c79081", "#dfa579"], ["#2c3e50", "#4ca1af"]];

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const rnd = (i: number, k = 0) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeBack = (t: number) => 1 + 2.7 * Math.pow(t - 1, 3) + 1.7 * Math.pow(t - 1, 2);

// ---- data ----------------------------------------------------------------

export interface ReadingData {
  done: number;
  total: number;
  /** 0..1, 1 once the photo list is read (albums come after). */
  p: number;
  albums: boolean;
  /** The counts were already there before this read started. */
  recheck: boolean;
  /** Newest first. `read` is what to show now; `full` what the year holds. */
  years: { year: number; read: number; full: number }[];
  current: number | null;
  kinds: { name: string; count: number }[];
  secondsLeft: number | null;
}

function shape(sync: SyncState | null, summary: LibrarySummary | null, recheck: boolean, rate: number | null): ReadingData {
  const done = sync?.done ?? 0;
  const total = Math.max(1, sync?.total ?? 0, done);
  const albums = sync?.phase === "albums";
  const p = albums ? 1 : clamp(done / total);
  const ys = (summary?.years ?? []).map((y) => ({ year: y.year, full: y.count }));
  let left = p * ys.reduce((a, y) => a + y.full, 0);
  let current: number | null = null;
  const years = ys.map((y) => {
    if (!recheck) return { ...y, read: y.full };
    const read = clamp(left, 0, y.full);
    left -= y.full;
    if (current === null && read < y.full) current = y.year;
    return { ...y, read };
  });
  const f = recheck ? p : 1;
  const live = summary?.live ?? 0, shots = summary?.screenshots ?? 0;
  const kinds = [
    { name: "Photos", count: Math.max(0, (summary?.photos ?? 0) - live - shots) * f },
    { name: "Live Photos", count: live * f },
    { name: "Videos", count: (summary?.videos ?? 0) * f },
    { name: "Screenshots", count: shots * f },
  ];
  const secondsLeft = rate && rate > 0 && !albums ? (total - done) / rate : null;
  return { done, total, p, albums, recheck, years, current: p < 1 ? current : null, kinds, secondsLeft };
}

function useReadingData(): ReadingData {
  const sync = useApp((s) => s.sync);
  const summary = useApp((s) => s.summary);
  // Whether the library was already indexed when this read began decides how counts grow.
  const [recheck, setRecheck] = useState<boolean | null>(null);
  useEffect(() => {
    if (recheck === null && (sync?.total ?? 0) > 0) setRecheck((summary?.count ?? 0) >= (sync?.total ?? 0) * 0.5);
  }, [recheck, sync?.total, summary?.count]);
  const first = useRef<{ t: number; done: number } | null>(null);
  if (first.current === null && (sync?.done ?? 0) > 0) first.current = { t: Date.now(), done: sync!.done };
  const rate = first.current && sync ? (sync.done - first.current.done) / Math.max(1, (Date.now() - first.current.t) / 1000) : null;
  return useMemo(() => shape(sync, summary, recheck ?? false, rate), [sync, summary, recheck, rate]);
}

/** Made-up numbers that loop, for the preview in Settings. */
function useDemoData(): ReadingData {
  const summary = useApp((s) => s.summary);
  const [t, setT] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const id = window.setInterval(() => setT(((performance.now() - start) % 14000) / 12000), 250);
    return () => window.clearInterval(id);
  }, []);
  return useMemo(() => {
    const total = summary?.count || 27757;
    const p = clamp(t);
    const fake: LibrarySummary | null = summary?.count ? summary : {
      count: total, bytes: 0, photos: 22400, videos: 2900, live: 3900, screenshots: 1400,
      years: [2026, 2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018].map((year, i) => ({
        year, count: [2400, 4100, 3600, 3900, 2800, 3300, 2500, 1900, 2200][i], bytes: 0, videos: 0, months: [], covers: [],
      })),
      hidden: { count: 0, bytes: 0 }, deleted: { count: 0, bytes: 0 }, lastSync: null,
      sync: { running: true, phase: "library", done: 0, total, error: null },
      fresh: { count: 0, bytes: 0, lastDownload: null, everDownloaded: false },
    };
    const sync: SyncState = { running: true, phase: t >= 1 ? "albums" : "library", done: Math.round(p * total), total, error: null };
    return shape(sync, fake, true, total / 12);
  }, [t, summary]);
}

function useMotionOk(): boolean {
  const motion = useApp((s) => s.settings?.motion);
  const [sys, setSys] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setSys(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return motion !== "reduced" && !sys;
}

// ---- canvas plumbing ---------------------------------------------------------

interface Palette { accent: string; text: string; text2: string; text3: string; line: string; font: string; kinds: string[] }

function palette(el: Element): Palette {
  const cs = getComputedStyle(el);
  const v = (n: string, d: string) => cs.getPropertyValue(n).trim() || d;
  const accent = v("--accent", "#8b93ff");
  return {
    accent, text: v("--text", "#f3f4ff"), text2: v("--text-2", "#c5c8ea"), text3: v("--text-3", "#9599c4"),
    line: v("--line", "rgba(127,127,127,.15)"), font: cs.fontFamily || "system-ui",
    kinds: [accent, ...KIND_HEX.slice(1)],
  };
}

type Draw = (ctx: CanvasRenderingContext2D, w: number, h: number, now: number, p: number, pal: Palette) => void;

/** Runs `draw` every frame with a smoothed progress, so 0.3 s progress events look continuous. */
function Canvas({ data, draw, label }: { data: ReadingData; draw: Draw; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ data, draw });
  live.current = { data, draw };
  const moving = useMotionOk();
  useEffect(() => {
    let raf = 0, p = live.current.data.p, last = performance.now(), pal: Palette | null = null, palAt = 0;
    const tick = (now: number) => {
      const c = ref.current;
      if (c) {
        const r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1;
        const W = Math.round(r.width * d), H = Math.round(r.height * d);
        if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
        if (!pal || now - palAt > 1000) { pal = palette(c); palAt = now; } // follows theme changes
        const target = live.current.data.p;
        p = target < p - 0.2 ? target : p + (target - p) * clamp((now - last) / 300);
        const ctx = c.getContext("2d");
        if (ctx && r.width > 0) {
          ctx.setTransform(d, 0, 0, d, 0, 0);
          ctx.clearRect(0, 0, r.width, r.height);
          live.current.draw(ctx, r.width, r.height, now, moving ? p : target, pal);
        }
      }
      last = now;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [moving]);
  return <canvas ref={ref} className="rd-canvas" role="img" aria-label={label} />;
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}
function photo(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, i: number, r = 4, alpha = 1) {
  const [a, b] = PHOTO[Math.floor(rnd(i, 9) * PHOTO.length)];
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, a);
  g.addColorStop(1, b);
  ctx.globalAlpha = alpha * 0.9;
  ctx.fillStyle = g;
  rr(ctx, x, y, w, h, r);
  ctx.fill();
  ctx.globalAlpha = 1;
}
function faint(ctx: CanvasRenderingContext2D, pal: Palette, x: number, y: number, w: number, h: number, r = 4) {
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = pal.line;
  rr(ctx, x, y, w, h, r);
  ctx.fill();
  ctx.globalAlpha = 1;
}
const label = (d: ReadingData) => d.albums ? "Reading albums" : `Read ${num(d.done)} of ${num(d.total)} items`;

// ---- 1 Cloud rain ------------------------------------------------------------

function Rain({ data }: { data: ReadingData }) {
  const st = useRef({ spawned: 0, arrived: [] as boolean[], parts: [] as { i: number; born: number; jx: number }[], n: 0 });
  const draw: Draw = (ctx, w, h, now, p, pal) => {
    const s = 17, g = 5, cols = Math.max(4, Math.floor((w - 48) / (s + g))), rows = Math.max(2, Math.min(5, Math.floor((h - 90) / (s + g))));
    const N = cols * rows, S = st.current;
    if (S.n !== N) { S.n = N; S.spawned = 0; S.arrived = []; S.parts = []; }
    const left = (w - cols * (s + g) + g) / 2, top = h - rows * (s + g) - 10, cx = w / 2, cy = 40;
    const slot = (i: number) => [left + (i % cols) * (s + g), top + Math.floor(i / cols) * (s + g)];
    const target = Math.floor(p * N);
    if (target < S.spawned) { S.spawned = 0; S.arrived = []; S.parts = []; }
    let budget = 3;
    while (S.spawned < target) {
      if (budget-- > 0) S.parts.push({ i: S.spawned, born: now, jx: (rnd(S.spawned, 3) - 0.5) * 60 });
      else S.arrived[S.spawned] = true;
      S.spawned++;
    }
    for (let i = 0; i < N; i++) {
      const [x, y] = slot(i);
      if (S.arrived[i]) photo(ctx, x, y, s, s, i);
      else faint(ctx, pal, x, y, s, s);
    }
    S.parts = S.parts.filter((q) => {
      const f = clamp((now - q.born) / 650);
      if (f >= 1) { S.arrived[q.i] = true; return false; }
      const [tx, ty] = slot(q.i);
      const x = cx + q.jx + (tx - cx - q.jx) * easeOut(f), y = cy + 18 + (ty - cy - 18) * f * f, sz = s * (0.5 + 0.5 * f);
      photo(ctx, x, y, sz, sz, q.i, 4, 0.4 + 0.6 * f);
      return true;
    });
    const breathe = p < 1 ? 1 + Math.sin(now / 380) * 0.03 : 1;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(breathe, breathe);
    ctx.beginPath();
    ctx.arc(-22, 6, 16, 0, Math.PI * 2); ctx.arc(0, -4, 22, 0, Math.PI * 2); ctx.arc(24, 6, 15, 0, Math.PI * 2); ctx.rect(-22, 6, 46, 15);
    ctx.globalAlpha = 0.28; ctx.fillStyle = pal.accent; ctx.shadowColor = pal.accent; ctx.shadowBlur = p < 1 ? 24 : 8; ctx.fill();
    ctx.restore();
  };
  return <Canvas data={data} draw={draw} label={label(data)} />;
}

// ---- 3 Mosaic wave -----------------------------------------------------------

function Mosaic({ data }: { data: ReadingData }) {
  const draw: Draw = (ctx, w, h, _now, p, pal) => {
    const s = 18, g = 5, cols = Math.floor((w - 40) / (s + g)), rows = Math.floor((h - 8) / (s + g));
    const left = (w - cols * (s + g) + g) / 2, top = (h - rows * (s + g) + g) / 2;
    for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) {
      const i = r * cols + k, thr = (k + r * 1.6) / (cols + rows * 1.6) + rnd(i, 1) * 0.05;
      const a = clamp((p * 1.08 - thr) / 0.07), x = left + k * (s + g), y = top + r * (s + g);
      if (a === 0) { faint(ctx, pal, x, y, s, s); continue; }
      const sc = 0.55 + 0.45 * easeBack(a), d = (s * (1 - sc)) / 2;
      photo(ctx, x + d, y + d, s * sc, s * sc, i, 4, a);
      if (a < 1) { ctx.globalAlpha = (1 - a) * 0.7; ctx.fillStyle = "#fff"; rr(ctx, x + d, y + d, s * sc, s * sc, 4); ctx.fill(); ctx.globalAlpha = 1; }
    }
  };
  return (
    <>
      <Canvas data={data} draw={draw} label={label(data)} />
      <div className="rd-chip num"><b>{Math.floor(data.p * 100)}%</b>read</div>
    </>
  );
}

// ---- 4 Orbit -----------------------------------------------------------------

function Orbit({ data }: { data: ReadingData }) {
  const st = useRef({ parts: [] as { ri: number; a0: number; born: number }[], last: 0, pulse: -1e9 });
  const draw: Draw = (ctx, w, h, now, p, pal) => {
    const S = st.current, cx = w / 2, cy = h / 2 - 20, t = now / 1000, k0 = Math.min(1, (w - 40) / 360);
    const rings = [78, 122, 166].map((rx, i) => ({ rx: rx * k0, c: pal.kinds[i], sp: [0.35, -0.25, 0.18][i] }));
    ctx.strokeStyle = pal.line;
    rings.forEach((R) => { ctx.beginPath(); ctx.ellipse(cx, cy, R.rx, R.rx * 0.36, 0, 0, Math.PI * 2); ctx.stroke(); });
    rings.forEach((R, ri) => {
      for (let k = 0; k < 9; k++) {
        const a = t * R.sp + (k / 9) * Math.PI * 2 + ri, z = (Math.sin(a) + 1) / 2;
        ctx.globalAlpha = 0.35 + 0.65 * z; ctx.fillStyle = R.c;
        ctx.beginPath(); ctx.arc(cx + Math.cos(a) * R.rx, cy + Math.sin(a) * R.rx * 0.36, 2 + 2.2 * z, 0, Math.PI * 2); ctx.fill();
      }
    });
    ctx.globalAlpha = 1;
    if (p < 1 && now - S.last > 110) { S.last = now; S.parts.push({ ri: Math.floor(rnd(now, 2) * 3), a0: rnd(now, 5) * Math.PI * 2, born: now }); }
    S.parts = S.parts.filter((q) => {
      const f = (now - q.born) / 900;
      if (f >= 1) { S.pulse = now; return false; }
      const R = rings[q.ri], a = q.a0 + f * 2.4, k = 1 - easeOut(f);
      ctx.fillStyle = R.c; ctx.shadowColor = R.c; ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.arc(cx + Math.cos(a) * R.rx * k, cy + Math.sin(a) * R.rx * 0.36 * k, 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.shadowBlur = 0;
      return true;
    });
    const pf = clamp((now - S.pulse) / 500);
    if (pf < 1) {
      ctx.globalAlpha = 0.6 * (1 - pf); ctx.strokeStyle = pal.accent; ctx.lineWidth = 2;
      rr(ctx, cx - 24 - pf * 14, cy - 24 - pf * 14, 48 + pf * 28, 48 + pf * 28, 14 + pf * 6); ctx.stroke();
      ctx.globalAlpha = 1; ctx.lineWidth = 1;
    }
    const g = ctx.createLinearGradient(cx - 24, cy - 24, cx + 24, cy + 24);
    g.addColorStop(0, "#818cf8"); g.addColorStop(1, "#f472b6");
    ctx.fillStyle = g; ctx.shadowColor = "rgba(192,132,252,.6)"; ctx.shadowBlur = 22; rr(ctx, cx - 24, cy - 24, 48, 48, 14); ctx.fill(); ctx.shadowBlur = 0;
    ctx.fillStyle = "#fff"; ctx.beginPath();
    ctx.arc(cx - 7, cy + 2, 7, 0, Math.PI * 2); ctx.arc(cx + 2, cy - 3, 9, 0, Math.PI * 2); ctx.arc(cx + 10, cy + 3, 6, 0, Math.PI * 2); ctx.rect(cx - 7, cy + 2, 17, 7);
    ctx.fill();
    ctx.strokeStyle = "#6d5bd0"; ctx.lineWidth = 2.2; ctx.beginPath();
    ctx.moveTo(cx + 1, cy - 4); ctx.lineTo(cx + 1, cy + 6); ctx.moveTo(cx - 3, cy + 2); ctx.lineTo(cx + 1, cy + 6); ctx.lineTo(cx + 5, cy + 2);
    ctx.stroke(); ctx.lineWidth = 1;
    ctx.textAlign = "center"; ctx.fillStyle = pal.text; ctx.font = `800 20px ${pal.font}`;
    ctx.fillText(num(p * data.total), cx, cy + 92);
    ctx.fillStyle = pal.text3; ctx.font = `500 12px ${pal.font}`;
    ctx.fillText(p < 1 ? "items read" : "everything read", cx, cy + 110);
  };
  return <Canvas data={data} draw={draw} label={label(data)} />;
}

// ---- 5 Contact sheet ---------------------------------------------------------

function Scan({ data }: { data: ReadingData }) {
  const kind = (i: number) => { const r = rnd(i, 4); return r < 0.12 ? "Video" : r < 0.26 ? "Live" : r < 0.31 ? "Panorama" : null; };
  const width = (i: number) => (kind(i) === "Panorama" ? 2.1 : rnd(i, 6) < 0.3 ? 0.75 : rnd(i, 6) < 0.5 ? 1.33 : 1) * 70;
  const draw: Draw = (ctx, w, h, _now, p, pal) => {
    const th = Math.min(70, h - 110), y = 14, bx = w * 0.6;
    let x = 24 - p * 1400, i = 0;
    while (x < w + 10) {
      const tw = width(i) * (th / 70);
      if (x + tw > -10) {
        faint(ctx, pal, x, y, tw, th, 8);
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, bx, h); ctx.clip();
        photo(ctx, x, y, tw, th, i, 8);
        const k = kind(i);
        if (k && x + tw < bx) {
          ctx.font = `600 11px ${pal.font}`;
          const lw = ctx.measureText(k).width + 14;
          ctx.fillStyle = "rgba(10,12,29,.7)"; rr(ctx, x + 6, y + th - 22, lw, 17, 6); ctx.fill();
          ctx.fillStyle = "#fff"; ctx.textAlign = "left"; ctx.fillText(k, x + 13, y + th - 10);
        }
        ctx.restore();
      }
      x += tw + 8; i++;
    }
    ctx.fillStyle = pal.accent; ctx.shadowColor = pal.accent; ctx.shadowBlur = 14;
    ctx.fillRect(bx - 1, y - 10, 2, th + 20); ctx.shadowBlur = 0;
    ctx.textAlign = "left";
    const by = y + th + 44, col = (w - 48) / 4;
    data.kinds.forEach((K, k) => {
      const X = 24 + k * col;
      ctx.fillStyle = pal.kinds[k]; rr(ctx, X, by - 9, 8, 8, 2); ctx.fill();
      ctx.fillStyle = pal.text3; ctx.font = `500 12px ${pal.font}`; ctx.fillText(K.name, X + 14, by - 1);
      ctx.fillStyle = pal.text; ctx.font = `800 18px ${pal.font}`; ctx.fillText(num(K.count), X, by + 24);
    });
  };
  return <Canvas data={data} draw={draw} label={label(data)} />;
}

// ---- 8 Year stacks -----------------------------------------------------------

function Stacks({ data }: { data: ReadingData }) {
  const st = useRef({ cards: [] as { k: number; born: number; x0: number; rot: number; id: number }[], landed: [] as { rot: number; id: number }[][], last: 0, lastP: 0 });
  const ys = data.years.slice(0, 6);
  const draw: Draw = (ctx, w, h, now, p, pal) => {
    const S = st.current, n = Math.max(1, ys.length), colW = (w - 48) / n, base = h - 38, cw = 46, chh = 34;
    if (p < S.lastP - 0.2) { S.cards = []; S.landed = []; }
    S.lastP = p;
    const weights = ys.map((y) => Math.max(1, y.full)), sum = weights.reduce((a, b) => a + b, 0);
    if (p < 1 && ys.length && now - S.last > 140) {
      S.last = now;
      let r = rnd(now, 8) * sum, k = 0;
      while (k < n - 1 && r > weights[k]) { r -= weights[k]; k++; }
      S.cards.push({ k, born: now, x0: rnd(now, 11) * w, rot: (rnd(now, 12) - 0.5) * 0.3, id: now });
    }
    S.cards = S.cards.filter((q) => {
      const pile = (S.landed[q.k] ??= []);
      const f = (now - q.born) / 700, tx = 24 + colW * q.k + colW / 2 - cw / 2, ty = base - chh - Math.min(pile.length, 9) * 4;
      if (f >= 1) { pile.push(q); if (pile.length > 12) pile.shift(); return false; }
      const x = q.x0 + (tx - q.x0) * easeOut(f), y = -40 + (ty + 40) * (f * (2 - f)) - Math.sin(f * Math.PI) * 30;
      ctx.save(); ctx.translate(x + cw / 2, y + chh / 2); ctx.rotate(q.rot * (1 + (1 - f) * 3)); photo(ctx, -cw / 2, -chh / 2, cw, chh, q.id, 5); ctx.restore();
      return true;
    });
    ys.forEach((Y, k) => {
      const x = 24 + colW * k + colW / 2;
      (S.landed[k] ?? []).slice(-9).forEach((q, j) => {
        ctx.save(); ctx.translate(x, base - chh / 2 - j * 4); ctx.rotate(q.rot);
        ctx.shadowColor = "rgba(0,0,0,.3)"; ctx.shadowBlur = 6; photo(ctx, -cw / 2, -chh / 2, cw, chh, q.id, 5); ctx.restore();
      });
      if (!(S.landed[k]?.length)) faint(ctx, pal, x - cw / 2, base - chh, cw, chh, 5);
      ctx.textAlign = "center"; ctx.fillStyle = pal.text2; ctx.font = `700 12px ${pal.font}`; ctx.fillText(String(Y.year), x, base + 18);
      ctx.fillStyle = pal.text3; ctx.font = `500 11px ${pal.font}`; ctx.fillText(num(Y.read), x, base + 32);
    });
  };
  return <Canvas data={data} draw={draw} label={label(data)} />;
}

// ---- 2 Years rising (DOM) ----------------------------------------------------

function Years({ data }: { data: ReadingData }) {
  const ys = data.years.slice(0, 14).reverse(); // oldest on the left
  const max = Math.max(1, ...ys.map((y) => y.full));
  return (
    <div className="rd-years">
      <div className="rd-now">
        {data.current ? <>Reading <b>{data.current}</b></> : data.albums ? "Reading albums" : ys.length ? `${ys.length} ${ys.length === 1 ? "year" : "years"} so far` : "Looking for your first photos"}
      </div>
      <div className="rd-bars" role="img" aria-label={label(data)}>
        {ys.map((y) => (
          <div key={y.year} className={`rd-bar${y.year === data.current ? " cur" : ""}`}>
            <span className="n num">{y.read > 0 ? num(y.read) : ""}</span>
            <div className={`col${y.read > 0 ? "" : " rd-empty"}`} style={{ height: `${Math.max(3, (y.read / max) * 100)}%` }} />
            <span className="y num">{y.year}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- 6 Sorting ring (DOM) ----------------------------------------------------

function Ring({ data }: { data: ReadingData }) {
  const C = 2 * Math.PI * 74;
  const sum = Math.max(1, data.kinds.reduce((a, k) => a + k.count, 0));
  let at = 0;
  return (
    <div className="rd-ring">
      <svg viewBox="0 0 200 200" role="img" aria-label={label(data)}>
        <circle cx="100" cy="100" r="90" className="rd-orbit" />
        <circle cx="100" cy="100" r="74" className="rd-track" />
        <g transform="rotate(-90 100 100)">
          {data.kinds.map((k, i) => {
            // The ring fills with progress; its split is the kinds counted so far.
            const len = (k.count / sum) * data.p * C;
            const el = <circle key={k.name} cx="100" cy="100" r="74" className="rd-seg" style={{ stroke: i ? KIND_HEX[i] : "var(--accent)" }}
              strokeDasharray={`${Math.max(0, len - (len > 4 ? 3 : 0))} ${C}`} strokeDashoffset={-at} />;
            at += len;
            return el;
          })}
        </g>
        <text x="100" y="104" textAnchor="middle" className="rd-ring-n num">{num(data.done)}</text>
        <text x="100" y="124" textAnchor="middle" className="rd-ring-k">of {num(data.total)}</text>
      </svg>
      <div className="rd-legend">
        {data.kinds.map((k, i) => (
          <div key={k.name}><i style={{ background: i ? KIND_HEX[i] : "var(--accent)" }} />{k.name}<b className="num">{num(k.count)}</b></div>
        ))}
      </div>
    </div>
  );
}

// ---- 7 Quiet counter (DOM) ---------------------------------------------------

function Quiet({ data }: { data: ReadingData }) {
  const s = data.secondsLeft;
  const left = data.albums ? "Reading albums" : s === null ? "Working out the time left" : s > 90 ? `About ${Math.round(s / 60)} minutes left` : s > 8 ? "About a minute left" : "Almost done";
  return (
    <div className="rd-quiet">
      <div className="label">Photos and videos found so far</div>
      <div className="big num">{num(data.done)}<small>items</small></div>
      <div className="rd-track-bar"><span style={{ width: `${data.p * 100}%` }} /></div>
      <div className="meta num"><span>{Math.floor(data.p * 100)}% of {num(data.total)}</span><span>{left}</span></div>
    </div>
  );
}

// ---- the panel ------------------------------------------------------------------

function Body({ style, data }: { style: ReadingStyle; data: ReadingData }) {
  switch (style) {
    case "years": return <Years data={data} />;
    case "ring": return <Ring data={data} />;
    case "rain": return <Rain data={data} />;
    case "mosaic": return <Mosaic data={data} />;
    case "orbit": return <Orbit data={data} />;
    case "scan": return <Scan data={data} />;
    case "quiet": return <Quiet data={data} />;
    case "stacks": return <Stacks data={data} />;
    default: return null;
  }
}

/** The Overview's reading panel. Renders nothing for "Just the line". */
export function ReadingShow({ style }: { style: ReadingStyle }) {
  const data = useReadingData();
  if (style === "off") return null;
  return <section className="panel rd-panel" aria-label="Reading your library"><Body style={style} data={data} /></section>;
}

/** The same panel on made-up numbers, for picking a style in Settings. */
export function ReadingPreview({ style }: { style: ReadingStyle }) {
  const data = useDemoData();
  if (style === "off") return <div className="panel rd-panel rd-off small muted">Only the reading line under the greeting shows while Astryx reads.</div>;
  return <div className="panel rd-panel" aria-hidden><Body key={style} style={style} data={data} /></div>;
}
