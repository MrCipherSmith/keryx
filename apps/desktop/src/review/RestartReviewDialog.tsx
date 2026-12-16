import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DeskReviewOptions } from "../../../../src/review/desk-run-options";
import { Button } from "../components/Button";
import { Banner } from "../components/Status";
import { Dialog } from "../components/ui";
import { errMessage } from "../lib/format";
import { restartRoundLimit, withRoundLimit } from "./reviewTurn";
import { RESTART_REVIEW_CONFIRMATION } from "./sessionReviewControl";

/**
 * The confirmation a Restart asks for: the current round is abandoned (it stays in the history and can no longer be
 * continued) and a fresh round starts on the same revision. Nothing is sent until the operator confirms; a refused
 * restart keeps the dialog open with the reason.
 *
 * It also shows the review's round limit, which keryx enforces when the restarted round starts. When the review's PR
 * round (`prRound`, when the CLI reports it) has reached the limit, the field starts at one round more, so the restart is
 * allowed; the operator can edit it either way, and the restart's settings carry the value.
 */
export function RestartReviewDialog({ number, options, prRound, onConfirm, onClose }: {
  number: number;
  /** The review's launch settings; without them the restart keeps the session defaults and the limit is not editable. */
  options?: DeskReviewOptions | undefined;
  prRound?: number | undefined;
  onConfirm: (options?: DeskReviewOptions) => Promise<unknown>;
  onClose: () => void;
}) {
  const id = useId();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const editable = !!options && options.orchestrator !== false;
  const limit = restartRoundLimit(options, prRound);
  const [draft, setDraft] = useState(String(limit.initial));
  const trimmed = draft.trim();
  const rounds = trimmed === "" ? limit.initial : Number(trimmed);
  const invalid = editable && (!/^\d*$/.test(trimmed) || !Number.isSafeInteger(rounds));
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function confirm() {
    if (working || invalid) return;
    setWorking(true);
    setError("");
    try {
      await onConfirm(editable ? withRoundLimit(options, rounds) : options);
      if (mounted.current) onClose();
    } catch (failure) {
      if (mounted.current) setError(errMessage(failure));
    } finally {
      if (mounted.current) setWorking(false);
    }
  }
  // Portaled like the review session dialog: a card above the composer must not clip or stack the overlay.
  return createPortal(<Dialog title={`Restart review of #${number}?`} icon="alert" tone="warn" onClose={() => { if (!working) onClose(); }}
    footer={<>
      <Button onClick={onClose} disabled={working}>Cancel</Button>
      <Button variant="primary" data-autofocus disabled={working || invalid} onClick={() => void confirm()}>
        {working ? "Restarting…" : "Abandon round and restart"}
      </Button>
    </>}>
    <p>{RESTART_REVIEW_CONFIRMATION}</p>
    {editable ? <label className="review-restart-rounds">Round limit
      <input className="text-input" type="text" inputMode="numeric" value={draft} disabled={working}
        aria-invalid={invalid} aria-describedby={id + "-rounds"} onChange={event => setDraft(event.currentTarget.value)} />
      <small id={id + "-rounds"} className={invalid ? "review-launch-invalid" : undefined}>
        {invalid ? "Enter a non-negative whole number."
          : limit.reached ? `Allow one more round: round ${prRound} reached the limit of ${limit.saved}. 0 = no limit.`
          : `Saved limit ${limit.saved === 0 ? "none" : limit.saved}${prRound === undefined ? "" : ` · PR round ${prRound}`}. 0 = no limit.`}
      </small>
    </label> : options?.orchestrator !== false && <p className="field-hint">Round limit: {limit.saved} (the default; this review has no saved launch settings).</p>}
    {error && <Banner role="alert" tone="warn" as="p">{error}</Banner>}
  </Dialog>, document.body);
}
