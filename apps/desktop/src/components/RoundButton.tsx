// The round icon button: one size, one box, one set of looks. Every round control (the composer's
// add, speaker, microphone, send and stop) is this component, so none of them is laid out by hand.

import { forwardRef, type ButtonHTMLAttributes } from "react";
import { Icon, type IconName } from "./Icon";
import { Spinner } from "./ui";

/**
 * `plain`: no fill until hovered. `outline`: a hairline ring (opens a menu). `accent`: the one primary
 * action. `inverse`: stops something that runs. `danger`: something is being recorded.
 */
export type RoundButtonTone = "plain" | "outline" | "accent" | "inverse" | "danger";

/** What the button shows: an icon, the square that means "stop", or a spinner while it waits. */
export type RoundButtonGlyph = IconName | "busy";

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label" | "aria-pressed" | "title" | "type"> {
  /** The accessible name; also the tooltip unless `title` says more. */
  label: string;
  title?: string | undefined;
  glyph: RoundButtonGlyph;
  tone?: RoundButtonTone;
  /** A toggle that is on: announced as pressed and shown selected. Omit for a button that is not a toggle. */
  pressed?: boolean | undefined;
}

/** The stop square is drawn filled, and sized so it reads as a 10px square in the 30px button. */
function Glyph({ glyph }: { glyph: RoundButtonGlyph }) {
  if (glyph === "busy") return <Spinner size={14} />;
  if (glyph === "stop") return <Icon name="stop" size={24} strokeWidth={0} className="filled" />;
  return <Icon name={glyph} size={16} strokeWidth={2} />;
}

export const RoundButton = forwardRef<HTMLButtonElement, Props>(function RoundButton(
  { label, title, glyph, tone = "plain", pressed, className, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      className={`round-btn${className ? ` ${className}` : ""}`}
      data-tone={tone}
      aria-label={label}
      aria-pressed={pressed}
      title={title ?? label}
      {...rest}
    >
      <Glyph glyph={glyph} />
    </button>
  );
});
