// Numbers, sizes, dates and durations, written the way people read them.

const nf = new Intl.NumberFormat("en-US");
export const num = (n: number) => nf.format(Math.round(n || 0));

/** Decimal units, like Apple and Windows Explorer's "size on disk" marketing figures. */
export function bytes(n: number, digits = 1): string {
  if (!n || n < 0) return "0 KB";
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  if (i <= 1) return `${Math.max(1, Math.round(v))} ${i === 0 ? "bytes" : "KB"}`;
  return `${v >= 100 ? Math.round(v) : v.toFixed(digits)} ${units[i]}`;
}

export function speed(bps: number): string {
  if (!bps || bps < 1) return "—";
  return `${bytes(bps)}/s`;
}

export function duration(seconds: number | null | undefined): string {
  if (seconds == null || !isFinite(seconds)) return "—";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} sec`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h < 24) return mm ? `${h} h ${mm} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}` : `${m}:${String(ss).padStart(2, "0")}`;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (m: number) => MONTHS[(m - 1 + 12) % 12];
export const monthShort = (m: number) => monthName(m).slice(0, 3);
export const ymLabel = (ym: number) => `${monthName(ym % 100)} ${Math.floor(ym / 100)}`;
export const ymShort = (ym: number) => `${monthShort(ym % 100)} ${Math.floor(ym / 100)}`;

export function dateLong(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

export function dateTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString("en-GB", {
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export function relative(ts: number | null | undefined): string {
  if (!ts) return "never";
  const diff = Date.now() / 1000 - ts;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.round(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)} h ago`;
  if (diff < 86400 * 7) {
    const d = Math.round(diff / 86400);
    return d === 1 ? "yesterday" : `${d} days ago`;
  }
  return dateLong(ts);
}

export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

export function maskId(appleId?: string): string {
  if (!appleId) return "";
  const [user, domain] = appleId.split("@");
  if (!domain) return appleId.length > 4 ? `${appleId.slice(0, 2)}•••${appleId.slice(-2)}` : appleId;
  return `${user.slice(0, 1)}${"•".repeat(Math.min(6, Math.max(2, user.length - 1)))}@${domain}`;
}
