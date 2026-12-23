// The time limit of one turn of an external agent, which stands still while a question of that turn waits for a person.
//
// A run's own limit guards against an agent that hangs. Time in which the agent only waits for the operator's answer is
// not such time: a turn of ten minutes with one question answered after eight had two left for its work. How long the
// limit may stand still in all is bounded, so questions nobody answers cannot keep a turn alive for good.

export class TurnLimit {
  private left: number;
  private pauseLeft: number;
  /** When the part that runs now (the limit, or the pause) began; undefined before `start` and after the end. */
  private since: number | undefined;
  private waiting = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly settled: Promise<void>;
  private expire: () => void = () => undefined;

  constructor(
    limitMs: number,
    /** The most time, over the whole turn, the limit stands still for questions. */
    maxPauseMs: number,
  ) {
    this.left = Math.max(1, limitMs);
    this.pauseLeft = Math.max(0, maxPauseMs);
    this.settled = new Promise((resolve) => (this.expire = resolve));
  }

  /** Starts the time. `expired` settles when the limit is used up; `cancel` clears the timer. */
  start(): { readonly expired: Promise<void>; readonly cancel: () => void } {
    if (this.since === undefined) this.arm();
    return {
      expired: this.settled,
      cancel: () => {
        clearTimeout(this.timer);
        this.since = undefined;
      },
    };
  }

  /** Whether a question of the turn waits for a person now. */
  setWaiting(waiting: boolean): void {
    if (waiting === this.waiting) return;
    if (this.since === undefined) {
      this.waiting = waiting;
      return;
    }
    this.account();
    this.waiting = waiting;
    this.arm();
  }

  private get paused(): boolean {
    return this.waiting && this.pauseLeft > 0;
  }

  private account(): void {
    const now = performance.now();
    const spent = now - (this.since ?? now);
    if (this.paused) this.pauseLeft = Math.max(0, this.pauseLeft - spent);
    else this.left -= spent;
  }

  private arm(): void {
    clearTimeout(this.timer);
    this.since = performance.now();
    this.timer = setTimeout(() => {
      this.account();
      // Only the pause ended, or the timer fired a little early: what is left is waited for.
      if (this.left > 0) this.arm();
      else {
        this.since = undefined;
        this.expire();
      }
    }, Math.max(1, this.paused ? this.pauseLeft : this.left));
  }
}
