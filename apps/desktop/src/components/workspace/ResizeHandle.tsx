import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

interface Props {
  width: number;
  preferredWidth: number;
  min: number;
  max: number;
  onChange: (width: number) => void;
  onCommit: (width: number) => void;
}

export function ResizeHandle({ width, preferredWidth, min, max, onChange, onCommit }: Props) {
  const drag = useRef<{ id: number; x: number; start: number; original: number; value: number } | null>(null);
  // A layout change can remove the handle before the browser reports lost capture.
  useLayoutEffect(() => () => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    onChange(current.original);
  }, [onChange]);
  const clamp = (value: number) => Math.min(max, Math.max(min, value));
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = width + 16; break;
      case "ArrowRight": next = width - 16; break;
      case "Home": next = min; break;
      case "End": next = max; break;
      default: return;
    }
    event.preventDefault();
    onCommit(clamp(next));
  }
  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, start: width, original: preferredWidth, value: width };
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    current.value = clamp(current.start + current.x - event.clientX);
    onChange(current.value);
  }
  function cancel() {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    onChange(current.original);
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    if (current.value === current.start) onChange(current.original);
    else onCommit(current.value);
  }
  return <div className="workspace-resize" role="separator" tabIndex={0} aria-label="Resize details"
    aria-orientation="vertical" aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    onKeyDown={keyDown} onPointerDown={pointerDown} onPointerMove={pointerMove}
    onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={cancel} />;
}
