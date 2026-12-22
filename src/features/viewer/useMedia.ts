/**
 * Full-size files for the viewer. The engine answers media.open at once (ready, or loading) and
 * follows up with media.progress / media.ready / media.failed events. Paths already fetched this
 * session are remembered, so going back to a photo is instant.
 */
import { useEffect, useState } from "react";
import { call, fileSrc, onEngine } from "../../lib/engine";

export interface MediaState {
  state: "loading" | "ready" | "failed";
  src?: string;
  /** The original on this PC, when it has been downloaded. */
  local?: string | null;
  progress?: number;
  error?: string;
}

const ready = new Map<string, string>();
const locals = new Map<string, string | null>();
const subs = new Map<string, Set<(m: MediaState) => void>>();

function tell(id: string, m: MediaState) {
  subs.get(id)?.forEach((fn) => fn(m));
}

onEngine((ev) => {
  if (ev.name === "media.ready") {
    const src = fileSrc(ev.data.path);
    ready.set(ev.data.id, src);
    tell(ev.data.id, { state: "ready", src, local: locals.get(ev.data.id) });
  } else if (ev.name === "media.failed") {
    tell(ev.data.id, { state: "failed", error: ev.data.message });
  } else if (ev.name === "media.progress" && ev.data.total && !ready.has(ev.data.id)) {
    tell(ev.data.id, { state: "loading", progress: Math.min(1, ev.data.done / ev.data.total), local: locals.get(ev.data.id) });
  }
});

async function request(id: string): Promise<MediaState> {
  const r = await call<{ state: "ready" | "loading"; path?: string; local?: string | null }>("media.open", { id });
  locals.set(id, r.local ?? null);
  if (r.state === "ready" && r.path) {
    const src = fileSrc(r.path);
    ready.set(id, src);
    return { state: "ready", src, local: r.local };
  }
  // The media.ready event can arrive before this reply does; don't step back to "loading".
  if (ready.has(id)) return { state: "ready", src: ready.get(id), local: r.local };
  return { state: "loading", local: r.local };
}

/** Ask again where the item's file on this PC is (after it has just been downloaded). */
export function refreshLocal(id: string) {
  void request(id).then((m) => tell(id, m)).catch(() => {});
}

/** Start fetching an item that's likely to be opened next (the neighbours of the open one). */
export function prefetch(id: string) {
  if (!ready.has(id)) void request(id).catch(() => {});
}

export function useMedia(id: string | undefined): MediaState {
  const [m, setM] = useState<MediaState>(() => (id && ready.has(id) ? { state: "ready", src: ready.get(id), local: locals.get(id) } : { state: "loading" }));
  useEffect(() => {
    if (!id) return;
    let live = true;
    const fn = (next: MediaState) => live && setM((prev) => ({ ...prev, ...next }));
    let set = subs.get(id);
    if (!set) subs.set(id, (set = new Set()));
    set.add(fn);
    if (ready.has(id)) setM({ state: "ready", src: ready.get(id), local: locals.get(id) });
    else {
      setM({ state: "loading" });
      request(id).then(fn).catch((e: Error) => fn({ state: "failed", error: e.message }));
    }
    return () => {
      live = false;
      set!.delete(fn);
      if (!set!.size) subs.delete(id);
    };
  }, [id]);
  return m;
}
