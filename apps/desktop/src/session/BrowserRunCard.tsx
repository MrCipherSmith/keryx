import { useContext, useEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { RunSessionContext } from "../components/Markdown";
import { Badge } from "../components/Status";
import { Spinner } from "../components/ui";
import { errMessage } from "../lib/format";
import { openFileInSidePanel } from "../panels/openFileBus";
import { panelSessionScope } from "../panels/panelSessionScope";
import { browserRunAgain, browserSaveTest, type SavedTest } from "../platform/browserTests";
import { browserRecording, browserShowRecording } from "../platform/panels";
import { AttachmentImage } from "./AttachmentImage";
import { formatDuration } from "./duration";
import { readReport, type BrowserRunReport } from "./browserRun";
import { playwrightTest, testName, usesRefs, type RunStep } from "./playwrightTest";
import { visibleProse } from "./toolInput";

const TITLE = { passed: "Browser test passed", failed: "Browser test failed", stopped: "Browser test stopped" } as const;

const REFS = "This test names elements by refs, which last only while their page is open. Ask the agent to name them by role, label or text.";

/**
 * How the agent's browser test went, with its video and the screenshot of its failure on demand. The user can
 * do it again without the agent, and keep one that passed as a Playwright test of the project.
 */
export function BrowserRunCard({ report: first, steps: script = [], record = false }: { report: BrowserRunReport; steps?: RunStep[]; record?: boolean }) {
  const session = useContext(RunSessionContext);
  const [again, setAgain] = useState<BrowserRunReport | null>(null);
  const [busy, setBusy] = useState<"again" | "save" | null>(null);
  const [saved, setSaved] = useState<SavedTest | null>(null);
  const report = again ?? first;
  const refs = usesRefs(script);
  const repeat = async () => {
    setBusy("again");
    setError(null);
    setOpen(null);
    try {
      const said = await browserRunAgain(script, record, panelSessionScope(session));
      const next = readReport(said);
      if (next) setAgain(next);
      else setError(visibleProse(said.slice(0, 400)));
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy("save");
    setError(null);
    try {
      setSaved(await browserSaveTest(testName(script), playwrightTest(script)));
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const { outcome, steps, ms, end, pageErrors, video, screenshot } = report;
  const [open, setOpen] = useState<"video" | "screenshot" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = (what: "video" | "screenshot") => {
    setError(null);
    setOpen((o) => (o === what ? null : what));
  };
  return (
    <section className="run-card browser-run-card" data-outcome={outcome} aria-label={TITLE[outcome]}>
      <div className="run-card-head">
        <Icon name={outcome === "passed" ? "circleCheck" : outcome === "failed" ? "circleX" : "stop"} size={14} />
        <strong>{TITLE[outcome]}</strong>
        <span>{end ? `at step ${end.step} of ${steps}` : `${steps} ${steps === 1 ? "step" : "steps"}`}</span>
        {pageErrors ? <Badge tone="warn" title="The page logged errors or had failed requests; open the call for the list">page errors</Badge> : null}
        {again ? <span>repeated by you</span> : null}
        <span className="run-card-dur">{formatDuration(ms)}</span>
      </div>
      {end?.text ? <div className="run-card-status browser-run-why">{visibleProse(end.text)}</div> : null}
      {video || screenshot || script.length ? (
        <div className="run-card-actions">
          {video ? (
            <>
              <Button size="sm" aria-expanded={open === "video"} onClick={() => toggle("video")}>
                <Icon name="play" size={11} /> {open === "video" ? "Hide video" : "Watch video"}
              </Button>
              <Button size="sm" onClick={() => void browserShowRecording(video).then(() => setError(null), (e) => setError(errMessage(e)))}>Show in Finder</Button>
            </>
          ) : null}
          {screenshot ? (
            <Button size="sm" aria-expanded={open === "screenshot"} onClick={() => toggle("screenshot")}>
              {open === "screenshot" ? "Hide screenshot" : "Show screenshot"}
            </Button>
          ) : null}
          {script.length ? (
            <Button size="sm" disabled={refs || busy !== null} title={refs ? REFS : "Do the same steps again, without the agent"} onClick={() => void repeat()}>
              {busy === "again" ? <Spinner size={11} /> : <Icon name="refresh" size={11} />} {busy === "again" ? "Repeating…" : "Repeat"}
            </Button>
          ) : null}
          {script.length && outcome === "passed" && !saved ? (
            <Button size="sm" disabled={refs || busy !== null} title={refs ? REFS : "Save as a Playwright test of the project, which runs without Keryx"} onClick={() => void save()}>
              Save as test
            </Button>
          ) : null}
        </div>
      ) : null}
      {saved ? (
        <div className="run-card-status" role="status">
          Saved as <button type="button" className="link-btn" onClick={() => openFileInSidePanel(saved.path)}>{saved.path}</button>.
          {saved.playwright ? null : <> To run it, add Playwright to the project: <code>npm init playwright</code>.</>}
        </div>
      ) : null}
      {error ? <div className="run-card-status run-not-sent" role="alert">{error}</div> : null}
      {open === "video" && video ? <RunVideo path={video} onError={setError} /> : null}
      {open === "screenshot" && screenshot ? <div className="browser-run-media"><AttachmentImage path={screenshot} alt="The page when the test failed" eager /></div> : null}
    </section>
  );
}

function RunVideo({ path, onError }: { path: string; onError: (error: string) => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const failed = useRef(onError);
  failed.current = onError;
  useEffect(() => {
    let url: string | null = null;
    let live = true;
    browserRecording(path).then(
      (bytes) => {
        if (!live) return;
        url = URL.createObjectURL(new Blob([bytes], { type: "video/mp4" }));
        setSrc(url);
      },
      (e) => live && failed.current(errMessage(e)),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  return (
    <div className="browser-run-media">
      {src ? (
        <video src={src} controls autoPlay muted playsInline onError={() => failed.current("The video cannot be played here. Open it from the Finder.")} />
      ) : <Spinner />}
    </div>
  );
}
