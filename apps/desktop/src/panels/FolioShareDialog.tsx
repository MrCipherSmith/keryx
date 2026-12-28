import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../components/Button";
import { Dialog, Spinner } from "../components/ui";
import { copyText, errMessage } from "../lib/format";
import type { folioHub, FolioAccess, HubFolio } from "../platform/folios";

const LEVELS: readonly { access: FolioAccess; label: string; hint: string }[] = [
  { access: "private", label: "Only me", hint: "You open it signed in to the Hub." },
  { access: "hub", label: "People on the Hub", hint: "Everyone signed in who can open this project." },
  { access: "link", label: "Anyone with the link", hint: "No sign-in. Whoever gets the link can read the page." },
];

interface FolioShareDialogProps {
  cwd: string;
  path: string;
  title: string;
  hub: typeof folioHub;
  onClose: () => void;
}

/** Puts a folio on the project's Team Hub and says who can open it. Nothing leaves the machine before a button is pressed. */
export function FolioShareDialog({ cwd, path, title, hub, onClose }: FolioShareDialogProps) {
  /** The copy on the Hub: undefined while it is looked up, null when there is none. */
  const [folio, setFolio] = useState<HubFolio | null | undefined>(undefined);
  const [chosen, setChosen] = useState<FolioAccess>("private");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const group = useId();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let current = true;
    setError(null);
    hub.find(cwd, path).then(
      (found) => { if (current) { setFolio(found); setChosen(found?.access ?? "private"); } },
      (e) => { if (current) setError(errMessage(e)); },
    );
    return () => { current = false; };
  }, [hub, cwd, path, attempt]);

  /** Runs one action; a failure leaves what is shown as it was. */
  const act = async (action: () => Promise<HubFolio | null>, says: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const next = await action();
      if (!alive.current) return;
      setFolio(next);
      setChosen(next?.access ?? "private");
      setDone(says);
    } catch (e) {
      if (alive.current) setError(errMessage(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const copy = async (url: string) => {
    const ok = await copyText(url);
    if (alive.current) setDone(ok ? "Link copied." : "Could not copy. Select the link and copy it yourself.");
  };

  const changed = folio != null && chosen !== folio.access;
  return (
    <Dialog
      title={`Share “${title}”`}
      icon="folio"
      onClose={onClose}
      footer={
        <>
          {folio ? <Button disabled={busy} onClick={() => void act(async () => { await hub.unpublish(cwd, folio.id); return null; }, "Removed from the Hub. The file stays in the project.")}>Remove from the Hub</Button> : null}
          <Button onClick={onClose}>Close</Button>
          {folio === undefined ? null : folio === null ? (
            <Button variant="primary" disabled={busy} onClick={() => void act(() => hub.publish(cwd, path, chosen), "Published.")}>{busy ? "Publishing…" : "Publish to the Hub"}</Button>
          ) : changed ? (
            <Button variant="primary" disabled={busy} onClick={() => void act(() => hub.setAccess(cwd, folio.id, chosen), "Access changed.")}>Change access</Button>
          ) : (
            // With the level on screen, so a level changed elsewhere never opens the new page wider than shown here.
            <Button variant="primary" disabled={busy} onClick={() => void act(() => hub.publish(cwd, path, folio.access), "The Hub now has the current page.")}>{busy ? "Updating…" : "Update the page"}</Button>
          )}
        </>
      }
    >
      <div className="folio-share">
        {folio === undefined ? (
          error ? <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>Retry</Button> : <Spinner label="Asking the Hub…" />
        ) : (
          <>
            <fieldset disabled={busy}>
              <legend>Who can open it</legend>
              {LEVELS.map(({ access, label, hint }) => (
                <label key={access} className={chosen === access ? "choice is-on" : "choice"}>
                  <input type="radio" name={group} value={access} checked={chosen === access} onChange={() => { setChosen(access); setDone(null); }} />
                  <span>
                    <strong>{label}</strong>
                    <small>{access === "private" && folio?.sharedOwner ? "This Hub has no personal sign-in: everyone who holds the same Hub token can open it." : hint}</small>
                  </span>
                </label>
              ))}
            </fieldset>
            {folio && !changed ? (
              <div className="folio-share-link">
                <input className="text-input" readOnly aria-label="Link" value={folio.url} onFocus={(e) => e.currentTarget.select()} />
                <Button onClick={() => void copy(folio.url)}>Copy link</Button>
              </div>
            ) : null}
            {folio?.access === "link" && changed ? <p>The current link stops working for good.</p> : null}
          </>
        )}
        {error ? <p className="folio-share-error" role="alert">{error}</p> : null}
        <p role="status">{done}</p>
      </div>
    </Dialog>
  );
}
