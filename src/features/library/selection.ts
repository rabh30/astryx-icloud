/**
 * Selection rules for the photo grids.
 *
 * A selection is kept as coarse as possible (everything, a year, a month, an
 * album) so a 50,000-photo pick stays tiny. When someone unticks one photo
 * inside a coarse pick, the pick is split one level at a time: everything →
 * the other years + this year's other months + this month's other photos.
 */
import { call } from "../../lib/engine";
import type { AssetItem, LibrarySummary } from "../../lib/types";
import { useApp, type Selection } from "../../store/app";
import { useStatus } from "../../store/status";

export type Scope = string; // "library" | "album:<id>" | "hidden" | "deleted"

export function coarseCovers(sel: Selection, scope: Scope, ym: number): boolean {
  const year = Math.floor(ym / 100);
  const lib = sel.all || sel.years.has(year) || sel.months.has(ym);
  if (scope === "library") return lib;
  if (scope.startsWith("album:")) return lib || sel.albums.has(scope.slice(6));
  if (scope === "hidden") return sel.hidden;
  if (scope === "deleted") return sel.deleted;
  return false;
}

/** Is this photo in the "New since last download" pick? (Library photos not yet on this PC.) */
function freshCovers(sel: Selection, scope: Scope, id: string): boolean {
  return sel.fresh && (scope === "library" || scope.startsWith("album:")) && useStatus.getState().byId.get(id) !== "done";
}

export function isPicked(sel: Selection, scope: Scope, item: Pick<AssetItem, "id" | "ym">): boolean {
  return coarseCovers(sel, scope, item.ym) || sel.assets.has(item.id) || freshCovers(sel, scope, item.id);
}

async function ids(scope: Scope, opts: { kind?: string; year?: number; ym?: number; fresh?: boolean; search?: string } = {}): Promise<string[]> {
  return call<string[]>("library.ids", { scope, kind: opts.kind ?? "all", year: opts.year, ym: opts.ym, fresh: opts.fresh ?? false, search: opts.search ?? "" });
}

/** The ids a page shows right now, with its filters, search and "Not on this PC". */
export function viewIds(scope: Scope, kind: string, search: string, fresh: boolean): Promise<string[]> {
  return ids(scope, { kind, search, fresh });
}

/** Turn the "New since last download" pick into single picks, so one can be taken out. */
async function splitFresh(sel: Selection) {
  if (!sel.fresh) return;
  sel.fresh = false;
  for (const id of await ids("library", { fresh: true })) sel.assets.add(id);
}

/** Remove the coarse rules that cover this month, keeping everything else picked. */
async function splitAround(sel: Selection, scope: Scope, ym: number, summary: LibrarySummary | null) {
  const year = Math.floor(ym / 100);
  if (scope === "library" || sel.all || sel.years.has(year) || sel.months.has(ym)) {
    if (sel.all) {
      sel.all = false;
      for (const y of summary?.years ?? []) if (y.year !== year) sel.years.add(y.year);
      sel.years.add(year);
    }
    if (sel.years.has(year)) {
      sel.years.delete(year);
      const y = summary?.years.find((x) => x.year === year);
      for (const m of y?.months ?? []) if (m.ym !== ym) sel.months.add(m.ym);
      sel.months.add(ym);
    }
    if (sel.months.has(ym)) {
      sel.months.delete(ym);
      for (const id of await ids("library", { ym })) sel.assets.add(id);
    }
  }
  if (scope.startsWith("album:") && sel.albums.has(scope.slice(6))) {
    sel.albums.delete(scope.slice(6));
    for (const id of await ids(scope)) sel.assets.add(id);
  }
  if (scope === "hidden" && sel.hidden) {
    sel.hidden = false;
    for (const id of await ids("hidden")) sel.assets.add(id);
  }
  if (scope === "deleted" && sel.deleted) {
    sel.deleted = false;
    for (const id of await ids("deleted")) sel.assets.add(id);
  }
}

export async function toggleItem(scope: Scope, item: Pick<AssetItem, "id" | "ym">) {
  const st = useApp.getState();
  const picked = isPicked(st.sel, scope, item);
  if (!picked) {
    st.updateSel((s) => s.assets.add(item.id));
    return;
  }
  if (!coarseCovers(st.sel, scope, item.ym) && !freshCovers(st.sel, scope, item.id)) {
    st.updateSel((s) => s.assets.delete(item.id));
    return;
  }
  const next = cloneSel(st.sel);
  await splitFresh(next);
  if (coarseCovers(next, scope, item.ym)) await splitAround(next, scope, item.ym, st.summary);
  next.assets.delete(item.id);
  useApp.setState({ sel: next });
}

