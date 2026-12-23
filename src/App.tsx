import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { startUpdates } from "./store/updates";
import { Backdrop } from "./components/shell/Backdrop";
import { DeleteProgress, SelectionBar, Toasts } from "./components/shell/Overlays";
import { Sidebar } from "./components/shell/Sidebar";
import { TitleBar } from "./components/shell/TitleBar";
import { Spinner } from "./components/ui";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ReviewSheet } from "./features/review/ReviewSheet";
import { shell } from "./lib/native";
import { AlbumsPage } from "./pages/AlbumsPage";
import { DrivePage } from "./pages/DrivePage";
import { ExtrasPage } from "./pages/ExtrasPage";
import { HistoryPage } from "./pages/HistoryPage";
import { LibraryPage } from "./pages/LibraryPage";
import { OverviewPage } from "./pages/OverviewPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SignInPage } from "./pages/SignInPage";
import { TransfersPage } from "./pages/TransfersPage";
import { useApp, type Route } from "./store/app";
import logo from "./assets/logo.svg";

function PageFor({ route }: { route: Route }) {
  switch (route.page) {
    case "overview": return <OverviewPage />;
    case "library": return <LibraryPage key={route.param === "new" ? "library-new" : "library"} scope="library" onlyNew={route.param === "new"} jumpYear={route.param && route.param !== "new" ? Number(route.param) : undefined} />;
    case "album": return <LibraryPage key={`album:${route.param}`} scope={`album:${route.param}`} />;
    case "hidden": return <LibraryPage key="hidden" scope="hidden" />;
    case "deleted": return <LibraryPage key="deleted" scope="deleted" />;
    case "albums": return <AlbumsPage initial={route.param} />;
    case "drive": return <DrivePage />;
    case "extras": return <ExtrasPage />;
    case "transfers": return <TransfersPage />;
    case "history": return <HistoryPage />;
    case "settings": return <SettingsPage section={route.param} />;
  }
}

export function App() {
  const boot = useApp((s) => s.boot);
  const auth = useApp((s) => s.auth);
  const route = useApp((s) => s.route);
  const theme = useApp((s) => s.settings?.theme ?? "glass");
  const motionPref = useApp((s) => s.settings?.motion ?? "full");
  const collapsed = useApp((s) => s.sidebarCollapsed);
  const back = useApp((s) => s.back);
  const bootError = useApp((s) => s.bootError);

  useEffect(() => {
    void startUpdates();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft") back();
      if ((e.ctrlKey || e.metaKey) && e.key === ",") useApp.getState().go("settings");
      if (e.key === "Escape") {
        // Esc closes whatever is on top first (viewer, dialog, sheet, menu). It only clears the
        // selection when nothing else is open, and never while typing.
        const tag = document.activeElement?.tagName;
        const overlay = document.querySelector('.mv, [role="dialog"], [role="alertdialog"], [aria-modal="true"], .sheet, [role="menu"]');
        if (overlay || useApp.getState().reviewOpen || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        window.setTimeout(() => { if (!e.defaultPrevented) useApp.getState().clearSel(); }, 0);
      }
    };
    const onMouse = (e: MouseEvent) => e.button === 3 && back();
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mouseup", onMouse); };
  }, [back]);

  const signedIn = auth === "signedIn";
  const key = `${route.page}:${route.param ?? ""}`;

  return (
    <MotionConfig reducedMotion={motionPref === "reduced" ? "always" : "user"}>
      <div className="app" data-collapsed={collapsed || !signedIn ? "true" : "false"} style={!signedIn ? { gridTemplateColumns: "0 1fr" } : undefined}>
        <Backdrop theme={theme} />
        <TitleBar />
        {signedIn && <Sidebar />}
        <main className="main" style={!signedIn ? { gridColumn: "1 / -1" } : undefined}>
          {signedIn ? (
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div key={key} className="page"
                initial={{ opacity: 0, y: 10, filter: "blur(4px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                exit={{ opacity: 0, y: -6, filter: "blur(2px)" }} transition={{ duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}>
                <ErrorBoundary resetKey={key}><PageFor route={route} /></ErrorBoundary>
              </motion.div>
            </AnimatePresence>
          ) : auth !== "unknown" ? <SignInPage /> : null}
          {signedIn && <SelectionBar />}
          {signedIn && <DeleteProgress />}
        </main>
        {signedIn && <ErrorBoundary><ReviewSheet /></ErrorBoundary>}
        <Toasts />
        <AnimatePresence>
          {(boot !== "ready" || auth === "unknown") && (
            <motion.div className="boot" initial={{ opacity: 1 }} exit={{ opacity: 0, scale: 1.02 }} transition={{ duration: 0.35 }}>
              <div className="stack" style={{ alignItems: "center", gap: 18 }}>
                <motion.img src={logo} alt="Astryx" className="boot-mark"
                  animate={{ scale: [1, 1.06, 1] }} transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }} />
                {boot === "lost" ? (
                  <>
                    <p className="muted" style={{ maxWidth: 420, textAlign: "center" }}>
                      {bootError ?? "The download engine stopped. Astryx is restarting it."}
                    </p>
                    <button className="btn" onClick={() => shell.restartEngine()}><RefreshCw aria-hidden /> Restart now</button>
                  </>
                ) : <Spinner label="Starting" />}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
