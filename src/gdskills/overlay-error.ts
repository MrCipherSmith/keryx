/**
 * A run of `keryx skills overlay` that wrote nothing. `exitCode` 1: the run
 * was refused; 2: keryx could not tell (an unreadable record or source).
 */
export class OverlayError extends Error {
  override readonly name = "OverlayError";
  readonly exitCode: 1 | 2;

  constructor(message: string, exitCode: 1 | 2 = 1, options?: ErrorOptions) {
    super(message, options);
    this.exitCode = exitCode;
  }
}

/** `text` with anything shaped like a URL credential masked, for a message that may quote one. */
export function redactCredentials(text: string): string {
  return text
    .replace(/(:\/\/)[^/\s'"]*@/g, "$1***@")
    .replace(/[^\s/@:'"]+:[^\s/@'"]+@/g, "***@")
    .replace(/(:\/\/[^\s'"?#]*)[?#][^\s'"]*/g, "$1?***");
}
