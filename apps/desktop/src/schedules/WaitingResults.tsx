import { useEffect, useState } from "react";
import { Button } from "../components/Button";
import { Badge, Banner } from "../components/Status";
import { useToast } from "../components/Toasts";
import { Dialog, Spinner } from "../components/ui";
import { errMessage } from "../lib/format";
import { ScheduleRefusal, type DesktopWaitingResult, type ScheduleDesktopAnswers } from "../platform/schedules";
import type { ScheduleRequester } from "./SchedulesView";
import { momentText } from "./timing";

export type Waiting = DesktopWaitingResult & { project: string };

const KINDS: Readonly<Record<DesktopWaitingResult["kind"], { badge: string; send: string; sent: string }>> = {
  "pr-fix": { badge: "fix for a pull request", send: "Push the fix", sent: "Fix pushed" },
  "issue-fix": { badge: "fix for an issue", send: "Open a draft pull request", sent: "Draft pull request opened" },
  review: { badge: "review", send: "Publish the review", sent: "Review published" },
};

/** What tasks that work on code prepared and did not send. */
export function WaitingResults({ results, nameOf, onOpen }: { results: readonly Waiting[]; nameOf: (path: string) => string; onOpen: (result: Waiting) => void }) {
  if (results.length === 0) return null;
  return (
    <section className="schedules-card" aria-label="Waiting for you">
      <h2>Waiting for you</h2>
      <p className="field-hint">Nothing here was sent to GitHub.</p>
      <ul className="schedules-runs">
        {results.map((result) => (
          <li key={`${result.project}\n${result.id}`} className="schedules-run" data-result={result.id}>
            <Badge tone="info">{KINDS[result.kind].badge}</Badge>
            <div className="schedules-run-text">
              <span>#{result.number} {result.title}</span>
              <span className="schedules-sub">{[result.schedule, nameOf(result.project), momentText(result.at)].join(" · ")}</span>
            </div>
            <Button onClick={() => onOpen(result)}>Review</Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One result with everything that sending it would send. Only the button sends, and only what is shown. */
export function ResultDialog({ result, request, onClose, onDecided }: { result: Waiting; request: ScheduleRequester; onClose: () => void; onDecided: () => void }) {
  const { project, id } = result;
  const kind = KINDS[result.kind];
  const toast = useToast();
  const [card, setCard] = useState<ScheduleDesktopAnswers["result-card"] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    let alive = true;
    request<"result-card">({ action: "result-card", project, id }).then(
      (answer) => { if (alive) setCard(answer); },
      (failure) => { if (alive) setProblem(errMessage(failure)); },
    );
    return () => { alive = false; };
  }, [request, project, id]);

  const decide = async (act: () => Promise<string>) => {
    setBusy(true);
    setProblem(null);
    try {
      toast({ level: "ok", title: await act() });
      onDecided();
    } catch (failure) {
      setBusy(false);
      // The card is out of date after a refusal: it has to be opened and read again.
      setCard(null);
      setProblem(failure instanceof ScheduleRefusal ? failure.problems.join(" ") : errMessage(failure));
    }
  };
  const send = () => card && void decide(async () => {
    await request<"result-publish">({ action: "result-publish", project, id, digest: card.digest });
    return kind.sent;
  });
  const drop = () => void decide(async () => {
    await request<"result-discard">({ action: "result-discard", project, id });
    return "Result dropped. Nothing was sent.";
  });

  return (
    <Dialog title={card?.title ?? `#${result.number} ${result.title}`} icon="github" size="wide" onClose={busy ? () => {} : onClose} bodyLabel="What will be sent"
      footer={dropping ? (
        <>
          <span className="schedules-sub">{result.kind === "review" ? "Drop this review? Nothing is sent." : "Drop this fix? Its local branch is deleted."}</span>
          <Button data-autofocus disabled={busy} onClick={() => setDropping(false)}>Keep it</Button>
          <Button variant="danger" disabled={busy} onClick={drop}>Drop it</Button>
        </>
      ) : (
        <>
          {busy ? <Spinner label="Working" /> : null}
          <Button variant="ghost" disabled={busy} onClick={() => setDropping(true)}>Drop</Button>
          <Button data-autofocus disabled={busy} onClick={onClose}>Decide later</Button>
          <Button variant="primary" disabled={busy || !card} onClick={send}>{kind.send}</Button>
        </>
      )}>
      <p className="schedules-badges"><Badge tone="info">{kind.badge}</Badge><span className="schedules-sub">{result.schedule} · {momentText(result.at)}</span></p>
      {/* A fix's card repeats both. */}
      {card && result.kind !== "review" ? null : <><p>{result.reason}</p><p className="schedules-said">{result.summary}</p></>}
      {problem ? <Banner tone="danger" role="alert">{problem}</Banner> : null}
      {!card && !problem ? <Spinner label="Checking the state on GitHub" /> : null}
      {card ? <pre className="out-pre schedules-confirm">{card.card.join("\n")}</pre> : null}
    </Dialog>
  );
}
