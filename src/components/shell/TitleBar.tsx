import { Copy, Minus, PanelLeft, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { isTauri } from "../../lib/engine";
import { win } from "../../lib/native";
import { useApp } from "../../store/app";
import logo from "../../assets/logo.svg";

export function TitleBar() {
  const demo = useApp((s) => s.hello?.demo);
  const signedIn = useApp((s) => s.auth === "signedIn");
  const toggleSidebar = useApp((s) => s.toggleSidebar);
  const [max, setMax] = useState(false);

  useEffect(() => {
    let off: (() => void) | undefined;
    void win.isMaximized().then(setMax);
    void win.onResized(() => void win.isMaximized().then(setMax)).then((u) => (off = u));
    return () => off?.();
  }, []);

  return (
    <header className="titlebar" data-tauri-drag-region>
      {signedIn && (
        <button className="icon-btn" aria-label="Show or hide the sidebar" title="Sidebar" onClick={toggleSidebar}>
          <PanelLeft />
        </button>
      )}
      <div className="brand" data-tauri-drag-region>
        <img src={logo} alt="" />
        <span data-tauri-drag-region>Astryx</span>
        {demo && <span className="demo-pill" title="Sample library. Nothing is downloaded from iCloud.">Demo account</span>}
      </div>
      <div className="drag" data-tauri-drag-region />
      {isTauri && (
        <div className="win-controls">
          <button aria-label="Minimise" onClick={() => void win.minimize()}><Minus /></button>
          <button aria-label={max ? "Restore" : "Maximise"} onClick={() => void win.toggleMaximize()}>
            {max ? <Copy style={{ transform: "scaleX(-1)" }} /> : <Square />}
          </button>
          <button className="close" aria-label="Close" onClick={() => void win.close()}><X /></button>
        </div>
      )}
    </header>
  );
}
