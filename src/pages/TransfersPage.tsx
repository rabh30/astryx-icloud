import { AlertTriangle, CheckCircle2, CircleSlash, Download, FolderOpen, Gauge, Pause, Play, RotateCcw, Timer, X, Zap } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { CountUp, Dialog, Empty, Progress, Sparkline, Switch } from "../components/ui";
import { call } from "../lib/engine";
import { bytes, duration, num, speed } from "../lib/format";
import { openFolder } from "../lib/native";
import type { JobBatch, JobSnapshot } from "../lib/types";
import { useApp } from "../store/app";

export function TransfersPage() {
  const jobs = useApp((s) => s.jobs);
  const go = useApp((s) => s.go);
  const list = Object.values(jobs).sort((a, b) => b.created - a.created);
  const open = list.filter((j) => ["running", "paused", "queued"].includes(j.status));
  const [focus, setFocus] = useState<string | null>(null);
  const current = open.find((j) => j.id === focus) ?? open.find((j) => j.status === "running") ?? open[0];
  const recent = list.find((j) => j.status === "done" && j.finished && Date.now() / 1000 - j.finished < 6 * 3600);

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1 className="page-title">Downloads</h1>
          <div className="sub">Every file is written to a temporary name, checked, then renamed. Stopping halfway never leaves a broken photo.</div>
        </div>
        <button className="btn" onClick={() => go("history")}>History</button>
      </div>
      <div className="page-scroll scroll">
        {!current ? (
          recent ? <Finished job={recent} /> : (
            <Empty icon={<Download />} title="Nothing downloading" text="Pick photos, albums or Drive folders, then press Review download."
              action={<button className="btn btn-primary" onClick={() => go("library")}>Choose photos</button>} />
          )
        ) : (
          <div className="xfer-grid">
            <JobDetail job={current} />
            <div className="stack">
              <ActiveFiles job={current} />
              {open.length > 1 && (
                <section className="panel" aria-label="Queue">
                  <div className="set-card-title" style={{ padding: "14px 16px 4px" }}>Queue</div>
                  {open.map((j) => (
                    <button key={j.id} className="job-row" style={{ width: "100%", textAlign: "left" }} onClick={() => setFocus(j.id)} aria-current={j.id === current.id}>
                      <div className="grow">
                        <div className="ellipsis" style={{ fontWeight: 650 }}>{j.title}</div>
                        <div className="small faint num">{bytes(j.totalBytes)}, {statusText(j)}</div>
                      </div>
                      <span className="num small">{j.totalBytes ? Math.floor((j.doneBytes / j.totalBytes) * 100) : 0}%</span>
                    </button>
                  ))}
                </section>
              )}
              <RecentErrors job={current} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Finished({ job }: { job: JobSnapshot }) {
  const go = useApp((s) => s.go);
  const clean = job.failedItems === 0;
  return (
    <motion.section className="panel xfer-hero" style={{ maxWidth: 720 }} aria-label="Finished download"
      initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: "spring", stiffness: 260, damping: 24 }}>
      <motion.div initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 300, damping: 14, delay: 0.1 }}
        className="empty-icon" style={{ background: clean ? "var(--good-soft)" : "var(--warn-soft)", color: clean ? "var(--good)" : "var(--warn)" }}>
        {clean ? <CheckCircle2 /> : <AlertTriangle />}
      </motion.div>
      <h2 style={{ fontSize: 26, fontWeight: 800, marginTop: 10 }}>{clean ? "All done" : "Done, with a few to retry"}</h2>
      <p className="muted" style={{ marginTop: 6 }}>
        {job.title}: {num(job.doneItems - job.skippedItems)} files downloaded{job.skippedItems ? `, ${num(job.skippedItems)} already there` : ""}
        {job.failedItems ? `, ${num(job.failedItems)} couldn’t be downloaded` : ""}. {bytes(job.doneBytes)} in {duration(job.elapsed)}.
      </p>
      <button className="saved-to" onClick={() => void openFolder(job.dest)} title="Open in File Explorer">
        <FolderOpen aria-hidden />
        <span className="saved-to-text">
          <span className="small faint">Saved to</span>
          <span className="saved-to-path">{job.dest}</span>
        </span>
      </button>
      <div className="row" style={{ marginTop: 20, flexWrap: "wrap" }}>
        <button className="btn btn-primary btn-lg" onClick={() => void openFolder(job.dest)}><FolderOpen aria-hidden /> Open folder</button>
        {job.failedItems > 0 && <button className="btn btn-lg" onClick={() => void call("jobs.retryFailed", { id: job.id })}><RotateCcw aria-hidden /> Retry failed</button>}
        <button className="btn btn-quiet" onClick={() => go("library")}>Download more</button>
      </div>
    </motion.section>
  );
}

