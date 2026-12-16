import { useId, type ReactNode } from "react";
import { errMessage } from "../../lib/format";

/** What a control needs to be tied to its hint and its inline error. */
export interface FieldControlProps {
  "aria-labelledby": string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

/**
 * A labelled control with its hint and its inline error, tied by `aria-describedby`. The error is an alert,
 * so a refused save is announced where it happened.
 */
export function SettingsField({ label, hint, error, children }: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: (control: FieldControlProps) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  // The hint and the error sit inside the `.field` label, so its grid spaces them as every other field (review r1 F-046, as
  // ProvidersDialog does). The control is named by the label's own text, not by the hint and the error inside the label.
  return (
    <label className="field">
      <span className="field-label" id={`${id}-label`}>{label}</span>
      {children({ "aria-labelledby": `${id}-label`, "aria-describedby": describedBy, ...(error ? { "aria-invalid": true as const } : {}) })}
      {hint ? <span className="field-hint" id={hintId}>{hint}</span> : null}
      {error ? <span className="field-error" role="alert" id={errorId}>{error}</span> : null}
    </label>
  );
}

/**
 * A condition of a whole section (its settings changed elsewhere, they could not be re-read), said under its Save
 * button as the rights editor does, so no field is marked invalid for it (review r2 F-049).
 */
export function SectionError({ message }: { message: string }) {
  return message ? <p className="field-error" role="alert" data-section-error="">{message}</p> : null;
}

/**
 * The inline text of a refused save. The CLI's own message names the setting it refused; a message that
 * names none of `names` (one from the host, such as a timeout) gets `label` in front, so the error always
 * says which field it is about.
 */
export function fieldErrorText(label: string, names: readonly string[], error: unknown): string {
  const message = errMessage(error);
  const lower = message.toLowerCase();
  return [label, ...names].some((name) => lower.includes(name.toLowerCase())) ? message : `${label}: ${message}`;
}
