import { ArrowDownToLine, CalendarRange, CloudDownload, FolderOpen, Images, Pause, Play, RefreshCw, Video } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { Thumb } from "../components/Thumb";
import { Check3, CountUp, Progress, Spinner } from "../components/ui";
import { toggleScope } from "../features/library/selection";
import { ReadingShow } from "../features/reading/ReadingShow";
import { call } from "../lib/engine";
import { bytes, duration, num, plural, relative, speed } from "../lib/format";
import { useApp } from "../store/app";

const stagger = { hidden: {}, show: { transition: { staggerChildren: 0.045 } } };
const rise = { hidden: { opacity: 0, y: 14 }, show: { opacity: 1, y: 0, transition: { type: "spring" as const, stiffness: 260, damping: 26 } } };

export function OverviewPage() {
  const summary = useApp((s) => s.summary);
  const sync = useApp((s) => s.sync);
  const account = useApp((s) => s.account);
  const sel = useApp((s) => s.sel);
  const jobs = useApp((s) => s.jobs);
  const go = useApp((s) => s.go);
  const updateSel = useApp((s) => s.updateSel);
  const startSync = useApp((s) => s.startSync);
  const setReview = useApp((s) => s.setReview);
  const readingStyle = useApp((s) => s.settings?.readingAnimation ?? "years");

  const active = Object.values(jobs).find((j) => j.status === "running")
    ?? Object.values(jobs).find((j) => (j.status === "paused" || j.status === "queued"));
  const syncing = sync?.running;
  const quick = sync?.mode === "quick";
  const libBytes = summary?.bytes ?? 0;
  const extra = (summary?.hidden.bytes ?? 0) + (summary?.deleted.bytes ?? 0);
  const used = account.storageUsed ?? 0;
  const other = Math.max(0, used - libBytes - extra);
  const total = Math.max(1, libBytes + extra + other);
  const [value, unit] = bytes(libBytes).split(" ");

  const segments = [
    { label: "Photos & videos", v: libBytes, c: "var(--accent)" },
    { label: "Hidden & deleted", v: extra, c: "color-mix(in oklab, var(--accent) 45%, var(--warn))" },
    { label: "Drive, backups & other", v: other, c: "color-mix(in oklab, var(--text) 25%, transparent)" },
  ].filter((s) => s.v > 0);

  // One-click downloads start from a clean selection, so nothing picked earlier rides along.
  const fresh = () => useApp.getState().clearSel();
  const downloadAll = async () => {
    fresh();
    await toggleScope("library", "all", true);
    setReview(true);
  };
  const thisYear = summary?.years[0];

  return (
    <div className="page">
      <div className="page-scroll scroll">
        <motion.div variants={stagger} initial="hidden" animate="show">
          <motion.div variants={rise} className="page-head" style={{ padding: "0 0 18px" }}>
            <div className="grow">
              <h1 className="page-title">{greeting()}{account.name ? `, ${account.name.split(" ")[0]}` : ""}</h1>
              <div className="sync-line">
                {syncing ? (
                  <><span className="live-dot" style={{ background: "var(--accent)" }} />
                    {quick ? "Checking for new photos…" : sync?.phase === "albums" ? "Reading albums…" : `Reading your library: ${num(sync?.done ?? 0)}${sync?.total ? ` of ${num(sync.total)}` : ""} items`}</>
                ) : (
                  <><span className="live-dot" />Library checked {relative(summary?.lastSync)}</>
                )}
                {!syncing && (
                  <button className="btn btn-sm btn-quiet" onClick={() => void startSync()}><RefreshCw aria-hidden /> Check again</button>
                )}
              </div>
            </div>
          </motion.div>

          <AnimatePresence initial={false}>
            {syncing && !quick && readingStyle !== "off" && (
              <motion.div key="reading" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }} style={{ overflow: "hidden" }}>
                <ReadingShow style={readingStyle} />
              </motion.div>
            )}
          </AnimatePresence>

          <div className="ov-hero">
            <motion.section variants={rise} className="panel hero-card" aria-label="Library size">
              <div className="label">Photos and videos in iCloud</div>
              {!summary?.count && (syncing || !summary?.lastSync) ? (
                <div style={{ marginTop: 14 }}>
                  <div style={{ fontSize: 22, fontWeight: 800 }}>Reading your library…</div>
                  <p className="muted small" style={{ marginTop: 6 }}>
                    {sync?.total ? `${num(sync.done ?? 0)} of ${num(sync.total)} items so far. ` : ""}
                    Sizes and counts appear here as soon as it's done. You can browse while it reads.
                  </p>
                </div>
              ) : <>
              <div style={{ marginTop: 10 }}>
                <span className="hero-big num"><CountUp value={Number(value) || 0} format={(n) => (Number(value) % 1 ? n.toFixed(1) : String(Math.round(n)))} /></span>
                <span className="hero-unit">{unit}</span>
              </div>
              <div className="bar-stack" aria-hidden>
                {segments.map((s) => <span key={s.label} style={{ flexGrow: s.v / total, background: s.c }} />)}
              </div>
              <div className="legend">
                {segments.map((s) => <span key={s.label}><i style={{ background: s.c }} />{s.label} <b className="num">{bytes(s.v)}</b></span>)}
              </div>
              <div className="hero-split">
                <div><div className="k">Photos</div><div className="v num"><CountUp value={summary?.photos ?? 0} /></div></div>
                <div><div className="k">Videos</div><div className="v num"><CountUp value={summary?.videos ?? 0} /></div></div>
                <div><div className="k">Years</div><div className="v num">{summary?.years.length ?? 0}</div></div>
                {(summary?.hidden.count ?? 0) > 0 && <div><div className="k">Hidden</div><div className="v num">{num(summary!.hidden.count)}</div></div>}
              </div>
              </>}
            </motion.section>

            <motion.section variants={rise} className="panel hero-card" aria-label="Downloads">
              {active ? (
                <>
                  <div className="row"><div className="label grow">{active.status === "running" ? "Downloading now" : active.status === "queued" ? "Waiting to start" : "Paused"}</div>
                    {active.status === "running" ? <Spinner label="Downloading" /> : null}</div>
                  <div className="ellipsis" style={{ fontWeight: 750, fontSize: 18, marginTop: 8 }}>{active.title}</div>
                  <div className="hero-big num" style={{ fontSize: 46, marginTop: 12 }}>
                    <CountUp value={active.totalBytes ? (active.doneBytes / active.totalBytes) * 100 : 0} format={(n) => `${Math.floor(n)}%`} />
                  </div>
                  <div style={{ marginTop: 12 }}><Progress value={active.totalBytes ? active.doneBytes / active.totalBytes : 0} live={active.status === "running"} label="Download progress" /></div>
                  <div className="row small muted num" style={{ marginTop: 8, justifyContent: "space-between" }}>
                    <span>{bytes(active.doneBytes)} of {bytes(active.totalBytes)}</span>
                    <span>{active.status === "running" ? `${speed(active.speed)}, ${duration(active.eta)} left` : active.note ?? ""}</span>
                  </div>
                  <div className="row" style={{ marginTop: "auto", paddingTop: 16 }}>
                    <button className="btn btn-primary" onClick={() => go("transfers")}>Open downloads</button>
                    {active.status === "running"
                      ? <button className="btn" onClick={() => void call("jobs.pause", { id: active.id })}><Pause aria-hidden /> Pause</button>
                      : <button className="btn" onClick={() => void call("jobs.resume", { id: active.id })}><Play aria-hidden /> Resume</button>}
                  </div>
                </>
              ) : (
                <>
                  <div className="label">Get started</div>
                  <h2 style={{ fontSize: 24, fontWeight: 800, marginTop: 8, lineHeight: 1.15 }}>Bring your whole library home</h2>
                  <p className="muted" style={{ marginTop: 8 }}>
                    Download everything in original quality, or pick years, months, albums and single photos. Big downloads run in batches you can pause between.
                  </p>
                  <div className="row" style={{ marginTop: "auto", paddingTop: 18, flexWrap: "wrap" }}>
                    <button className="btn btn-primary btn-lg" onClick={() => void downloadAll()} disabled={!summary?.count}>
                      <ArrowDownToLine aria-hidden /> Download everything
                    </button>
                    <button className="btn btn-lg" onClick={() => go("library")}>Choose photos</button>
                  </div>
                </>
              )}
            </motion.section>
          </div>

          <motion.div variants={rise} className="quick" data-cols={summary?.fresh?.everDownloaded ? 4 : 3}>
            {summary?.fresh?.everDownloaded && (
              <button className="panel quick-btn quick-fresh" disabled={!summary.fresh.count}
                onClick={() => { fresh(); updateSel((s) => { s.fresh = true; }); setReview(true); }}>
                <CloudDownload aria-hidden /><b>New since last download</b>
                <span className="num">
                  {summary.fresh.count
                    ? `${plural(summary.fresh.count, "item")}, ${bytes(summary.fresh.bytes)}`
                    : "Everything is on this PC"}
                  {summary.fresh.lastDownload ? `. Last download ${relative(summary.fresh.lastDownload)}.` : ""}
                </span>
              </button>
            )}
            <button className="panel quick-btn" disabled={!thisYear} onClick={() => {
              if (!thisYear) return;
              fresh();
              updateSel((s) => s.years.add(thisYear.year));
              setReview(true);
            }}>
              <CalendarRange aria-hidden /><b>Just {thisYear?.year ?? "this year"}</b>
              <span className="num">{thisYear ? `${plural(thisYear.count, "item")}, ${bytes(thisYear.bytes)}` : "Nothing yet"}</span>
            </button>
            <button className="panel quick-btn" disabled={!summary?.videos} onClick={async () => { fresh(); await toggleScope("library", "video", true); setReview(true); }}>
              <Video aria-hidden /><b>All videos</b>
              <span className="num">{num(summary?.videos ?? 0)} videos, usually the biggest files</span>
            </button>
            <button className="panel quick-btn" onClick={() => go("drive")}>
              <FolderOpen aria-hidden /><b>iCloud Drive</b>
              <span>Documents, desktop folders and app files</span>
            </button>
          </motion.div>

          <motion.div variants={rise} className="section-gap section-row">
            <h2 className="section-title grow">By year</h2>
            <span className="faint small">Tick years to download them, or open one to pick photos.</span>
          </motion.div>
          <hr className="rule-wipe swiss-rule" />
          {!summary && <div style={{ padding: 40, display: "grid", placeItems: "center" }}><Spinner /></div>}
          <motion.div className="year-grid" variants={stagger}>
            {summary?.years.map((y) => {
              const picked = sel.all || sel.years.has(y.year);
              const partial = !picked && y.months.some((m) => sel.months.has(m.ym));
              return (
                <motion.div key={y.year} variants={rise} className="panel tile-card year-card" data-picked={picked}>
                  <button className="year-open" aria-label={`Open ${y.year}`} onClick={() => go("library", String(y.year))}>
                    <div className="year-covers">
                      {[0, 1, 2].map((i) => <Thumb key={i} id={y.covers[i]} className="cov" />)}
                    </div>
                  </button>
                  <span className="check-corner">
                    <Check3 on={picked} partial={partial} label={`Select ${y.year}`} onClick={() => updateSel((s) => {
                      if (s.all) {
                        s.all = false;
                        summary.years.forEach((o) => o.year !== y.year && s.years.add(o.year));
                      } else if (s.years.has(y.year)) s.years.delete(y.year);
                      else {
                        s.years.add(y.year);
                        y.months.forEach((m) => s.months.delete(m.ym));
                      }
                    })} />
                  </span>
                  <div className="year-body">
                    <div className="grow">
                      <div className="year-num num">{y.year}</div>
                      <div className="small muted num">{plural(y.count, "item")}, {bytes(y.bytes)}</div>
                    </div>
                    <Images aria-hidden size={18} className="faint" />
                  </div>
                </motion.div>
              );
            })}
          </motion.div>
        </motion.div>
      </div>
    </div>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
