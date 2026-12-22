import type { ThemeId } from "../../lib/types";

/** Each theme's moving background. Everything here is decorative. */
export function Backdrop({ theme }: { theme: ThemeId }) {
  return (
    <div className="backdrop" aria-hidden>
      {theme === "glass" && (
        <>
          <div className="blob blob-1" />
          <div className="blob blob-2" />
          <div className="blob blob-3" />
          <div className="grain" />
        </>
      )}
      {theme === "aurora" && (
        <>
          <div className="mesh"><span /><span /><span /><span /></div>
          <div className="grain" />
        </>
      )}
      {theme === "vibrant" && (
        <div className="shapes"><span className="s1" /><span className="s2" /><span className="s3" /></div>
      )}
      {theme === "oled" && <div className="oled-glow" />}
      {theme === "swiss" && <div className="swiss-grid" />}
    </div>
  );
}
