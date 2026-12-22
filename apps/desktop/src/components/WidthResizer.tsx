import { useRef, type RefObject } from "react";

/** A focusable vertical separator. Left and Right move the handle towards that edge. */
export function WidthResizer({ panel, panelId, width, min, max, label, edge, className, onResize }: {
  panel: RefObject<HTMLElement | null>;
  panelId: string;
  width: number;
  min: number;
  max: number | (() => number);
  label: string;
  edge: "left" | "right";
  className: string;
  onResize: (value: number) => void;
}) {
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const maxWidth = () => typeof max === "number" ? max : max();
  const clamp = (value: number) => Math.min(maxWidth(), Math.max(min, Math.round(value)));
  const currentWidth = () => clamp(panel.current?.offsetWidth || width);
  const direction = edge === "right" ? 1 : -1;
  return <div className={className} role="separator" tabIndex={0}
    aria-orientation="vertical" aria-label={label} aria-controls={panelId}
    aria-valuemin={min} aria-valuenow={clamp(width)} aria-valuemax={maxWidth()}
    aria-valuetext={`${clamp(width)} px`}
    onPointerDown={event => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointerId: event.pointerId, x: event.clientX, width: currentWidth() };
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (start?.pointerId === event.pointerId) onResize(clamp(start.width + direction * (event.clientX - start.x)));
    }}
    onLostPointerCapture={() => { drag.current = null; }}
    onKeyDown={event => {
      const keys: Record<string, number> = {
        ArrowLeft: currentWidth() - direction * 32,
        ArrowRight: currentWidth() + direction * 32,
        Home: min,
        End: maxWidth(),
      };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      onResize(clamp(keys[event.key]!));
    }} />;
}
