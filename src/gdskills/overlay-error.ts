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
