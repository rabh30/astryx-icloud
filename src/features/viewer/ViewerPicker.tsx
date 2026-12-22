/** Settings › Appearance: which viewer opens when you double-click a photo. Each choice has a tiny sketch of its layout. */
import type { ViewerStyle } from "../../lib/types";
import { VIEWER_STYLES } from "./MediaViewer";

export function ViewerPicker({ value, onPick }: { value: ViewerStyle; onPick: (v: ViewerStyle) => void }) {
  return (
    <div className="rd-preview">
      <div className="set-row" style={{ borderBottom: 0, paddingBottom: 4 }}>
        <div className="grow">
          <div className="t">Photo and video viewer</div>
          <div className="d">How a photo or video opens when you double-click it or press Enter in the library.</div>
        </div>
      </div>
      <div className="rd-picker vw-picker" role="radiogroup" aria-label="Photo and video viewer">
        {VIEWER_STYLES.map((o) => (
          <button key={o.id} type="button" role="radio" aria-checked={o.id === value} className="rd-pick" onClick={() => onPick(o.id)}>
            <Sketch id={o.id} />
            <div className="t">{o.name}</div>
            <div className="d">{o.blurb}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

function Sketch({ id }: { id: ViewerStyle }) {
  return (
    <span className="vw-sk" data-k={id} aria-hidden>
      {id === "classic" && <><i className="sk-bar sk-top" /><i className="sk-pic" /><i className="sk-strip" /><i className="sk-bar sk-bot" /></>}
      {id === "glass" && <><i className="sk-grid" /><i className="sk-pic" /><i className="sk-pill" /></>}
      {id === "sheet" && <><i className="sk-pic" /><i className="sk-sheet" /></>}
      {id === "inspector" && <><i className="sk-pic" /><i className="sk-side" /></>}
      {id === "immersive" && <><i className="sk-pic" /><i className="sk-tag" /></>}
      {id === "ambient" && <><i className="sk-glow" /><i className="sk-pic" /><i className="sk-btn" /></>}
    </span>
  );
}
