import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource-variable/nunito";
import "@fontsource-variable/dm-sans";
import "@fontsource-variable/unbounded";
import "@fontsource-variable/inter-tight";
import "@fontsource-variable/sora";
import "@fontsource-variable/manrope";
import "@fontsource-variable/jetbrains-mono";
import "./styles/themes.css";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/pages.css";
import "./styles/screens.css";
import "./styles/reading.css";
import "./styles/viewer.css";
import { App } from "./App";
import { connectEngine, useApp } from "./store/app";

// Apply the last theme before the engine answers, so the first frame is right.
try {
  const saved = JSON.parse(localStorage.getItem("astryx.appearance") ?? "{}");
  useApp.getState().applyAppearance(saved.theme, saved.mode, saved.motion);
} catch {
  useApp.getState().applyAppearance();
}

connectEngine();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
