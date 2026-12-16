import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../components/Button";
import { Banner } from "../components/Status";
import { Dialog } from "../components/ui";
import { errMessage } from "../lib/format";
import { RESTART_REVIEW_CONFIRMATION } from "./sessionReviewControl";

/**
 * The confirmation a Restart asks for: the current round is abandoned (it stays in the history and can no longer be
 * continued) and a fresh round starts on the same revision. Nothing is sent until the operator confirms; a refused
 * restart keeps the dialog open with the reason.
 */
export function RestartReviewDialog({ number, onConfirm, onClose }: {
  number: number;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  async function confirm() {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      await onConfirm();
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
      <Button variant="primary" data-autofocus disabled={working} onClick={() => void confirm()}>
        {working ? "Restarting…" : "Abandon round and restart"}
      </Button>
    </>}>
    <p>{RESTART_REVIEW_CONFIRMATION}</p>
    {error && <Banner role="alert" tone="warn" as="p">{error}</Banner>}
  </Dialog>, document.body);
}
