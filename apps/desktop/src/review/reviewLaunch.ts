// The launch of a session review (App's startSessionReview): one launch in flight per pull request and account, and
// a deadline on the awaited steps before the turn is accepted. A reservation lasts only while a launch is in flight: a
// finished launch or a busy session does not block the next one (the CLI status check refuses a review that really runs).

export const REVIEW_LAUNCH_STARTING = "A review is already starting for this pull request.";
export const REVIEW_LAUNCH_TIMEOUT_MS = 60_000;

export function reviewLaunchTimeoutMessage(ms = REVIEW_LAUNCH_TIMEOUT_MS): string {
  return `Starting the review timed out after ${Math.round(ms / 1000)} seconds, and no review turn was sent. Try again.`;
}

/** The launches in flight, by scope (one pull request and account). */
export class ReviewLaunches {
  private readonly inFlight = new Set<string>();

  /** Reserves `scope`, or throws REVIEW_LAUNCH_STARTING while another launch of it is in flight. The returned release is idempotent. */
  begin(scope: string): () => void {
    if (this.inFlight.has(scope)) throw new Error(REVIEW_LAUNCH_STARTING);
    this.inFlight.add(scope);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.inFlight.delete(scope);
    };
  }

  starting(scope: string): boolean {
    return this.inFlight.has(scope);
  }
}

export interface LaunchDeadline {
  /** `step`, or a rejection with the timeout message once the deadline passed first. */
  step<T>(step: Promise<T>): Promise<T>;
  /** Throws the timeout message once the deadline passed: called right before the turn is sent, so a late step sends nothing. */
  check(): void;
  readonly expired: boolean;
  dispose(): void;
}

/** One deadline for every awaited step of a launch, counted from its start. */
export function launchDeadline(ms = REVIEW_LAUNCH_TIMEOUT_MS, timers: {
  set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void;
} = { set: (run, delay) => setTimeout(run, delay), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) }): LaunchDeadline {
  const message = reviewLaunchTimeoutMessage(ms);
  let expired = false;
  let fail: (error: Error) => void = () => {};
  const timeout = new Promise<never>((_, reject) => { fail = reject; });
  // Nothing may be waiting on the timeout when it fires (between steps, or after the launch ended).
  timeout.catch(() => {});
  const handle = timers.set(() => {
    expired = true;
    fail(new Error(message));
  }, ms);
  return {
    step: step => Promise.race([step, timeout]),
    check: () => { if (expired) throw new Error(message); },
    get expired() { return expired; },
    dispose: () => timers.clear(handle),
  };
}
