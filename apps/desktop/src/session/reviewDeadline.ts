/** An early send-time check; the host remains authoritative for the review deadline. */
export function checkReviewDeadline(deadline: number | undefined): void {
  if (deadline !== undefined && Date.now() >= deadline) throw new Error("The review time limit has expired.");
}