function statusText(j: JobSnapshot) {
  return j.status === "running" ? "downloading" : j.status === "queued" ? "waiting" : j.status === "paused" ? "paused" : j.status;
}

function JobDetail({ job }: { job: JobSnapshot }) {
  const [batches, setBatches] = useState<JobBatch[]>([]);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const frac = job.totalBytes ? job.doneBytes / job.totalBytes : 0;
  const running = job.status === "running";

  useEffect(() => {
    let live = true;
    const load = () => call<JobBatch[]>("jobs.batches", { id: job.id }).then((b) => live && setBatches(b)).catch(() => {});
    void load();
    const t = window.setInterval(load, running ? 2500 : 10000);
    return () => { live = false; window.clearInterval(t); };
  }, [job.id, job.batch.n, running]);

  const b = job.batch;
  const batchFrac = b.bytes ? b.doneBytes / b.bytes : 0;

  return (
    <motion.section className="panel xfer-hero" aria-label="Current download" layout>
      <div className="xfer-top">
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row">
            <span className={`badge ${running ? "" : job.status === "paused" ? "badge-warn" : "badge-plain"}`}>
              {running ? <><span className="live-dot" style={{ background: "var(--accent)", width: 6, height: 6 }} /> Downloading</> : job.status === "paused" ? "Paused" : "Waiting"}
            </span>
            {job.throttled && <span className="badge badge-warn"><Timer aria-hidden /> iCloud asked us to slow down</span>}
          </div>
          <h2 className="ellipsis" style={{ fontSize: 22, fontWeight: 800, marginTop: 10 }}>{job.title}</h2>
          <button className="small faint ellipsis" style={{ display: "block", maxWidth: "100%", textAlign: "left" }} onClick={() => void openFolder(job.dest)} title="Open folder">
            <FolderOpen size={13} style={{ verticalAlign: -2, marginRight: 6 }} aria-hidden />{job.dest}
          </button>
        </div>
        <div className="xfer-pct num"><CountUp value={frac * 100} format={(n) => `${Math.floor(n)}%`} /></div>
      </div>

      <div style={{ marginTop: 18 }}><Progress value={frac} live={running} label="Overall progress" /></div>
      <div className="row small muted num" style={{ justifyContent: "space-between", marginTop: 8 }}>
        <span>{bytes(job.doneBytes)} of {bytes(job.totalBytes)}</span>
        <span>{num(job.doneItems)} of {num(job.totalItems)} files</span>
      </div>

      <div className="xfer-stats">
        <div><div className="k"><Zap size={12} aria-hidden /> Speed</div><div className="v num">{running ? speed(job.speed) : "—"}</div></div>
        <div><div className="k"><Timer size={12} aria-hidden /> Time left</div><div className="v num">{running ? duration(job.eta) : "—"}</div></div>
        <div><div className="k"><Gauge size={12} aria-hidden /> At once</div><div className="v num">{running ? `${job.effectiveConcurrency} of ${job.concurrency}` : "—"}</div></div>
        <div><div className="k"><CheckCircle2 size={12} aria-hidden /> Skipped</div><div className="v num">{num(job.skippedItems)}</div></div>
      </div>

      <div style={{ marginTop: 14 }}><Sparkline values={job.speedHistory} /></div>

      {b.count > 1 && (
        <div style={{ marginTop: 10 }}>
          <div className="row">
            <div className="grow">
              <div style={{ fontWeight: 750 }}>Batch {b.n} of {b.count}{b.label && !b.label.startsWith("Batch") ? `: ${b.label}` : ""}</div>
              <div className="small faint num">{b.range} {num(b.doneItems)} of {num(b.items)} files</div>
            </div>
            <label className="row small" style={{ gap: 8 }}>
              <span>Pause after each batch</span>
              <Switch label="Pause after each batch" checked={job.pauseEach} onChange={(v) => void call("jobs.setPauseEach", { id: job.id, on: v })} />
            </label>
          </div>
          <div style={{ marginTop: 8 }}><Progress value={batchFrac} label="Batch progress" /></div>
          <div className="batch-strip" role="list" aria-label="Batches">
            {batches.map((x) => (
              <div key={x.n} role="listitem" className="batch-cell" data-state={x.state} data-current={x.n === b.n} data-failed={x.failedFiles > 0}
                title={`Batch ${x.n}: ${x.label}, ${num(x.files)} files, ${bytes(x.bytes)}${x.failedFiles ? `, ${x.failedFiles} failed` : ""}`}>
                <span style={{ transform: `scaleX(${x.files ? x.doneFiles / x.files : 0})` }} />
              </div>
            ))}
          </div>
        </div>
      )}

      <AnimatePresence>
        {job.note && job.status === "paused" && (
          <motion.div className="note-banner" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <AlertTriangle aria-hidden /><span className="grow">{job.note}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="row" style={{ marginTop: 20 }}>
        {running
          ? <button className="btn btn-lg" onClick={() => void call("jobs.pause", { id: job.id })}><Pause aria-hidden /> Pause</button>
          : <button className="btn btn-primary btn-lg" onClick={() => void call("jobs.resume", { id: job.id })}>
            <Play aria-hidden /> {job.note?.startsWith("Paused after batch") ? `Start batch ${b.n}` : "Resume"}</button>}
        <button className="btn btn-quiet" onClick={() => void openFolder(job.dest)}><FolderOpen aria-hidden /> Open folder</button>
        <div className="grow" />
        <button className="btn btn-quiet btn-danger" onClick={() => setConfirmCancel(true)}><X aria-hidden /> Stop download</button>
      </div>
      {job.failedItems > 0 && (
        <div className="note-banner" style={{ marginTop: 14 }}>
          <AlertTriangle aria-hidden />
          <span className="grow">{num(job.failedItems)} file{job.failedItems === 1 ? "" : "s"} couldn’t be downloaded after several tries. You can retry them when this finishes.</span>
        </div>
      )}

      <Dialog open={confirmCancel} onClose={() => setConfirmCancel(false)} title="Stop this download?"
        actions={<>
          <button className="btn" onClick={() => setConfirmCancel(false)}>Keep downloading</button>
          <button className="btn btn-primary" onClick={() => { setConfirmCancel(false); void call("jobs.cancel", { id: job.id }); }}>Stop download</button>
        </>}>
        Files already saved stay in {job.dest}. Anything half-downloaded is removed. You can start again later and Astryx skips what you already have.
      </Dialog>
    </motion.section>
  );
}

function ActiveFiles({ job }: { job: JobSnapshot }) {
  return (
    <section className="panel panel-pad" aria-label="Files downloading now">
      <div className="row"><h3 className="section-title grow">Now downloading</h3><span className="faint small num">{job.active.length}</span></div>
      <div style={{ marginTop: 6 }}>
        {job.active.length === 0 && <p className="muted small" style={{ padding: "10px 0" }}>{job.status === "running" ? "Getting the next files ready…" : "Nothing right now."}</p>}
        {job.active.slice(0, 8).map((f) => (
          <div key={`${f.slot}-${f.rel}`} className="active-file">
            <span className="ellipsis small" style={{ fontWeight: 650 }}>{f.name}</span>
            <span className="small faint num">{bytes(f.size)}</span>
            <Progress value={f.size ? f.done / f.size : 0} label={`${f.name} progress`} />
          </div>
        ))}
      </div>
    </section>
  );
}

function RecentErrors({ job }: { job: JobSnapshot }) {
  if (!job.recentErrors.length) return null;
  return (
    <section className="panel panel-pad" aria-label="Recent problems">
      <h3 className="section-title">Recent hiccups</h3>
      <p className="small faint" style={{ marginTop: 2 }}>Most fix themselves: Astryx waits and tries again.</p>
      <div style={{ marginTop: 8 }}>
        {job.recentErrors.slice(-6).reverse().map((e, i) => (
          <div key={i} className="err-row">
            {e.retrying ? <RotateCcw size={15} style={{ color: "var(--warn)", flex: "none" }} aria-label="Retrying" /> : <CircleSlash size={15} style={{ color: "var(--bad)", flex: "none" }} aria-label="Gave up" />}
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="ellipsis" style={{ fontWeight: 650 }}>{e.name}</div>
              <div className="faint">{e.message}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
