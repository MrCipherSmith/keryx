import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { MenuDecision } from "./session/MenuDecision";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ToastProvider } from "./components/Toasts";
import "./styles/tokens.css";
import "./styles/themes.css";
import "./styles.css";
import "./styles/components.css";
import "./styles/flows.css";
import "./styles/review.css";
import "./styles/activity.css";
import "./styles/delegate.css";
import "./styles/runs.css";
import "./styles/feed.css";
import "@xterm/xterm/css/xterm.css";
import "./styles/panels.css";
import "./styles/assistant.css";

// No StrictMode: its dev-only double mount would start and stop keryx twice.
createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    {isTauri() && getCurrentWebview().label.startsWith("decision-") ? <MenuDecision /> : <App />}
  </ToastProvider>,
);
