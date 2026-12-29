import { useEffect, useState } from "react";
import { Button } from "../components/Button";
import { flowsDraft, type FlowDraftState } from "../platform/commands";

interface Props {
  cwd: string;
  draft: string;
  /** Changes with the page: the draft is read again then. */
  version: string | null;
  onOpenFlow?: ((dir: string) => void) | undefined;
  /** The host call, injectable so the component is tested without the Tauri bridge. */
  run?: typeof flowsDraft;
}

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

/** What a flow's draft offers above its page: how ready it is and Create flow, then the way to the flow made from it. */
export function FlowDraftActions({ cwd, draft, version, onOpenFlow, run = flowsDraft }: Props) {
  const [state, setState] = useState<FlowDraftState | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const read = async (): Promise<FlowDraftState | null> => {
    const result = await run(cwd, draft, "state");
    // A page with a draft's name and no draft, or a keryx older than drafts: an ordinary folio.
    return result.ok ? (JSON.parse(result.stdout) as FlowDraftState) : null;
  };
  useEffect(() => {
    let current = true;
    read().then((next) => { if (current) setState(next); }, () => { if (current) setState(null); });
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `read` is made from these.
  }, [run, cwd, draft, version]);

  if (state === null) return null;
  const flow = state.flow;
  if (flow !== undefined) return onOpenFlow ? <Button size="sm" variant="primary" onClick={() => onOpenFlow(flow)}>Open flow {flow.slice(0, 3)}</Button> : null;

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const result = await run(cwd, draft, "create");
      if (!result.ok) throw new Error(result.stderr.trim() || result.stdout.trim() || "The command failed.");
      setState(await read());
    } catch (e) {
      setError(message(e));
    } finally {
      setCreating(false);
    }
  };
  const { ready, problems, openQuestions } = state.readiness;
  const missing = problems.length === 1 ? "1 thing missing" : `${problems.length} things missing`;
  return (
    <>
      {error ? <span className="folio-draft-error" role="alert" title={error}>{error}</span>
        : ready ? null : <span className="folio-draft-state" title={problems.join("\n")}>{openQuestions === 0 ? missing : openQuestions === 1 ? "1 open question" : `${openQuestions} open questions`}</span>}
      <Button size="sm" variant="primary" disabled={!ready || creating} title={ready ? "Creates the flow with its criteria frozen. Work does not start yet." : problems.join("\n")} onClick={() => void create()}>
        {creating ? "Creating…" : "Create flow"}
      </Button>
    </>
  );
}
