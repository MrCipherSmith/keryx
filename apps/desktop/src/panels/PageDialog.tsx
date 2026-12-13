import { useState } from "react";
import { Button } from "../components/Button";
import { Dialog } from "../components/ui";

/** A JavaScript dialog a page opened: `alert`, `confirm` or `prompt`. */
export interface PageDialogRequest {
  dialog: "alert" | "confirm" | "prompt";
  message: string;
  defaultPrompt: string;
}

/**
 * The page's own alert, confirm or prompt, asked in the app: headless Chrome has no window to show it
 * in, and the page waits for the answer. The title names the site from the tab's address (the
 * browser's, not the page's words), the message is the page's.
 */
export function PageDialog({ request, site, onAnswer }: { request: PageDialogRequest; site: string; onAnswer: (accept: boolean, text?: string) => void }) {
  const [text, setText] = useState(request.defaultPrompt);
  const prompt = request.dialog === "prompt";
  const ok = () => onAnswer(true, prompt ? text : undefined);
  return (
    <Dialog
      title={site ? `${site} says` : "The page says"}
      icon="globe"
      // Closing an alert is its OK; closing a confirm or prompt is Cancel.
      onClose={() => onAnswer(request.dialog === "alert")}
      width={440}
      footer={
        <>
          {request.dialog === "alert" ? null : (
            <Button type="button" onClick={() => onAnswer(false)}>
              Cancel
            </Button>
          )}
          <Button type="button" variant="primary" onClick={ok}>
            OK
          </Button>
        </>
      }
    >
      <p className="page-dialog-message">{request.message}</p>
      {prompt ? (
        <label className="field">
          <span className="field-label">Answer</span>
          <input
            value={text}
            autoFocus
            spellCheck={false}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                ok();
              }
            }}
          />
        </label>
      ) : null}
    </Dialog>
  );
}
