// The app's two rectangular buttons: `Button` for a labelled action and `IconButton` for an icon alone.
// Their box and looks live in styles/components.css (`.btn`, `.icon-btn`); nothing else spells those
// class names, so a new button cannot get its size or state wrong by a typo. The round one is
// `RoundButton`.
//
// Neither sets `type`: sixteen forms in the app rely on a button submitting, so `type` stays what the
// caller writes (the browser's default is `submit` inside a form).

import { forwardRef, type ButtonHTMLAttributes } from "react";

const classes = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();

export type ButtonVariant = "default" | "primary" | "danger" | "ghost";
export type ButtonSize = "sm" | "md" | "lg";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** `primary`: the one action a surface leads to. `danger`: it destroys something. `ghost`: no chrome until hovered. */
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = "default", size = "md", className, ...rest }, ref) {
  return <button ref={ref} className={classes("btn", variant !== "default" && `btn-${variant}`, size !== "md" && `btn-${size}`, className)} {...rest} />;
});

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  /** The accessible name: an icon alone says nothing to a screen reader. */
  label: string;
  size?: "sm" | "md";
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ label, size = "md", className, ...rest }, ref) {
  return <button ref={ref} aria-label={label} className={classes("icon-btn", size === "sm" && "icon-btn-sm", className)} {...rest} />;
});
