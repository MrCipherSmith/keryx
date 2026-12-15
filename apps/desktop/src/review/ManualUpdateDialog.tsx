import { createPortal } from "react-dom";
import type { DeskRunKey } from "../../../../src/review/desk-run-types";
import { Button } from "../components/Button";
import { Dialog } from "../components/ui";

export function ManualUpdateDialog({ review, onChoice }: { review: DeskRunKey; onChoice: (confirmed: boolean) => void }) {
  return createPortal(<Dialog title="Update review in Manual mode?" onClose={() => onChoice(false)} footer={<>
    <Button data-autofocus onClick={() => onChoice(false)}>Cancel</Button>
    <Button variant="primary" onClick={() => onChoice(true)}>Update in Manual mode</Button>
  </>}>
    <p>This CLI cannot run hosted Auto reviews. Update {review.repo} #{review.number} in Manual mode, or update the CLI.</p>
    <p>The new round keeps the review and its update range, but does not retain Auto time or token limits or automatic publication.</p>
  </Dialog>, document.body);
}
