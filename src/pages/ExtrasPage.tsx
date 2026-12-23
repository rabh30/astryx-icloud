import { CalendarDays, Contact, ListChecks } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { CountUp, Empty, Spinner, Switch } from "../components/ui";
import { call, EngineError } from "../lib/engine";
import type { Calendar, ReminderList } from "../lib/types";
import { useApp } from "../store/app";

interface Extras {
  contacts: number | null;
  calendars: Calendar[];
  reminders: ReminderList[];
  errors: { what: string; message: string }[];
}

export function ExtrasPage() {
  const sel = useApp((s) => s.sel);
  const updateSel = useApp((s) => s.updateSel);
  const [data, setData] = useState<Extras | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setError(null);
    setData(null);
    call<Extras>("extras.summary").then(setData).catch((e) => setError((e as EngineError).message));
  };
  useEffect(load, []);

  const errFor = (what: string) => data?.errors.find((e) => e.what === what)?.message;

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1 className="page-title">Contacts, Calendars & Reminders</h1>
          <div className="sub">Saved as standard files that Outlook, Google and Apple apps can import: one .vcf for contacts, and one .ics per calendar or reminder list.</div>
        </div>
      </div>
      <div className="page-scroll scroll">
        {!data && !error && <div style={{ padding: 40, display: "grid", placeItems: "center" }}><Spinner /></div>}
        {error && <Empty icon={<Contact />} title="Couldn’t read contacts, calendars and reminders" text={error}
          action={<button className="btn" onClick={load}>Try again</button>} />}
        {data && (
          <motion.div className="extras-grid" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
            <section className="panel panel-pad" aria-label="Contacts">
              <div className="row"><Contact aria-hidden className="faint" /><h2 className="section-title grow">Contacts</h2>
                {data.contacts != null && <Switch label="Download contacts" checked={sel.contacts} onChange={(v) => updateSel((s) => { s.contacts = v; })} />}
              </div>
              {data.contacts != null ? (
                <>
                  <div className="big-stat num" style={{ marginTop: 18 }}><CountUp value={data.contacts} /></div>
                  <p className="muted">contacts, saved together as Contacts.vcf</p>
                </>
              ) : <p className="muted" style={{ marginTop: 12 }}>{errFor("contacts") ?? "Contacts aren’t available for this account."}</p>}
            </section>
            <ListPanel
              title="Calendars" icon={<CalendarDays aria-hidden className="faint" />}
              lists={data.calendars.map((c) => ({ guid: c.guid, title: c.title, color: c.color }))}
              detail={(t) => `${t}.ics, every event from all years`}
              empty={errFor("calendars") ?? "No calendars found."}
              picked={sel.calendars}
              onChange={(fn) => updateSel((s) => fn(s.calendars))}
            />
            <ListPanel
              title="Reminders" icon={<ListChecks aria-hidden className="faint" />}
              lists={data.reminders}
              detail={(t, n) => `${t}.ics${n != null ? `, ${n} reminder${n === 1 ? "" : "s"}` : ""}, done ones included`}
              empty={errFor("reminders") ?? "No reminder lists found."}
              picked={sel.reminders}
              onChange={(fn) => updateSel((s) => fn(s.reminders))}
            />
          </motion.div>
        )}
      </div>
    </div>
  );
}

/** A list of calendars or reminder lists, each with its own switch. */
function ListPanel({ title, icon, lists, detail, empty, picked, onChange }: {
  title: string; icon: React.ReactNode;
  lists: { guid: string; title: string; color: string; count?: number }[];
  detail: (title: string, count?: number) => string; empty: string;
  picked: Set<string>; onChange: (fn: (set: Set<string>) => void) => void;
}) {
  const all = lists.length > 0 && lists.every((c) => picked.has(c.guid));
  return (
    <section className="panel panel-pad" aria-label={title}>
      <div className="row">{icon}<h2 className="section-title grow">{title}</h2>
        {lists.length > 0 && (
          <button className="btn btn-sm" onClick={() => onChange((set) => {
            lists.forEach((c) => (all ? set.delete(c.guid) : set.add(c.guid)));
          })}>{all ? "Clear" : "Select all"}</button>
        )}
      </div>
      <div style={{ marginTop: 10 }}>
        {lists.length === 0 && <p className="muted">{empty}</p>}
        {lists.map((c) => (
          <div key={c.guid} className="cal-row">
            <span className="cal-dot" style={{ background: c.color || "var(--accent)" }} aria-hidden />
            <div className="grow">
              <div style={{ fontWeight: 650 }}>{c.title}</div>
              <div className="small faint">{detail(c.title, c.count)}</div>
            </div>
            <Switch label={`Download ${c.title}`} checked={picked.has(c.guid)}
              onChange={(v) => onChange((set) => { if (v) set.add(c.guid); else set.delete(c.guid); })} />
          </div>
        ))}
      </div>
    </section>
  );
}
