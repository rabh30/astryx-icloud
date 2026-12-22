import type { ThemeId } from "./types";

export interface ThemeInfo {
  id: ThemeId;
  name: string;
  blurb: string;
  /** Colours for the picker preview: background, panel, accent, text. */
  light: [string, string, string, string];
  dark: [string, string, string, string];
  note?: string;
}

export const THEMES: ThemeInfo[] = [
  {
    id: "glass", name: "Glass", blurb: "Frosted panels over slowly drifting colour.",
    light: ["#e9ecff", "rgba(255,255,255,.6)", "#4f46e5", "#141733"],
    dark: ["#0a0c1d", "rgba(255,255,255,.08)", "#8b93ff", "#f3f4ff"],
  },
  {
    id: "neu", name: "Soft", blurb: "Neumorphic: surfaces pressed out of one material.",
    light: ["#e3e8ef", "#e3e8ef", "#4b3fce", "#252f3f"],
    dark: ["#272b34", "#272b34", "#9189ff", "#e6e9f0"],
    note: "Lower contrast by design. For long sessions on dense grids, another theme is easier on the eyes.",
  },
  {
    id: "vibrant", name: "Blocks", blurb: "Thick outlines, hard shadows and loud colour.",
    light: ["#f4f1ff", "#ffffff", "#ff5fa2", "#121016"],
    dark: ["#16121f", "#221b30", "#ff5fa2", "#ffffff"],
  },
  {
    id: "swiss", name: "Swiss", blurb: "A strict grid, black rules, big type and one red.",
    light: ["#ffffff", "#ffffff", "#e3001b", "#0a0a0a"],
    dark: ["#121212", "#121212", "#ff3348", "#f5f5f5"],
  },
  {
    id: "aurora", name: "Aurora", blurb: "Slow mesh light behind calm, frosted panels.",
    light: ["#f6f4ff", "rgba(255,255,255,.75)", "#7c3aed", "#1c1838"],
    dark: ["#070519", "rgba(16,12,40,.65)", "#b69cff", "#f4f1ff"],
    note: "The moving background is busier than the others; turn on reduced motion to calm it.",
  },
  {
    id: "oled", name: "OLED", blurb: "True black, crisp type and one electric accent.",
    light: ["#ffffff", "#f4f4f4", "#0b6f82", "#000000"],
    dark: ["#000000", "#0a0a0a", "#22e3f2", "#f5f5f5"],
  },
];

/** Run a theme change with a circular reveal from where the user clicked. */
export function withThemeTransition(apply: () => void, origin?: { x: number; y: number }) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  const reduced = document.documentElement.dataset.motion === "reduced"
    || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc.startViewTransition || reduced) {
    apply();
    return;
  }
  const x = origin?.x ?? window.innerWidth / 2;
  const y = origin?.y ?? window.innerHeight / 2;
  const r = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const root = document.documentElement.style;
  root.setProperty("--vt-x", `${x}px`);
  root.setProperty("--vt-y", `${y}px`);
  root.setProperty("--vt-r", `${r}px`);
  doc.startViewTransition(apply);
}
