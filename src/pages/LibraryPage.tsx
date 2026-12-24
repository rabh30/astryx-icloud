/** Library, album, Hidden and Recently Deleted: one grid with different scopes. */
import { Aperture, ArrowDownWideNarrow, ArrowUpNarrowWide, CalendarDays, CloudDownload, Fingerprint, FolderMinus, Heart, Image, Images, Lock, RefreshCw, Search, Smartphone, Video, ZoomIn, ZoomOut } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Empty, Segmented } from "../components/ui";
import { PhotoGrid, type GridHandle } from "../features/library/PhotoGrid";
import { coarseCovers, toggleScope, viewIds } from "../features/library/selection";
import { call, onEngine } from "../lib/engine";
import { bytes, num, plural, relative, ymShort } from "../lib/format";
import { windowsHello } from "../lib/native";
import type { Section } from "../lib/types";
import { useApp } from "../store/app";

const SIZES = [96, 136, 184, 248];
const TILE_MIN = 72;
const TILE_MAX = 280;
const FILTERS = [
  { value: "all", label: "All", icon: <Images aria-hidden /> },
  { value: "photo", label: "Photos", icon: <Image aria-hidden /> },
  { value: "video", label: "Videos", icon: <Video aria-hidden /> },
  { value: "live", label: "Live", icon: <Aperture aria-hidden /> },
  { value: "favorite", label: "Favourites", icon: <Heart aria-hidden /> },
  { value: "screenshot", label: "Screenshots", icon: <Smartphone aria-hidden /> },
  { value: "noalbum", label: "Not in any album", icon: <FolderMinus aria-hidden /> },
];

/** What each page was showing, so coming back to it shows the same thing (for as long as Astryx is open). */
const VIEWS = new Map<string, { picks: string[]; fresh: boolean; query: string; sort: "date" | "size" | "size-asc" }>();

