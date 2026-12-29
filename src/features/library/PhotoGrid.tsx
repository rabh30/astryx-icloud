/**
 * The photo grid: month sections, virtualised so 100,000 photos scroll
 * smoothly. Items load in pages as they come into view; previews stream in.
 *
 * Like the Photos app on iPhone, it runs oldest to newest and opens at the bottom, on the
 * newest photos; scrolling up goes back in time.
 *
 * Drag across photos to select them, as in File Explorer: a drag that starts on a selected photo
 * deselects instead, and Ctrl+drag flips each one. Double-click a photo, or press Enter on it,
 * to open it in the viewer.
 */
import { useVirtualizer } from "@tanstack/react-virtual";
import { Aperture, Check, Clock, Heart, ImageOff, PanelsTopLeft, Play, Smartphone, TriangleAlert } from "lucide-react";
import { motion } from "motion/react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check3, Empty, Spinner } from "../../components/ui";
import { call } from "../../lib/engine";
import { bytes, clock, num, plural, ymLabel } from "../../lib/format";
import { thumbFor } from "../../lib/thumbs";
import type { AssetItem, Section } from "../../lib/types";
import { useApp } from "../../store/app";
import { useAssetStatus } from "../../store/status";
import { MediaViewer } from "../viewer/MediaViewer";
import { coarseCovers, isPicked, setItems, toggleItem, toggleMonth, type Scope } from "./selection";

const PAGE = 240;
const HEADER_H = 64;

type Row =
  | { kind: "header"; section: Section; start: number; h: number }
  | { kind: "tiles"; section: Section; start: number; count: number; h: number };

export interface GridHandle {
  scrollToYm: (ym: number) => void;
}

