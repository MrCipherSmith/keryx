import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { MenuDecision } from "./session/MenuDecision";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { DetachedReview } from "./changes/DetachedReview";
import { isDetachedReviewLabel } from "./changes/reviewDetach";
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
import "./styles/schedules.css";

// Secondary windows are told apart by their label: a menu decision, a detached change review, else a project view.
const label = isTauri() ? getCurrentWebview().label : "";

// No StrictMode: its dev-only double mount would start and stop keryx twice.
createRoot(document.getElementById("root")!).render(
  <ToastProvider>
    {label.startsWith("decision-") ? <MenuDecision /> : isDetachedReviewLabel(label) ? <DetachedReview /> : <App />}
  </ToastProvider>,
);
