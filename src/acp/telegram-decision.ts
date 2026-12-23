/** Who may answer a projected operation: the desktop client, a Telegram topic, a shared Hub session, or the operator through the assistant. */
export type DecisionSource = "desktop" | "telegram" | "hub" | "assistant";

/** A single decision shared by projections of one pending ACP operation. */
export type DecisionOutcome<T> =
  | { kind: "answered"; source: DecisionSource; value: T }
  | { kind: "expired" | "cancelled" };

/**
 * The caller supplies its trusted operation/generation check and answer validator.
 * Neither a caller-controlled eligibility flag nor a malformed answer can settle it.
 */
export class ProjectedDecision<T> {
  readonly result: Promise<DecisionOutcome<T>>;
  private resolve!: (outcome: DecisionOutcome<T>) => void;
  private settled = false;
  private readonly timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: {
    /** `Infinity`: the decision never expires by itself, like a desktop-only ask. */
    deadline: number;
    current: (source: DecisionSource) => boolean;
    validate: (value: unknown) => value is T;
    onSettled: (outcome: DecisionOutcome<T>) => void;
    /**
     * Records a valid, current claim before it settles the decision; false refuses it (the request's record took
     * another transition first, or could not be checked), and the decision stays open for the other answers.
     */
    admit?: (source: DecisionSource, value: T) => boolean;
    now?: () => number;
  }) {
    this.result = new Promise((resolve) => { this.resolve = resolve; });
    // A timer cannot hold an infinite delay: it would fire at once.
    this.timer = Number.isFinite(options.deadline)
      ? setTimeout(() => this.finish({ kind: "expired" }), Math.max(0, options.deadline - this.now()))
      : undefined;
  }

  claim(source: DecisionSource, value: unknown): boolean {
    if (this.settled) return false;
    if (this.now() >= this.options.deadline) {
      this.finish({ kind: "expired" });
      return false;
    }
    if (!this.options.current(source) || !this.options.validate(value)) return false;
    if (this.options.admit !== undefined && !this.options.admit(source, value)) return false;
    this.finish({ kind: "answered", source, value });
    return true;
  }

  cancel(): void { this.finish({ kind: "cancelled" }); }

  private now(): number { return (this.options.now ?? Date.now)(); }

  private finish(outcome: DecisionOutcome<T>): void {
    if (this.settled) return;
    this.settled = true;
    clearTimeout(this.timer);
    try { this.options.onSettled(outcome); } catch { /* A failed projection close cannot unsettle the decision. */ }
    this.resolve(outcome);
  }
}
