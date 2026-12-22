/**
 * Thumbnail cache on the interface side. Components subscribe to an asset id;
 * requests made in the same frame are sent to the engine together, and the
 * engine pushes paths back as previews arrive.
 */
import { call, fileSrc, onEngine } from "./engine";

const known = new Map<string, string>();
const waiting = new Map<string, Set<(src: string) => void>>();
let queued = new Set<string>();
let scheduled = false;
const requested = new Set<string>();

onEngine((ev) => {
  if (ev.name === "thumbs.ready") {
    for (const { id, path } of ev.data.items) resolve(id, path);
  }
});

function resolve(id: string, path: string) {
  const src = fileSrc(path);
  known.set(id, src);
  const subs = waiting.get(id);
  if (subs) {
    subs.forEach((fn) => fn(src));
    waiting.delete(id);
  }
}

function flush() {
  scheduled = false;
  const ids = [...queued];
  queued = new Set();
  if (!ids.length) return;
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    call<{ ready: Record<string, string> }>("thumbs.request", { ids: chunk })
      .then((r) => Object.entries(r.ready).forEach(([id, p]) => resolve(id, p)))
      .catch(() => chunk.forEach((id) => requested.delete(id)));
  }
}

export function thumbFor(id: string, onReady: (src: string) => void): () => void {
  const hit = known.get(id);
  if (hit) {
    onReady(hit);
    return () => {};
  }
  let set = waiting.get(id);
  if (!set) waiting.set(id, (set = new Set()));
  set.add(onReady);
  if (!requested.has(id)) {
    requested.add(id);
    queued.add(id);
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(flush);
    }
  }
  return () => {
    set?.delete(onReady);
  };
}

export function knownThumb(id: string): string | undefined {
  return known.get(id);
}

/** Forget everything, e.g. after signing out. */
export function resetThumbs() {
  known.clear();
  requested.clear();
  waiting.clear();
}
