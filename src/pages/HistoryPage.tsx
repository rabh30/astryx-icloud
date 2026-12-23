import { CheckCircle2, ChevronDown, CircleSlash, FileDown, FolderOpen, History, RotateCcw, Trash2, XCircle } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Empty } from "../components/ui";
import { call, EngineError } from "../lib/engine";
import { bytes, dateTime, duration, num } from "../lib/format";
import { openFolder, pickSaveFile, revealFile } from "../lib/native";
import type { JobFailure, JobSnapshot } from "../lib/types";
import { useApp } from "../store/app";

export function HistoryPage() {
  const jobs = useApp((s) => s.jobs);
  const list = Object.values(jobs).filter((j) => ["done", "cancelled", "failed"].includes(j.status))
    .sort((a, b) => (b.finished ?? b.created) - (a.finished ?? a.created));
  const total = list.reduce((acc, j) => acc + j.doneBytes, 0);

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1 className="page-title">History</h1>
          <div className="sub num">{list.length ? `${num(list.length)} finished downloads, ${bytes(total)} saved in all` : "Finished downloads appear here."}</div>
        </div>
      </div>
      <div className="page-scroll scroll">
        {list.length === 0 ? <Empty icon={<History />} title="No finished downloads yet" text="When a download finishes, you’ll find its report and any files to retry here." />
          : <div className="panel">{list.map((j) => <HistoryRow key={j.id} job={j} />)}</div>}
      </div>
    </div>
  );
}

function HistoryRow({ job }: { job: JobSnapshot }) {
  const toast = useApp((s) => s.toast);
  const go = useApp((s) => s.go);
  const [open, setOpen] = useState(false);
  const [failures, setFailures] = useState<JobFailure[] | null>(null);
  const ok = job.status === "done" && job.failedItems === 0;
  const Icon = job.status === "cancelled" ? CircleSlash : ok ? CheckCircle2 : XCircle;
  const color = job.status === "cancelled" ? "var(--text-3)" : ok ? "var(--good)" : "var(--warn)";

  const expand = async () => {
    setOpen(!open);
    if (!failures && job.failedItems > 0) setFailures(await call<JobFailure[]>("jobs.failures", { id: job.id }).catch(() => []));
  };
  const exportReport = async () => {
    const path = await pickSaveFile(`Astryx report ${new Date((job.finished ?? job.created) * 1000).toISOString().slice(0, 10)}.csv`);
    if (!path) return;
    try {
      await call("jobs.exportReport", { id: job.id, path });
      toast("Report saved.", "good", { label: "Show", run: () => void revealFile(path) });
    } catch (e) { toast((e as EngineError).message, "bad"); }
  };

  return (
    <div className="job-row" style={{ flexDirection: "column", alignItems: "stretch" }}>
      <div className="row" style={{ gap: 14 }}>
        <Icon style={{ color, flex: "none" }} aria-hidden />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="ellipsis" style={{ fontWeight: 700 }}>{job.title}</div>
          <div className="small faint num">
            {dateTime(job.finished ?? job.created)}, {num(job.doneItems - job.skippedItems)} downloaded, {num(job.skippedItems)} already there
            {job.failedItems ? `, ${num(job.failedItems)} failed` : ""}, {bytes(job.doneBytes)} in {duration(job.elapsed)}
          </div>
        </div>
        <span className={`badge ${job.status === "cancelled" ? "badge-plain" : ok ? "badge-good" : "badge-warn"}`}>
          {job.status === "cancelled" ? "Stopped" : ok ? "Complete" : "Needs a retry"}
        </span>
        <button className="icon-btn" aria-label="Open folder" title="Open folder" onClick={() => void openFolder(job.dest)}><FolderOpen /></button>
        <button className="icon-btn" aria-label="More" title="More" aria-expanded={open} onClick={() => void expand()}>
          <motion.span animate={{ rotate: open ? 180 : 0 }} style={{ display: "grid" }}><ChevronDown /></motion.span>
        </button>
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: "hidden" }}>
            <div className="row" style={{ paddingTop: 12, flexWrap: "wrap" }}>
              {job.failedItems > 0 && (
                <button className="btn btn-primary btn-sm" onClick={async () => {
                  try {
                    await call("jobs.retryFailed", { id: job.id });
                  } catch (e) {
                    toast((e as EngineError).message, "bad");
                    return;
                  }
                  toast(`Retrying ${job.failedItems === 1 ? "1 file" : `${num(job.failedItems)} files`}.`, "info");
                  go("transfers");
                }}><RotateCcw aria-hidden /> Retry {num(job.failedItems)} failed</button>
              )}
              <button className="btn btn-sm" onClick={() => void exportReport()}><FileDown aria-hidden /> Save report (CSV)</button>
              <button className="btn btn-sm btn-quiet btn-danger" onClick={() => void call("jobs.remove", { id: job.id })}>
                <Trash2 aria-hidden /> Remove from history
              </button>
              <span className="small faint grow" style={{ textAlign: "right" }}>Removing keeps your downloaded files.</span>
            </div>
            {failures && failures.length > 0 && (
              <div style={{ marginTop: 10 }}>
                {failures.slice(0, 50).map((f) => (
                  <div key={f.seq} className="err-row">
                    <XCircle size={15} style={{ color: "var(--bad)", flex: "none" }} aria-hidden />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="ellipsis" style={{ fontWeight: 650 }}>{f.path}</div>
                      <div className="faint">{f.error} ({f.attempts} tries)</div>
                    </div>
                  </div>
                ))}
                {failures.length > 50 && <p className="small faint">And {num(failures.length - 50)} more in the report.</p>}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
