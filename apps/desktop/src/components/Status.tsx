// The two ways the app states a condition: `Banner`, a line or a block that explains something, and
// `Badge`, a word beside the thing it describes. Both take the same tones, and their looks live in
// styles/components.css (`.inline-banner`, `.badge`); nothing else spells those class names.

import type { HTMLAttributes } from "react";

/** `neutral`: a note. `info`: worth knowing. `ok`: it went well. `warn`: needs attention. `danger`: it failed or destroys. */
export type Tone = "neutral" | "info" | "ok" | "warn" | "danger";

const classes = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();

interface BannerProps extends HTMLAttributes<HTMLElement> {
  /** `ok` has no banner look: a success is a toast, or simply the result. */
  tone?: Exclude<Tone, "ok"> | undefined;
  /** A paragraph when the banner is one sentence inside running text; a block otherwise. */
  as?: "div" | "p";
}

/** Give it `role="alert"` when it reports a failure that just happened, `role="status"` for a state that may change. */
export function Banner({ tone, as: Tag = "div", className, ...rest }: BannerProps) {
  return <Tag className={classes("inline-banner", tone && `tone-${tone}`, className)} {...rest} />;
}

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone | undefined;
}

export function Badge({ tone, className, ...rest }: BadgeProps) {
  return <span className={classes("badge", tone && `badge-${tone}`, className)} {...rest} />;
}