export function LibraryPage({ scope, jumpYear, onlyNew }: { scope: string; jumpYear?: number; onlyNew?: boolean }) {
  const albums = useApp((s) => s.albums);
  const summary = useApp((s) => s.summary);
  const sel = useApp((s) => s.sel);
  const unlocked = useApp((s) => s.hiddenUnlocked);
  // Filters combine: pick any mix, and an item shows when it matches one of them. None picked is All.
  const saved = onlyNew ? undefined : VIEWS.get(scope);
  const [picks, setPicks] = useState<string[]>(saved?.picks ?? []);
  const kind = picks.length ? picks.join(",") : "all";
  const togglePick = (v: string) => {
    if (v === "all") return setPicks([]);
    setPicks((p) => {
      const next = p.includes(v) ? p.filter((x) => x !== v) : [...p, v];
      return FILTERS.map((f) => f.value).filter((x) => next.includes(x)); // keep a stable order
    });
  };
  const [fresh, setFresh] = useState(saved?.fresh ?? !!onlyNew);
  const [search, setSearch] = useState(saved?.query.trim() ?? "");
  const [query, setQuery] = useState(saved?.query ?? "");
  const [sort, setSort] = useState<"date" | "size" | "size-asc">(saved?.sort ?? "date");
  // Tile size in pixels, from a slider. (Older versions saved a step 0-3; turn that into pixels.)
  const [tile, setTile] = useState(() => {
    const px = Number(localStorage.getItem("astryx.tile"));
    if (px >= TILE_MIN && px <= TILE_MAX) return px;
    return SIZES[Number(localStorage.getItem("astryx.zoom") ?? 1)] ?? 136;
  });
  const [visibleYm, setVisibleYm] = useState<number | null>(null);
  const [totals, setTotals] = useState<{ count: number; bytes: number; sections: Section[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const grid = useRef<GridHandle | null>(null);

  useEffect(() => localStorage.setItem("astryx.tile", String(tile)), [tile]);
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(query.trim()), 220);
    return () => window.clearTimeout(t);
  }, [query]);
  // Each page gets its own instance (keyed in App), so this always saves under the right page.
  useEffect(() => { if (!onlyNew) VIEWS.set(scope, { picks, fresh, query, sort }); }, [scope, onlyNew, picks, fresh, query, sort]);

  const version = useApp((s) => s.libraryVersion);
  useEffect(() => {
    let live = true;
    call<{ count: number; bytes: number; sections: Section[] }>("library.timeline", { scope, kind, search, fresh })
      .then((r) => live && setTotals(r));
    return () => { live = false; };
  }, [scope, kind, search, fresh, version]);

  // When this category was last read from iCloud, and whether it's being read now.
  const [info, setInfo] = useState<{ syncedAt: number | null; running: boolean } | null>(null);
  const [, tick] = useState(0);
  const toast = useApp((s) => s.toast);
  const libRunning = useApp((s) => !!s.sync?.running);
  useEffect(() => {
    let live = true;
    call<{ syncedAt: number | null; running: boolean }>("library.scopeInfo", { scope }).then((r) => live && setInfo(r));
    return () => { live = false; };
  }, [scope, version, libRunning]);
  useEffect(() => onEngine((ev) => {
    if (ev.name !== "scope.sync" || ev.data.scope !== scope) return;
    if (ev.data.running) setInfo((i) => ({ syncedAt: i?.syncedAt ?? null, running: true }));
    else {
      void call<{ syncedAt: number | null; running: boolean }>("library.scopeInfo", { scope }).then(setInfo);
      if (ev.data.error) toast(ev.data.error, "bad");
      else if (ev.data.found) toast(`Found ${num(ev.data.found)} new ${ev.data.found === 1 ? "item" : "items"} in iCloud.`, "info");
    }
  }), [scope, toast]);
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 30_000); return () => window.clearInterval(t); }, []);
  const refreshing = !!info?.running || (scope === "library" && libRunning);
  const refresh = async () => {
    if (refreshing) return;
    setInfo((i) => ({ syncedAt: i?.syncedAt ?? null, running: true }));
    try {
      setInfo(await call<{ syncedAt: number | null; running: boolean }>("library.refreshScope", { scope }));
    } catch (e) {
      setInfo((i) => ({ syncedAt: i?.syncedAt ?? null, running: false }));
      toast((e as Error).message, "bad");
    }
  };

  const album = scope.startsWith("album:") ? albums.find((a) => a.id === scope.slice(6)) : undefined;
  // Empty here but not in iCloud (a read that failed, or an old copy): read it again by itself.
  const healed = useRef(new Set<string>());
  useEffect(() => {
    if (!album || !info || info.running || libRunning || !totals || kind !== "all" || search || fresh) return;
    if (totals.count > 0 || !(album.icloud ?? 0) || healed.current.has(album.id)) return;
    healed.current.add(album.id);
    void refresh();
  }, [album, info, totals, libRunning, kind, search, fresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const jumped = useRef(false);
  useEffect(() => {
    if (!jumpYear || jumped.current || !totals) return;
    const target = totals.sections.find((x) => Math.floor(x.ym / 100) === jumpYear);
    if (!target) return;
    jumped.current = true;
    window.setTimeout(() => grid.current?.scrollToYm(target.ym), 120);
  }, [jumpYear, totals]);

  const title = scope === "library" ? "Library" : scope === "hidden" ? "Hidden" : scope === "deleted" ? "Recently Deleted"
    : album?.name === "Live" ? "Live Photos" : album?.name ?? "Album";
  const years = useMemo(() => {
    const ys = new Map<number, number>();
    for (const s of totals?.sections ?? []) if (!ys.has(Math.floor(s.ym / 100))) ys.set(Math.floor(s.ym / 100), s.ym);
    return [...ys.entries()].reverse(); // oldest at the top, like the grid
  }, [totals]);

  // A filtered, searched or "Not on this PC" view is picked item by item, so it's "on" when every
  // item it shows is picked.
  const filtered = kind !== "all" || !!search || (fresh && scope !== "library");
  const [shownIds, setShownIds] = useState<string[] | null>(null);
  useEffect(() => {
    if (!filtered || !totals || totals.count > 60_000) { setShownIds(null); return; }
    let live = true;
    void viewIds(scope, kind, search, fresh).then((r) => live && setShownIds(r));
    return () => { live = false; };
  }, [filtered, scope, kind, search, fresh, totals]);
  const broad = scope === "library" ? sel.all
    : scope === "hidden" ? sel.hidden
      : scope === "deleted" ? sel.deleted
        : scope.startsWith("album:") ? sel.albums.has(scope.slice(6)) || sel.all : false;
  const allOn = filtered
    ? !!shownIds?.length && (broad || shownIds.every((id) => sel.assets.has(id)))
    : fresh ? scope === "library" && (sel.fresh || sel.all) : broad;

  if (scope === "hidden" && !unlocked) return <HiddenLock count={summary?.hidden.count ?? 0} />;

  const sub = scope === "deleted"
    ? "Apple keeps these for up to 30 days. Download them here before they’re gone for good."
    : scope === "hidden" ? "Only you can see these. They’re saved to their own folder."
      : undefined;

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <motion.h1 className="page-title" layoutId={`title-${scope}`}>{title}</motion.h1>
          <div className="sub num">
            {totals ? `${plural(totals.count, "item")}, ${bytes(totals.bytes)}` : "Counting…"}
            {info && (
              <span className="faint scope-synced">
                <span className="scope-refresh-wrap">
                  <button className="icon-btn scope-refresh" onClick={refresh} aria-disabled={refreshing} data-busy={refreshing}
                    aria-label={refreshing ? `Refreshing ${title}` : `Refresh ${title}`}>
                    <RefreshCw aria-hidden />
                  </button>
                  <span className="scope-tip" role="tooltip">{refreshing ? "Refreshing…" : "Refresh from iCloud"}</span>
                </span>
                {refreshing ? "Refreshing from iCloud…" : `Refreshed ${relative(info.syncedAt)}`}
              </span>
            )}
            {sub && <span className="faint"> {sub}</span>}
          </div>
        </div>
        <button
          className={`btn ${allOn ? "" : "btn-primary"}`} disabled={busy || !totals?.count}
          onClick={async () => { setBusy(true); try { await toggleScope(scope, kind, !allOn, fresh, search); } finally { setBusy(false); } }}
        >
          {allOn ? (filtered || fresh ? `Unselect these ${num(totals?.count ?? 0)}` : "Unselect all") : !filtered && !fresh ? `Select all ${num(totals?.count ?? 0)}` : `Select these ${num(totals?.count ?? 0)}`}
        </button>
      </div>
      {scope === "library" && <hr className="rule-wipe swiss-only" />}

      <div className="toolbar">
        {scope !== "deleted" && scope !== "hidden" && (
          <div className="chip-row" role="group" aria-label="Show">
            {FILTERS.filter((f) => !(album?.kind === "smart" && f.value !== "all" && ["Videos", "Live", "Favorites"].includes(album.name)))
              .filter((f) => !(album && f.value === "noalbum") && !(album?.name === "Screenshots" && f.value === "screenshot"))
              .map((f) => (
                <button key={f.value} className="chip" onClick={() => togglePick(f.value)}
                  aria-pressed={f.value === "all" ? picks.length === 0 : picks.includes(f.value)}>
                  {f.icon}{f.label}
                </button>
              ))}
          </div>
        )}
        <button className="chip chip-fresh" aria-pressed={fresh} onClick={() => setFresh(!fresh)}
          title="Show only photos and videos that aren’t on this PC yet">
          <CloudDownload aria-hidden />Not on this PC
        </button>
        <div className="spacer" />
        <label className="search" style={{ width: 220 }}>
          <Search aria-hidden />
          <span className="sr-only">Search by file name</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search file names" />
        </label>
        <Segmented label="Sort by" value={sort === "date" ? "date" : "size"} onChange={(v) => setSort(v === "date" ? "date" : (VIEWS.get(`${scope}:size`)?.sort ?? "size"))}
          options={[
            { value: "date", label: <span className="sort-opt" title="Sort by date, newest at the bottom"><CalendarDays aria-hidden size={15} />Date</span> },
            { value: "size", label: <span className="sort-opt" title="Sort by size, largest first"><ArrowDownWideNarrow aria-hidden size={15} />Size</span> },
          ]}
        />
        {sort !== "date" && (
          <button className="btn btn-sm btn-quiet size-dir" onClick={() => {
            const next = sort === "size" ? "size-asc" : "size";
            VIEWS.set(`${scope}:size`, { picks: [], fresh: false, query: "", sort: next });
            setSort(next);
          }} title={sort === "size" ? "Showing largest first. Click for smallest first." : "Showing smallest first. Click for largest first."}>
            {sort === "size" ? <ArrowDownWideNarrow aria-hidden size={15} /> : <ArrowUpNarrowWide aria-hidden size={15} />}
            {sort === "size" ? "Largest first" : "Smallest first"}
          </button>
        )}
        <label className="seg zoom-slider" title="Thumbnail size">
          <ZoomOut aria-hidden size={15} />
          <input type="range" min={TILE_MIN} max={TILE_MAX} step={4} value={tile} aria-label="Thumbnail size"
            onChange={(e) => setTile(Number(e.target.value))}
            style={{ ["--fill" as string]: `${((tile - TILE_MIN) / (TILE_MAX - TILE_MIN)) * 100}%` }} />
          <ZoomIn aria-hidden size={15} />
        </label>
      </div>

      <div className="grid-wrap">
        <PhotoGrid scope={scope} kind={kind} search={search} fresh={fresh} sort={sort} tile={tile} onVisibleYm={setVisibleYm} handleRef={grid} />
        {years.length > 1 && sort === "date" && (
          <nav className="scrubber" aria-label="Jump to year">
            {years.map(([y, ym]) => (
              <button key={y} className="scrub-year" data-current={visibleYm != null && Math.floor(visibleYm / 100) === y}
                data-picked={coarseCovers(sel, scope, ym)} onClick={() => grid.current?.scrollToYm(ym)}>
                {y}
              </button>
            ))}
          </nav>
        )}
        {visibleYm && <div className="float-month num" aria-hidden>{ymShort(visibleYm)}</div>}
      </div>
    </div>
  );
}