export function PhotoGrid({ scope, kind, search, fresh = false, sort = "date", tile, onVisibleYm, handleRef, emptyText }: {
  scope: Scope; kind: string; search: string; fresh?: boolean; sort?: "date" | "size" | "size-asc"; tile: number;
  onVisibleYm?: (ym: number | null) => void;
  handleRef?: React.MutableRefObject<GridHandle | null>;
  emptyText?: string;
}) {
  const version = useApp((s) => s.libraryVersion);
  const sel = useApp((s) => s.sel);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [sections, setSections] = useState<Section[] | null>(null);
  const pages = useRef(new Map<number, { gen: number; items: AssetItem[] }>());
  const loading = useRef(new Set<number>());
  const gen = useRef(0);
  const [, bump] = useState(0);
  const lastClicked = useRef<number | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [band, setBand] = useState<Band | null>(null);
  const drag = useRef<Drag | null>(null);
  const swallowClick = useRef(false);
  // The item open in the viewer, and where it sits in this view. Held by item, so a list that changes
  // underneath (a photo leaving "Not on this PC" once saved) doesn't swap the photo or lose it.
  const [open, setOpen] = useState<{ index: number; item: AssetItem } | null>(null);
  const openAt = open?.index ?? null;
  const openIndex = useCallback((i: number) => {
    const item = pages.current.get(Math.floor(i / PAGE))?.items[i % PAGE];
    if (item) setOpen({ index: i, item });
  }, []);
  // Opening a view lands on the newest photos at the bottom; staying at the bottom keeps you there as new ones arrive.
  const toBottom = useRef(true);
  const atBottom = () => {
    const el = scrollRef.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  // Timeline (section list) for this view.
  const key = `${scope}|${kind}|${search}|${fresh}|${sort}`;
  const bySize = sort !== "date";
  const keyRef = useRef(key);
  useEffect(() => {
    let live = true;
    if (keyRef.current !== key) {
      keyRef.current = key;
      pages.current.clear();
      setSections(null);
      toBottom.current = !bySize;
      // Biggest first starts at the top.
      if (bySize && scrollRef.current) scrollRef.current.scrollTop = 0;
    }
    gen.current += 1;
    call<{ sections: Section[] }>("library.timeline", { scope, kind, search, fresh, order: "asc", sort })
      .then((r) => {
        if (!live) return;
        if (!bySize && atBottom()) toBottom.current = true;
        setSections(r.sections);
      })
      .catch(() => live && setSections([]));
    return () => {
      live = false;
    };
  }, [key, scope, kind, search, fresh, sort, version]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const pad = 32;
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tile-gap")) || 4;
  const inner = Math.max(200, width - pad * 2 - 10);
  const cols = Math.max(2, Math.floor((inner + gap) / (tile + gap)));
  const size = (inner - gap * (cols - 1)) / cols;

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    let start = 0;
    for (const s of sections ?? []) {
      out.push({ kind: "header", section: s, start, h: HEADER_H });
      for (let i = 0; i < s.count; i += cols) {
        out.push({ kind: "tiles", section: s, start: start + i, count: Math.min(cols, s.count - i), h: size + gap });
      }
      start += s.count;
    }
    return out;
  }, [sections, cols, size, gap]);

  // Where each row starts, for working out which photos a drag covers.
  const rowTops = useMemo(() => {
    const out: number[] = [];
    let y = 0;
    for (const r of rows) { out.push(y); y += r.h; }
    return out;
  }, [rows]);
  const total = useMemo(() => (sections ?? []).reduce((n, s) => n + s.count, 0), [sections]);

  const virt = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => rows[i]?.h ?? 100,
    overscan: 4,
  });
  useEffect(() => virt.measure(), [rows, virt]);
  // Pinned to the bottom until you scroll up yourself; layout changes (width, zoom, new photos) keep it there.
  const pinned = useRef(true);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => { pinned.current = keyRef.current.endsWith("|date") && atBottom(); };
    const onIntent = () => { toBottom.current = false; };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onIntent, { passive: true });
    el.addEventListener("pointerdown", onIntent, { passive: true });
    el.addEventListener("keydown", onIntent);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onIntent);
      el.removeEventListener("pointerdown", onIntent);
      el.removeEventListener("keydown", onIntent);
    };
  }, []);
  useLayoutEffect(() => {
    if (bySize || !rows.length || !width || !(toBottom.current || pinned.current)) return;
    const el = scrollRef.current;
    if (!el) return;
    const settle = () => { el.scrollTop = el.scrollHeight; pinned.current = true; };
    settle();
    // The virtualiser sizes its content a frame later; land on the true bottom once it has.
    const a = requestAnimationFrame(() => { settle(); requestAnimationFrame(settle); });
    const t = window.setTimeout(() => { if (toBottom.current) settle(); toBottom.current = false; }, 400);
    return () => { cancelAnimationFrame(a); window.clearTimeout(t); };
  }, [rows, width, virt, bySize]);

  const items = virt.getVirtualItems();

  // Load the pages that are on screen.
  const ensure = useCallback((from: number, to: number) => {
    for (let p = Math.floor(from / PAGE); p <= Math.floor(to / PAGE); p++) {
      const have = pages.current.get(p);
      if ((have && have.gen === gen.current) || loading.current.has(p)) continue;
      loading.current.add(p);
      const g = gen.current;
      call<{ items: AssetItem[] }>("library.assets", { scope, kind, search, fresh, offset: p * PAGE, limit: PAGE, order: "asc", sort })
        .then((r) => {
          if (keyRef.current !== key) return;
          pages.current.set(p, { gen: g, items: r.items });
          bump((n) => n + 1);
        })
        .finally(() => loading.current.delete(p));
    }
  }, [scope, kind, search, fresh, sort, key]);

  useEffect(() => {
    if (!items.length || !rows.length) return;
    const first = rows[items[0].index];
    const last = rows[items[items.length - 1].index];
    if (!first || !last) return;
    ensure(first.start, last.start + (last.kind === "tiles" ? last.count : 0));
    // The month at the top edge of the view (rendered rows include a few above it), shown once
    // you've scrolled back from the newest photos.
    const el = scrollRef.current;
    const top = el?.scrollTop ?? 0;
    const atTop = items.find((v) => v.start + v.size > top + 8) ?? items[0];
    const fromBottom = el ? el.scrollHeight - top - el.clientHeight : 0;
    onVisibleYm?.(fromBottom > 120 ? rows[atTop.index]?.section.ym ?? null : null);
  });

  const itemAt = (i: number): AssetItem | undefined => pages.current.get(Math.floor(i / PAGE))?.items[i % PAGE];

  // If the open item moved in the list, follow it.
  useEffect(() => {
    if (!open || itemAt(open.index)?.id === open.item.id) return;
    for (const [p, page] of pages.current) {
      const k = page.items.findIndex((x) => x.id === open.item.id);
      if (k >= 0) { setOpen({ index: p * PAGE + k, item: page.items[k] }); return; }
    }
  });

  if (handleRef) {
    handleRef.current = {
      scrollToYm: (ym) => {
        // The start of that year (its first month, since the grid runs oldest first).
        const year = Math.floor(ym / 100);
        let idx = rows.findIndex((r) => r.kind === "header" && Math.floor(r.section.ym / 100) === year);
        if (idx < 0) idx = rows.findIndex((r) => r.kind === "header" && r.section.ym >= ym);
        if (idx >= 0) virt.scrollToIndex(idx, { align: "start", behavior: "smooth" });
      },
    };
  }

  // ---- drag to select ------------------------------------------------------
  /** The photos (index and item) under a rectangle in content coordinates. */
  const under = (b: Band): { index: number; item: AssetItem }[] => {
    const [x0, x1] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)];
    const [y0, y1] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
    const out: { index: number; item: AssetItem }[] = [];
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const top = rowTops[r];
      if (top > y1) break;
      if (row.kind !== "tiles" || top + size < y0) continue;
      for (let c = 0; c < row.count; c++) {
        const left = c * (size + gap);
        if (left > x1 || left + size < x0) continue;
        const item = itemAt(row.start + c);
        if (item) out.push({ index: row.start + c, item });
      }
    }
    return out;
  };
  const toContent = (clientX: number, clientY: number) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };
  const moveBand = (clientX: number, clientY: number) => {
    const d = drag.current;
    if (!d) return;
    d.cx = clientX; d.cy = clientY;
    const p = toContent(clientX, clientY);
    if (!d.active) {
      if (Math.hypot(p.x - d.x0, p.y - d.y0) < 6) return;
      d.active = true;
      try { scrollRef.current?.setPointerCapture(d.pointer); } catch { /* pointer already gone */ }
    }
    const b = { x0: d.x0, y0: d.y0, x1: p.x, y1: p.y };
    d.hits = under(b);
    setBand(b);
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (e.button !== 0 || !el || !canvasRef.current || openAt != null) return;
    if ((e.target as HTMLElement).closest(".month-select")) return;
    if (e.clientX > el.getBoundingClientRect().left + el.clientWidth) return; // the scrollbar
    const p = toContent(e.clientX, e.clientY);
    const tile = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
    const startItem = tile ? itemAt(Number(tile.dataset.index)) : undefined;
    const mode: Drag["mode"] = e.ctrlKey || e.metaKey ? "flip"
      : startItem && isPicked(useApp.getState().sel, scope, startItem) ? "off" : "on";
    drag.current = { x0: p.x, y0: p.y, cx: e.clientX, cy: e.clientY, pointer: e.pointerId, active: false, mode, hits: [] };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current) moveBand(e.clientX, e.clientY);
  };
  const endDrag = async () => {
    const d = drag.current;
    drag.current = null;
    if (!d?.active) return;
    swallowClick.current = true;
    setBand(null);
    const sel = useApp.getState().sel;
    const items = d.hits.map((h) => h.item);
    if (d.mode === "flip") {
      const on = items.filter((i) => !isPicked(sel, scope, i));
      const off = items.filter((i) => isPicked(sel, scope, i));
      if (off.length) await setItems(off, false, scope);
      if (on.length) await setItems(on, true, scope);
    } else if (items.length) {
      await setItems(items, d.mode === "on", scope);
    }
    if (d.hits.length) lastClicked.current = d.hits[d.hits.length - 1].index;
  };
  // Near the top or bottom edge, a drag scrolls the grid so it can reach photos off screen.
  useEffect(() => {
    if (!band) return;
    let raf = 0;
    const step = () => {
      const d = drag.current;
      const el = scrollRef.current;
      if (d?.active && el) {
        const r = el.getBoundingClientRect();
        const edge = 48;
        const dy = d.cy < r.top + edge ? -Math.min(24, (r.top + edge - d.cy) / 2)
          : d.cy > r.bottom - edge ? Math.min(24, (d.cy - (r.bottom - edge)) / 2) : 0;
        if (dy) { el.scrollTop += dy; moveBand(d.cx, d.cy); }
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [band != null]); // eslint-disable-line react-hooks/exhaustive-deps
  const bandIds = useMemo(() => new Set(band && drag.current ? drag.current.hits.map((h) => h.item.id) : []), [band]);
  const bandMode = drag.current?.mode;

  // ---- keyboard and opening ------------------------------------------------
  const focusIndex = useCallback((i: number) => {
    const r = rows.findIndex((row) => row.kind === "tiles" && i >= row.start && i < row.start + row.count);
    if (r < 0) return;
    virt.scrollToIndex(r, { align: "auto" });
    const tryFocus = (n: number): boolean => {
      if (document.querySelector(".mv")) return true; // a viewer opened meanwhile; leave its focus alone
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-index="${i}"]`);
      if (el) { el.focus({ preventScroll: true }); return true; }
      if (n > 0) requestAnimationFrame(() => tryFocus(n - 1));
      return false;
    };
    if (!tryFocus(0)) requestAnimationFrame(() => tryFocus(6));
  }, [rows, virt]);
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const tile = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
    if (!tile || openAt != null) return;
    const i = Number(tile.dataset.index);
    if (e.key === "Enter") {
      e.preventDefault();
      openIndex(i);
      return;
    }
    // Arrow keys move between photos; up and down follow the columns inside a month.
    const row = rows.find((r) => r.kind === "tiles" && i >= r.start && i < r.start + r.count);
    const col = row ? i - row.start : 0;
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = i - 1;
    if (e.key === "ArrowRight") next = i + 1;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const r = rows.indexOf(row!);
      const dir = e.key === "ArrowUp" ? -1 : 1;
      for (let k = r + dir; k >= 0 && k < rows.length; k += dir) {
        const other = rows[k];
        if (other.kind === "tiles") { next = other.start + Math.min(col, other.count - 1); break; }
      }
    }
    if (next != null && next >= 0 && next < total) {
      e.preventDefault();
      focusIndex(next);
    }
  };
  const closeViewer = useCallback((at: number) => {
    setOpen(null);
    focusIndex(at);
  }, [focusIndex]);

  const onTile = useCallback(async (index: number, item: AssetItem, shift: boolean) => {
    if (shift && lastClicked.current != null) {
      const [a, b] = [Math.min(lastClicked.current, index), Math.max(lastClicked.current, index)];
      const range: AssetItem[] = [];
      for (let i = a; i <= b; i++) {
        const it = itemAt(i);
        if (it) range.push(it);
      }
      const on = !isPicked(useApp.getState().sel, scope, item);
      await setItems(range, on, scope);
    } else {
      await toggleItem(scope, item);
    }
    lastClicked.current = index;
  }, [scope]); // eslint-disable-line react-hooks/exhaustive-deps

  if (sections && sections.length === 0) {
    return (
      <div className="grid-scroll scroll" ref={scrollRef}>
        {fresh && !search
          ? <Empty icon={<Check />} title="Everything here is on this PC"
              text="New photos you take will show up here after the next library check." />
          : <Empty icon={<ImageOff />} title={search ? "No photos match that name" : "Nothing here yet"}
              text={emptyText ?? (search ? "Try part of the file name, like IMG_12." : "When your library finishes indexing, photos show up here.")} />}
      </div>
    );
  }

  return (
    <div className="grid-scroll scroll" ref={scrollRef} role="grid" aria-label="Photos"
      data-dragging={band != null || undefined}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      onPointerUp={() => void endDrag()} onPointerCancel={() => void endDrag()}
      onClickCapture={(e) => { if (swallowClick.current) { swallowClick.current = false; e.stopPropagation(); e.preventDefault(); } }}
      onDoubleClick={(e) => {
        const tile = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
        if (tile) openIndex(Number(tile.dataset.index));
      }}
      onKeyDown={onKeyDown}>
      {!sections && <div className="grid-loading"><Spinner label="Loading photos" /></div>}
      <div ref={canvasRef} style={{ height: virt.getTotalSize(), position: "relative", margin: `0 ${pad}px` }}>
        {items.map((v) => {
          const row = rows[v.index];
          if (!row) return null;
          if (row.kind === "header") {
            return (
              <div key={v.key} className="month-head" style={{ transform: `translateY(${v.start}px)`, height: row.h }}>
                <MonthHeader section={row.section} scope={scope} kind={kind} search={search} fresh={fresh} itemAt={itemAt} start={row.start} sort={sort} />
              </div>
            );
          }
          const cells = [];
          for (let c = 0; c < row.count; c++) {
            const index = row.start + c;
            const item = itemAt(index);
            let picked = item ? isPicked(sel, scope, item) : false;
            if (item && bandIds.has(item.id)) picked = bandMode === "on" ? true : bandMode === "off" ? false : !picked;
            cells.push(
              <Tile key={item?.id ?? `p${index}`} item={item} index={index} size={size}
                picked={picked} onPick={onTile} showSize={bySize} />,
            );
          }
          return (
            <div key={v.key} className="tile-row" role="row"
              style={{ transform: `translateY(${v.start}px)`, height: row.h, gap, gridTemplateColumns: `repeat(${cols}, ${size}px)` }}>
              {cells}
            </div>
          );
        })}
        {band && (
          <div className="drag-band" aria-hidden style={{
            left: Math.min(band.x0, band.x1), top: Math.min(band.y0, band.y1),
            width: Math.abs(band.x1 - band.x0), height: Math.abs(band.y1 - band.y0),
          }} />
        )}
      </div>
      {open && (
        <MediaViewer index={open.index} item={open.item} count={total} itemAt={itemAt}
          ensure={(i) => ensure(Math.max(0, i - 3), Math.min(total - 1, i + 3))}
          onIndex={openIndex} onClose={closeViewer} />
      )}
    </div>
  );
}

interface Band { x0: number; y0: number; x1: number; y1: number }
interface Drag {
  x0: number; y0: number; cx: number; cy: number; pointer: number; active: boolean;
  /** on: select what the drag covers; off: deselect it; flip: Ctrl+drag, flip each one. */
  mode: "on" | "off" | "flip";
  hits: { index: number; item: AssetItem }[];
}

function MonthHeader({ section, scope, kind, search, fresh, itemAt, start, sort }: {
  section: Section; scope: Scope; kind: string; search: string; fresh: boolean; start: number;
  itemAt: (i: number) => AssetItem | undefined; sort?: string;
}) {
  const sel = useApp((s) => s.sel);
  const [busy, setBusy] = useState(false);
  const coarse = coarseCovers(sel, scope, section.ym);
  let picked = 0;
  let loaded = 0;
  for (let i = start; i < start + section.count; i++) {
    const it = itemAt(i);
    if (!it) continue;
    loaded++;
    if (sel.assets.has(it.id)) picked++;
  }
  const on = coarse || (loaded === section.count && picked === section.count && picked > 0);
  const partial = !on && picked > 0;
  return (
    <>
      <div>
        <h2 className="month-title">{section.ym ? ymLabel(section.ym) : sort === "size-asc" ? "Smallest first" : "Largest first"}</h2>
        <div className="month-meta faint num">
          {plural(section.count, "item")}, {bytes(section.bytes)}
          {section.onPc > 0 && (
            <span className="month-onpc" data-all={section.onPc >= section.count}>
              <Check aria-hidden />
              {section.onPc >= section.count ? "All on this PC" : `${num(section.onPc)} on this PC`}
            </span>
          )}
        </div>
      </div>
      {section.ym > 0 && <button
        className="btn btn-sm btn-quiet month-select" aria-pressed={on} disabled={busy}
        onClick={async () => {
          setBusy(true);
          try { await toggleMonth(scope, kind, search, section.ym, !on, fresh); } finally { setBusy(false); }
        }}
      >
        <Check3 on={on} partial={partial} plain />
        {on ? "Selected" : "Select month"}
      </button>}
    </>
  );
}

const SUB_ICON: Record<string, typeof Aperture> = { live: Aperture, panorama: PanelsTopLeft, screenshot: Smartphone };

const Tile = memo(function Tile({ item, index, size, picked, onPick, showSize }: {
  item?: AssetItem; index: number; size: number; picked: boolean; showSize?: boolean;
  onPick: (index: number, item: AssetItem, shift: boolean) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setSrc(null);
    setLoaded(false);
    if (!item) return;
    return thumbFor(item.id, setSrc);
  }, [item?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const status = useAssetStatus(item?.id);
  if (!item) return <div className="tile skeleton" style={{ width: size, height: size }} aria-hidden />;
  const Sub = SUB_ICON[item.subtype];
  const hue = parseInt(item.id.slice(-4), 36) % 360;
  return (
    <motion.button
      type="button"
      className="tile"
      role="gridcell"
      data-index={index}
      data-selected={picked}
      aria-selected={picked}
      data-status={status.state ?? undefined}
      data-badged={Boolean(status.state || item.fav || Sub || item.kind === "video")}
      aria-label={`${item.name}, ${item.kind === "video" ? "video, " : ""}${bytes(item.size)}${STATUS_LABEL[status.state ?? ""] ?? ""}${picked ? ", selected" : ""}`}
      style={{ width: size, height: size, ["--ph" as string]: `hsl(${hue} 30% 50% / 0.18)` }}
      onClick={(e) => onPick(index, item, e.shiftKey)}
      whileTap={{ scale: 0.94 }}
    >
      <span className="tile-media" data-picked={picked}>
        {src && <img src={src} alt="" draggable={false} data-loaded={loaded} onLoad={() => setLoaded(true)} />}
      </span>
      <span className="tile-shade" />
      <span className="tile-check"><Check3 on={picked} /></span>
      {showSize && <span className="tile-size num" aria-hidden>{bytes(item.size)}</span>}
      {status.state && <StatusBadge state={status.state} progress={status.progress} />}
      <span className="tile-badges">
        {item.fav && <Heart className="fav" aria-hidden />}
        {Sub && <Sub aria-hidden />}
        {item.kind === "video" && (
          <span className="dur num"><Play aria-hidden />{item.duration ? clock(item.duration) : ""}</span>
        )}
      </span>
    </motion.button>
  );
});

const STATUS_LABEL: Record<string, string> = {
  done: ", on this PC",
  queued: ", waiting to download",
  downloading: ", downloading",
  failed: ", download failed",
};

const RING = 2 * Math.PI * 7;

/** Corner badge for a photo's download status. Colour is fixed so it reads on any photo. */
function StatusBadge({ state, progress }: { state: "done" | "queued" | "failed" | "downloading"; progress: number }) {
  return (
    <span className="tile-status" data-state={state} aria-hidden>
      {state === "done" && <Check strokeWidth={3} />}
      {state === "queued" && <Clock strokeWidth={2.5} />}
      {state === "failed" && <TriangleAlert strokeWidth={2.5} />}
      {state === "downloading" && (
        <svg viewBox="0 0 20 20">
          <circle cx="10" cy="10" r="7" className="ring-track" />
          <circle cx="10" cy="10" r="7" className="ring-fill"
            style={{ strokeDasharray: RING, strokeDashoffset: RING * (1 - progress) }} />
        </svg>
      )}
    </span>
  );
}