export async function setItems(items: Pick<AssetItem, "id" | "ym">[], on: boolean, scope: Scope) {
  const st = useApp.getState();
  const next = cloneSel(st.sel);
  if (on) items.forEach((i) => next.assets.add(i.id));
  else {
    if (items.some((i) => freshCovers(next, scope, i.id))) await splitFresh(next);
    const months = new Set(items.map((i) => i.ym));
    for (const ym of months) if (coarseCovers(next, scope, ym)) await splitAround(next, scope, ym, st.summary);
    items.forEach((i) => next.assets.delete(i.id));
  }
  useApp.setState({ sel: next });
}

/** Tick or untick a whole month section in a grid. */
export async function toggleMonth(scope: Scope, kind: string, search: string, ym: number, on: boolean, fresh = false) {
  const st = useApp.getState();
  const next = cloneSel(st.sel);
  // Only an unfiltered month can be picked as a whole month; otherwise exactly what's shown.
  const simple = scope === "library" && kind === "all" && !search && !fresh;
  if (on) {
    if (simple) {
      next.months.add(ym);
      const year = st.summary?.years.find((y) => y.year === Math.floor(ym / 100));
      if (year && year.months.every((m) => next.months.has(m.ym))) {
        year.months.forEach((m) => next.months.delete(m.ym));
        next.years.add(year.year);
      }
    } else {
      for (const id of await ids(scope, { kind, ym, search, fresh })) next.assets.add(id);
    }
  } else {
    await splitFresh(next);
    if (coarseCovers(next, scope, ym)) await splitAround(next, scope, ym, st.summary);
    const monthIds = await ids(scope, simple ? { ym } : { kind, ym, search, fresh });
    monthIds.forEach((id) => next.assets.delete(id));
  }
  useApp.setState({ sel: next });
}

/** Tick or untick everything in a scope (with the current filter). */
export async function toggleScope(scope: Scope, kind: string, on: boolean, fresh = false, search = "") {
  const st = useApp.getState();
  const next = cloneSel(st.sel);
  if (fresh) {
    if (scope === "library" && kind === "all" && !search) {
      next.fresh = on;
      if (!on) (await ids("library", { fresh: true })).forEach((x) => next.assets.delete(x));
    } else {
      const list = await ids(scope, { kind, fresh: true, search });
      if (on) list.forEach((x) => next.assets.add(x));
      else {
        await splitFresh(next);
        list.forEach((x) => next.assets.delete(x));
      }
    }
  } else if (kind === "all" && !search) {
    if (scope === "library") {
      next.all = on;
      if (on) { next.years.clear(); next.months.clear(); }
      if (!on) { next.years.clear(); next.months.clear(); next.assets.clear(); }
    } else if (scope.startsWith("album:")) {
      const id = scope.slice(6);
      if (on) next.albums.add(id);
      else {
        next.albums.delete(id);
        const list = await ids(scope);
        await dropFromBroad(next, list, st.summary); // picked as part of the whole library or a year
        list.forEach((x) => next.assets.delete(x));
      }
    } else if (scope === "hidden") {
      next.hidden = on;
      if (!on) (await ids("hidden")).forEach((x) => next.assets.delete(x));
    } else if (scope === "deleted") {
      next.deleted = on;
      if (!on) (await ids("deleted")).forEach((x) => next.assets.delete(x));
    }
  } else {
    const list = await ids(scope, { kind, search });
    if (on) list.forEach((x) => next.assets.add(x));
    else {
      await dropFromBroad(next, list, st.summary);
      list.forEach((x) => next.assets.delete(x));
    }
  }
  useApp.setState({ sel: next });
}

/** Take some items out of a whole-library, year or month pick: the rest stay picked one by one. */
async function dropFromBroad(next: Selection, list: string[], summary: { years: { months: { ym: number }[] }[] } | null | undefined) {
  if (!(next.all || next.years.size || next.months.size)) return;
  const drop = new Set(list);
  const covered = (summary?.years ?? []).flatMap((y) => y.months.map((m) => m.ym))
    .filter((ym) => coarseCovers(next, "library", ym));
  const touched = covered.length ? covered : [];
  next.all = false; next.years.clear(); next.months.clear();
  for (const ym of touched) {
    for (const x of await ids("library", { ym })) if (!drop.has(x)) next.assets.add(x);
  }
}

export function cloneSel(s: Selection): Selection {
  return {
    ...s, years: new Set(s.years), months: new Set(s.months), albums: new Set(s.albums), assets: new Set(s.assets),
    drive: new Map(s.drive), calendars: new Set(s.calendars), reminders: new Set(s.reminders),
  };
}
