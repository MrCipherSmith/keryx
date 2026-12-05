import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Dialog } from "../components/ui";

type Decision = {
  id: string; reasonStep?: boolean; title: string; project: string; source: "serve" | "shell"; kind: "question" | "permission";
  detail: string; options: { id: string; label: string; description: string }[]; allowFreeform: boolean;
};

export function MenuDecision() {
  const [decision, setDecision] = useState<Decision | null>();
  const [error, setError] = useState("");
  const lastId = useRef<string>();
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await invoke<Decision | null>("menu_decision_read");
        if (active) {
          setError("");
          if (next) lastId.current = next.id;
          setDecision(next);
        }
      } catch (e) {
        if (active) { setDecision(null); setError(String(e)); }
      }
      if (active) timer = setTimeout(() => void refresh(), 1500);
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  return <DecisionForm key={lastId.current} decision={decision} readError={error} />;
}

type Answer = { kind: "option"; choice: string } | { kind: "own"; text: string };

function DecisionForm({ decision, readError }: { decision: Decision | null | undefined; readError: string }) {
  const [choice, setChoice] = useState<number>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const sending = useRef(false);
  const [error, setError] = useState("");
  const option = choice === undefined ? undefined : decision?.options[choice];
  const own = choice === -1 && decision?.allowFreeform;
  const valid = option || (own && text.trim() && new TextEncoder().encode(text).length <= 8000);
  const close = () => { void invoke("menu_decision_close").catch(e => setError(String(e))); };
  const answer: Answer | undefined = option ? { kind: "option", choice: option.id } : valid ? { kind: "own", text } : undefined;
  async function send(value: Answer | undefined) {
    if (!value || !decision || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await invoke("menu_decision_answer", { answer: value, ...(decision.reasonStep && { reasonStep: true }) });
      setSent(true);
    } catch (e) { setError(String(e)); }
    finally { sending.current = false; setBusy(false); }
  }
  const pending = decision && !sent;
  const reason = pending && decision.reasonStep;
  const title = reason ? "Optional reason" : pending ? decision.kind === "question" ? "Question to answer" : "Approval needed" : "Keryx decision";
  return <Dialog title={title} onClose={busy ? null : close} focusRoot width={560} footer={<>
    <button type="button" className="btn" onClick={close}>Close</button>
    {reason && <>
      {decision.options.some(o => o.id === "skip") && <button type="button" className="btn" disabled={busy} onClick={() => void send({ kind: "option", choice: "skip" })}>Skip</button>}
      {decision.allowFreeform && <button type="button" className="btn btn-primary" disabled={busy || !text.trim() || new TextEncoder().encode(text).length > 8000}
        onClick={() => void send({ kind: "own", text })}>{busy ? "Sending…" : "Send reason"}</button>}
    </>}
    {pending && !reason && (decision.options.length > 0 || decision.allowFreeform) &&
      <button type="button" className="btn btn-primary" disabled={busy || !valid} onClick={() => void send(answer)}>
        {busy ? "Sending…" : "Send answer"}
      </button>}
  </>}>
    {pending ? <>
      <p className="field-hint">{decision.source === "serve" ? "Serve" : "Shell"} · {decision.title} · {decision.project}</p>
      <pre className="menu-decision-detail">{decision.detail}</pre>
      {reason && decision.allowFreeform && <label className="menu-decision-options">Your reason (optional)
        <textarea value={text} maxLength={8000} disabled={busy} onChange={e => setText(e.target.value)} />
      </label>}
      {!reason && (decision.options.length > 0 || decision.allowFreeform) && <fieldset className="menu-decision-options" disabled={busy}>
        <legend>Choose your answer</legend>
        {decision.options.map((o, i) => <label key={o.id}>
          <input type="radio" name="answer" checked={choice === i} onChange={() => setChoice(i)} />
          <span>{o.label}{o.description && <small>{o.description}</small>}</span>
        </label>)}
        {decision.allowFreeform && <label><input type="radio" name="answer" checked={choice === -1} onChange={() => setChoice(-1)} />Write my own answer</label>}
        {own && <textarea aria-label="Your answer" value={text} maxLength={8000} onChange={e => setText(e.target.value)} />}
      </fieldset>}
    </> : <p role="status">{sent ? "The session received your answer." : busy ? "Sending your answer…" :
      decision === undefined ? "Loading decision…" : "This decision is no longer pending."}</p>}
    {(error || readError) && <p role="alert">{error || readError}</p>}
  </Dialog>;
}
