/** Exit codes of `keryx lab` (docs/requirements/keryx-closed-network/lab-specification.md, section 2). */
export const LAB_EXIT = { ok: 0, checkFailed: 1, usage: 2, refused: 3 } as const;

/** A failure that `keryx lab` reports in one message and turns into its exit code. */
export class LabError extends Error {
  constructor(
    message: string,
    readonly exitCode: number = LAB_EXIT.usage,
  ) {
    super(message);
    this.name = "LabError";
  }
}
