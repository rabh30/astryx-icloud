import { Album as AlbumIcon, FolderClosed, Users } from "lucide-react";
import { motion } from "motion/react";
import { Thumb } from "../components/Thumb";
import { toggleScope } from "../features/library/selection";
import { Check3, Empty, Segmented } from "../components/ui";
import { bytes, num, plural } from "../lib/format";
import type { AlbumInfo } from "../lib/types";
import { useApp } from "../store/app";
import { useState } from "react";

const GROUPS = [
  { value: "user", label: "My albums" },
  { value: "smart", label: "Media types" },
  { value: "shared", label: "Shared" },
] as const;

export function AlbumsPage({ initial }: { initial?: string }) {
  const albums = useApp((s) => s.albums);
  const sel = useApp((s) => s.sel);
  const settings = useApp((s) => s.settings);
  const go = useApp((s) => s.go);
  const updateSel = useApp((s) => s.updateSel);
  const [group, setGroup] = useState<"user" | "smart" | "shared">(initial === "shared" ? "shared" : "user");

  const list = albums.filter((a) => (group === "user" ? a.kind === "user" || a.kind === "folder" : a.kind === group) && (a.count > 0 || a.kind === "shared")
    && !["Hidden", "Recently Deleted", "Library"].includes(a.name));
  const pickedCount = list.filter((a) => sel.albums.has(a.id)).length;

  return (
    <div className="page">
      <div className="page-head">
        <div className="grow">
          <h1 className="page-title">Albums</h1>
          <div className="sub">{settings?.layout === "album"
            ? "Tick albums to download. Each album is saved in its own folder."
            : "Tick albums to download. To save each album in its own folder, set Folder layout to By album in Settings."}</div>
        </div>
        <Segmented label="Album type" value={group} onChange={setGroup} options={GROUPS.map((g) => ({ value: g.value, label: g.label }))} />
      </div>
      <div className="toolbar">
        <span className="faint small num">{num(list.length)} albums{pickedCount ? `, ${pickedCount} selected` : ""}</span>
        <div className="spacer" />
        {list.length > 0 && (
          <button className="btn btn-sm" onClick={() => updateSel((s) => {
            const all = list.every((a) => s.albums.has(a.id));
            list.forEach((a) => (all ? s.albums.delete(a.id) : s.albums.add(a.id)));
          })}>{list.every((a) => sel.albums.has(a.id)) ? "Clear" : "Select all albums"}</button>
        )}
      </div>
      <div className="page-scroll scroll">
        {list.length === 0 ? (
          <Empty icon={group === "shared" ? <Users /> : <AlbumIcon />}
            title={group === "shared" ? "No shared albums" : "No albums here"}
            text={group === "shared" ? "Albums other people share with you appear here." : "Albums you make in Photos show up here after the library is read."} />
        ) : (
          <motion.div className="album-grid" initial="hidden" animate="show" variants={{ hidden: {}, show: { transition: { staggerChildren: 0.03 } } }}>
            {list.map((a) => <AlbumCard key={a.id} album={a} picked={sel.albums.has(a.id) || (sel.all && a.kind !== "shared")}
              onOpen={() => go("album", a.id)}
              onPick={() => {
                const on = sel.albums.has(a.id) || (sel.all && a.kind !== "shared");
                // Unticking an album that came with "Whole library" keeps the rest of the library picked.
                void toggleScope(`album:${a.id}`, "all", !on);
              }} />)}
          </motion.div>
        )}
      </div>
    </div>
  );
}

function AlbumCard({ album, picked, onOpen, onPick }: { album: AlbumInfo; picked: boolean; onOpen: () => void; onPick: () => void }) {
  return (
    <motion.div className="album-card" data-picked={picked}
      variants={{ hidden: { opacity: 0, y: 12 }, show: { opacity: 1, y: 0 } }}>
      <span className="check-corner"><Check3 on={picked} label={`Select ${album.name}`} onClick={onPick} /></span>
      <button onClick={onOpen} aria-label={`Open ${album.name}`} style={{ textAlign: "left" }}>
        <div className="album-cover">
          {album.cover ? <Thumb id={album.cover} className="cov-fill" /> : <span className="ph-icon"><FolderClosed /></span>}
        </div>
        <div className="album-name ellipsis" style={{ marginTop: 8 }}>{album.name === "Live" ? "Live Photos" : album.name}</div>
        <div className="album-meta num">{plural(album.count, "item")}, {bytes(album.bytes)}</div>
      </button>
    </motion.div>
  );
}
