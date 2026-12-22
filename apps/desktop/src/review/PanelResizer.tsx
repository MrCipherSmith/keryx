import type { RefObject } from "react";
import { WidthResizer } from "../components/WidthResizer";

// Mirrored in ReviewDetail.css (.review-detail-panel min-width and max-width): change both together.
export const PANEL_MIN_WIDTH = 360;
/** The width the panel always leaves to the list beside it. */
export const PANEL_LIST_MIN_WIDTH = 280;

/**
 * The drag/keyboard handle on the left edge of a review side panel (pull request details, a Review).
 * The panel keeps at least 360px and leaves at least 280px of its container to the list beside it.
 */
export function PanelResizer({ panel, panelId, width, label, onResize }: {
  panel: RefObject<HTMLElement | null>;
  panelId: string;
  width: number;
  label: string;
  onResize: (width: number) => void;
}) {
  const maxWidth = () => Math.max(PANEL_MIN_WIDTH, (panel.current?.parentElement?.clientWidth || window.innerWidth) - PANEL_LIST_MIN_WIDTH);
  return <WidthResizer panel={panel} panelId={panelId} width={width} label={label} onResize={onResize}
    edge="left" className="side-resize review-detail-resize" min={PANEL_MIN_WIDTH} max={maxWidth} />;
}
