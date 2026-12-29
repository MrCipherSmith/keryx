import { Button } from "../components/Button";
import { Banner } from "../components/Status";
import { useEffect, useState } from "react";
import { Dialog } from "../components/ui";
import { browserConsentAnswer, browserRunStop, onConsent, onConsentClosed, type ConsentRequest } from "../platform/panels";

/**
 * The host's question before the agent acts on a site that is not local (owner decision: always,
 * even in trust and auto). One at a time; Esc or closing is a no; no answer in time is a no too
 * (the host then closes the question).
 */
const HOST = { onConsent, onConsentClosed, browserConsentAnswer, browserRunStop };

export function ConsentDialog({ host = HOST }: { host?: typeof HOST }) {
  const [queue, setQueue] = useState<ConsentRequest[]>([]);
  const current = queue[0] ?? null;

  useEffect(() => {
    let live = true;
    const offs: Array<() => void> = [];
    const keep = (u: () => void) => (live ? offs.push(u) : u());
    void host.onConsent((r) => setQueue((q) => (q.some((x) => x.id === r.id) ? q : [...q, r]))).then(keep);
    void host.onConsentClosed((id) => setQueue((q) => q.filter((x) => x.id !== id))).then(keep);
    return () => {
      live = false;
      offs.forEach((u) => u());
    };
  }, [host]);

  if (!current) return null;
  const answer = (allow: boolean, remember: boolean) => {
    setQueue((q) => q.filter((x) => x.id !== current.id));
    void host.browserConsentAnswer(current.id, allow, remember).catch(() => {});
  };

  // The panel's own Stop is under this dialog.
  const stop = (run: number) => {
    setQueue((q) => q.filter((x) => x.run !== run));
    void host.browserRunStop(run).catch(() => {});
  };

  if (current.command) {
    const { folder, command, runs } = current.command;
    return (
      <Dialog
        title="Start the project's dev server?"
        icon="terminal"
        onClose={() => answer(false, false)}
        focusRoot
        footer={
          <>
            <Button onClick={() => answer(false, false)}>Don't start</Button>
            <Button variant="primary" onClick={() => answer(true, true)}>Start</Button>
          </>
        }
      >
        <p>
          The agent wants to run this in {folder ? <strong>{folder}</strong> : "the project's folder"}, to test the app in the browser panel:
        </p>
        <p className="consent-site">{command}</p>
        <pre className="consent-command">{runs}</pre>
        <p className="consent-note">
          It runs in a terminal tab, where you can stop it. Keryx remembers your answer for this project and asks again only if these scripts change.
        </p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title="Allow the agent on this site?"
      icon="globe"
      tone="warn"
      onClose={() => answer(false, false)}
      focusRoot
      width={current.run != null ? 560 : undefined}
      footer={
        <>
          {current.run != null ? (
            <Button className="consent-stop" onClick={() => stop(current.run!)}>
              Stop the test
            </Button>
          ) : null}
          <Button onClick={() => answer(false, false)}>
            Don't allow
          </Button>
          <Button onClick={() => answer(true, true)}>
            Allow for this session
          </Button>
          <Button variant="primary" onClick={() => answer(true, false)}>
            Allow once
          </Button>
        </>
      }
    >
      <p>
        The agent wants to <strong>{current.action}</strong> a page on
      </p>
      <p className="consent-site">{current.origin}</p>
      {current.chrome ? (
        <Banner tone="warn" role="note">
          <span>
            This is in <strong>your own Chrome</strong>, signed in as you. Allowing it here does not carry over from the panel's browser.
          </span>
        </Banner>
      ) : null}
      <p className="consent-note">
        This is not a local site, so Keryx asks every time, whatever the session's permission mode. Signed-in pages act as you.
      </p>
    </Dialog>
  );
}
