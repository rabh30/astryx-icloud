import {
  Album, Aperture, ChevronDown, Camera, Clock, Contact, Download, EyeOff, FolderOpen, Gauge, Heart, History, Images, LayoutGrid,
  Layers, PanelsTopLeft, Settings, Smartphone, Timer, Trash2, Users, Video, type LucideIcon,
} from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { bytes, maskId, num } from "../../lib/format";
import { useApp, type PageId } from "../../store/app";
import { Ring } from "../ui";
import { useUpdates } from "../../store/updates";

const SMART_ICONS: Record<string, LucideIcon> = {
  Favorites: Heart, Videos: Video, "Live Photos": Aperture, Live: Aperture, Screenshots: Smartphone,
  Panoramas: PanelsTopLeft, "Slo-mo": Timer, "Time-lapse": Clock, Bursts: Layers, Selfies: Camera,
};
const SMART_ORDER = ["Favorites", "Videos", "Live Photos", "Live", "Screenshots", "Panoramas", "Slo-mo", "Time-lapse", "Bursts", "Selfies"];

function NavItem({ icon: Icon, label, page, param, count, extra }: {
  icon: LucideIcon; label: string; page: PageId; param?: string; count?: number; extra?: React.ReactNode;
}) {
  const route = useApp((s) => s.route);
  const go = useApp((s) => s.go);
  const active = route.page === page && (param === undefined || route.param === param)
    && !(page === "album" && route.param !== param);
  return (
    <button className="nav-item" aria-current={active ? "page" : undefined} onClick={() => go(page, param)} title={label}>
      {active && <motion.span layoutId="nav-active" className="nav-active" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
      <Icon aria-hidden />
      <span className="ellipsis">{label}</span>
      {extra ?? (count != null && <span className="count num">{num(count)}</span>)}
    </button>
  );
}

/** A sidebar section that folds away. Its open/closed state is remembered between launches. */
function NavGroup({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  const key = `astryx.nav.${id}`;
  const [open, setOpen] = useState(() => localStorage.getItem(key) !== "closed");
  const toggle = () => {
    setOpen((o) => {
      localStorage.setItem(key, o ? "closed" : "open");
      return !o;
    });
  };
  return (
    <div className="nav-group" data-open={open}>
      <button className="nav-heading nav-fold" aria-expanded={open} onClick={toggle}>
        <span>{label}</span>
        <ChevronDown aria-hidden className="nav-chev" />
      </button>
      <div className="nav-body">{children}</div>
    </div>
  );
}

export function Sidebar() {
  const albums = useApp((s) => s.albums);
  const summary = useApp((s) => s.summary);
  const account = useApp((s) => s.account);
  const jobs = useApp((s) => s.jobs);
  const go = useApp((s) => s.go);

  const smart = albums
    .filter((a) => a.kind === "smart" && SMART_ICONS[a.name] && (a.count > 0 || (a.icloud ?? 0) > 0))
    .sort((a, b) => SMART_ORDER.indexOf(a.name) - SMART_ORDER.indexOf(b.name));
  const ownAlbums = albums.filter((a) => a.kind === "user" && (a.count > 0 || (a.icloud ?? 0) > 0));
  const mine = ownAlbums.slice(0, 6);
  const running = Object.values(jobs).find((j) => j.status === "running")
    ?? Object.values(jobs).find((j) => j.status === "paused" || j.status === "queued");
  const runningFrac = running?.totalBytes ? running.doneBytes / running.totalBytes : 0;

  const used = account.storageUsed ?? 0;
  const total = account.storageTotal ?? 0;

  return (
    <nav className="sidebar" aria-label="Main">
      <div className="sidebar-scroll scroll">
        <div className="nav-group">
          <NavItem icon={Gauge} label="Overview" page="overview" />
          <NavItem icon={Images} label="Library" page="library" count={summary?.count} />
        </div>

        <NavGroup id="media" label="Media types">
          {smart.map((a) => (
            <NavItem key={a.id} icon={SMART_ICONS[a.name]} label={a.name === "Live" ? "Live Photos" : a.name} page="album" param={a.id} count={a.count} />
          ))}
          <NavItem icon={EyeOff} label="Hidden" page="hidden" count={summary?.hidden.count} />
          <NavItem icon={Trash2} label="Recently Deleted" page="deleted" count={summary?.deleted.count} />
        </NavGroup>

        <NavGroup id="albums" label="Albums">
          <NavItem icon={LayoutGrid} label="All albums" page="albums" count={ownAlbums.length > 6 ? ownAlbums.length : undefined} />
          {mine.map((a) => <NavItem key={a.id} icon={Album} label={a.name} page="album" param={a.id} count={a.count} />)}
          {albums.some((a) => a.kind === "shared") && <NavItem icon={Users} label="Shared albums" page="albums" param="shared" />}
        </NavGroup>

        <NavGroup id="icloud" label="iCloud">
          <NavItem icon={FolderOpen} label="iCloud Drive" page="drive" />
          <NavItem icon={Contact} label="Contacts & more" page="extras" />
        </NavGroup>

        <NavGroup id="astryx" label="Astryx">
          <NavItem
            icon={Download} label="Downloads" page="transfers"
            extra={running ? <span className="nav-ring"><Ring value={runningFrac} size={18} stroke={2.5} label={`${Math.round(runningFrac * 100)}% downloaded`} /></span> : undefined}
          />
          <NavItem icon={History} label="History" page="history" />
          <NavItem icon={Settings} label="Settings" page="settings" />
        </NavGroup>
      </div>

      <UpdateChip />

      <button className="account-card" onClick={() => go("settings", "account")} aria-label="Account and storage">
        <span className="avatar" aria-hidden>{(account.name || account.appleId || "?").slice(0, 1).toUpperCase()}</span>
        <span className="account-text grow" style={{ textAlign: "left", minWidth: 0 }}>
          <span className="ellipsis" style={{ display: "block", fontWeight: 700, fontSize: 13 }}>{account.name || "iCloud"}</span>
          <span className="ellipsis faint" style={{ display: "block", fontSize: 11.5 }}>
            {total ? `${bytes(used)} of ${bytes(total)}` : maskId(account.appleId)}
          </span>
          {total > 0 && <span className="storage-mini" style={{ display: "block" }}><div style={{ width: `${(used / total) * 100}%` }} /></span>}
        </span>
      </button>
    </nav>
  );
}

/** Shows when a newer version is waiting; opens Settings › Updates and about. */
function UpdateChip() {
  const { stage, found } = useUpdates();
  const go = useApp((s) => s.go);
  if (!found || !["available", "downloading", "ready"].includes(stage)) return null;
  const text = stage === "ready" ? `Restart to update to ${found.version}` : stage === "downloading" ? `Downloading ${found.version}…` : `Update to ${found.version} available`;
  return (
    <motion.button className="update-chip" onClick={() => go("settings", "updates")} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>
      <span className="update-dot" aria-hidden />
      <span className="ellipsis">{text}</span>
    </motion.button>
  );
}