function HiddenLock({ count }: { count: number }) {
  const unlock = useApp((s) => s.unlockHidden);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tryUnlock = async () => {
    setBusy(true);
    const res = await windowsHello("Unlock your Hidden album in Astryx");
    setBusy(false);
    if (res === "verified") unlock(true);
    else if (res === "unavailable" || res === "disabled") {
      // No Windows Hello on this PC: open it, but say there was no check.
      unlock(true);
      useApp.getState().toast("Windows Hello isn't set up on this PC, so Hidden opened without a check.", "info");
    } else if (res === "canceled") setMsg("Unlock cancelled.");
    else setMsg("Windows Hello couldn’t confirm it’s you. Try again.");
  };
  return (
    <div className="page">
      <div className="lock-wrap">
        <Empty
          icon={<motion.span initial={{ rotate: -12 }} animate={{ rotate: 0 }} transition={{ type: "spring", stiffness: 260, damping: 12 }}><Lock /></motion.span>}
          title="Hidden is locked"
          text={`${num(count)} hidden item${count === 1 ? "" : "s"}. Unlock with Windows Hello (face, fingerprint or PIN) to see them.`}
          action={
            <div className="stack" style={{ alignItems: "center", marginTop: 6 }}>
              <button className="btn btn-primary btn-lg" onClick={tryUnlock} disabled={busy}>
                <Fingerprint aria-hidden /> Unlock Hidden
              </button>
              {msg && <span className="small" role="status" style={{ color: "var(--bad)" }}>{msg}</span>}
            </div>
          }
        />
      </div>
    </div>
  );
}
