/* Small building blocks shared by every screen. */
import { animate, AnimatePresence, motion, useMotionValue, useTransform } from "motion/react";
import { Check, Minus } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

export function Switch({ checked, onChange, label, disabled }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean;
}) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      className="switch" onClick={() => onChange(!checked)}
    >
      <span className="switch-track">
        <motion.span layout transition={{ type: "spring", stiffness: 600, damping: 34 }} className="switch-thumb" />
      </span>
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { value: T; label: ReactNode; icon?: ReactNode }[]; onChange: (v: T) => void; label: string;
}) {
  const id = useId();
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value} type="button" role="radio" aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {value === o.value && (
            <motion.span layoutId={`seg-${id}`} className="seg-thumb" transition={{ type: "spring", stiffness: 500, damping: 38 }} />
          )}
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Check3({ on, partial, plain, label, onClick }: {
  on: boolean; partial?: boolean; plain?: boolean; label?: string; onClick?: (e: React.MouseEvent) => void;
}) {
  const content = on ? <Check /> : partial ? <Minus /> : <Check />;
  if (onClick) {
    return (
      <button
        type="button" className={`check${plain ? " check-plain" : ""}`} data-on={on} data-partial={!on && !!partial}
        aria-pressed={on} aria-label={label} onClick={onClick}
      >
        {content}
      </button>
    );
  }
  return (
    <span className={`check${plain ? " check-plain" : ""}`} data-on={on} data-partial={!on && !!partial} aria-hidden>
      {content}
    </span>
  );
}

export function Progress({ value, live, label }: { value: number; live?: boolean; label: string }) {
  const pct = Math.max(0, Math.min(1, value || 0)) * 100;
  return (
    <div
      className="progress" data-live={live ? "true" : "false"} role="progressbar"
      aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}
    >
      <div className="progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Circular progress; the stroke uses the theme's accent. */
export function Ring({ value, size = 22, stroke = 3, label }: { value: number; size?: number; stroke?: number; label?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value || 0));
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role={label ? "img" : undefined} aria-label={label} aria-hidden={!label}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--track)" strokeWidth={stroke} />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--accent)" strokeWidth={stroke}
        strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - v)}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        style={{ transition: "stroke-dashoffset 600ms var(--ease-out)" }}
      />
    </svg>
  );
}

/** Speed history as a filled line. */
export function Sparkline({ values, height = 56 }: { values: number[]; height?: number }) {
  const w = 300;
  const id = useId();
  if (values.length < 2) return <div style={{ height }} />;
  const max = Math.max(...values, 1);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, height - 4 - (v / max) * (height - 10)]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" width="100%" height={height} aria-hidden>
      <defs>
        <linearGradient id={`sg-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.35" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${w},${height} L0,${height} Z`} fill={`url(#sg-${id})`} />
      <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/** A number that rolls to its new value. */
export function CountUp({ value, format = (n: number) => Math.round(n).toLocaleString("en-US") }: {
  value: number; format?: (n: number) => string;
}) {
  const mv = useMotionValue(value);
  const text = useTransform(mv, (v) => format(v));
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      mv.set(value);
      return;
    }
    const controls = animate(mv, value, { duration: 0.6, ease: [0.2, 0.8, 0.2, 1] });
    return () => controls.stop();
  }, [value, mv]);
  return <motion.span className="num">{text}</motion.span>;
}

export function Empty({ icon, title, text, action }: { icon: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <motion.div className="empty" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      {text && <p>{text}</p>}
      {action}
    </motion.div>
  );
}

export function Dialog({ open, onClose, title, children, actions }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; actions: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => ref.current?.querySelector<HTMLElement>("button, input")?.focus(), 30);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="scrim scrim-top" onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <motion.div
            ref={ref} className="dialog" role="alertdialog" aria-modal="true" aria-label={title}
            initial={{ opacity: 0, scale: 0.94 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
          >
            <h3 className="section-title" style={{ fontSize: 19 }}>{title}</h3>
            <div style={{ marginTop: 10, color: "var(--text-2)" }}>{children}</div>
            <div className="row" style={{ justifyContent: "flex-end", marginTop: 22 }}>{actions}</div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return <span className="spinner" role="status" aria-label={label} />;
}
