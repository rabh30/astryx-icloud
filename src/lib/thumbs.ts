/**
 * Thumbnail cache on the interface side. Components subscribe to an asset id
 * while their tile is on screen. Tiles that appear in the same frame are sent
 * to the engine together and go to the front of its line; tiles that scroll
 * away before their preview arrives are taken out of the line, so the engine
 * always works on what you're looking at. The engine pushes paths back as
 * previews arrive.
 */
import { call, fileSrc, onEngine } from "./engine";

const known = new Map<string, string>();
const waiting = new Map<string, Set<(src: string) => void>>();
/** Asked of the engine and not yet arrived. */
const requested = new Set<string>();
let queued: string[] = [];
let dropped = new Set<string>();
let scheduled = false;

onEngine((ev) => {
  if (ev.name === "thumbs.ready") {
    for (const { id, path } of ev.data.items) resolve(id, path);
  }
});

function resolve(id: string, path: string) {
  const src = fileSrc(path);
  known.set(id, src);
  requested.delete(id);
  const subs = waiting.get(id);
  if (subs) {
    subs.forEach((fn) => fn(src));
    waiting.delete(id);
  }
}

function schedule() {
  if (!scheduled) {
    scheduled = true;
    requestAnimationFrame(flush);
  }
}

function flush() {
  scheduled = false;
  // Tiles that came and went within the frame are neither asked for nor dropped.
  const ids = queued.filter((id) => waiting.has(id) && !known.has(id));
  const drop = [...dropped].filter((id) => !waiting.has(id) && !known.has(id));
  queued = [];
  dropped = new Set();
  drop.forEach((id) => requested.delete(id));
  if (!ids.length && !drop.length) return;
  for (let i = 0; i < Math.max(ids.length, 1); i += 400) {
    const chunk = ids.slice(i, i + 400);
    call<{ ready: Record<string, string> }>("thumbs.request", { ids: chunk, drop: i === 0 ? drop : [] })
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
  dropped.delete(id);
  if (!requested.has(id)) {
    requested.add(id);
    queued.push(id);
    schedule();
  }
  return () => {
    const subs = waiting.get(id);
    if (!subs) return;
    subs.delete(onReady);
    if (subs.size === 0) {
      waiting.delete(id);
      if (!known.has(id)) {
        dropped.add(id);
        schedule();
      }
    }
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
  queued = [];
  dropped = new Set();
}
