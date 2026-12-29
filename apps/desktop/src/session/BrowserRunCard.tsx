import { useEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Badge } from "../components/Status";
import { Spinner } from "../components/ui";
import { errMessage } from "../lib/format";
import { browserRecording, browserShowRecording } from "../platform/panels";
import { AttachmentImage } from "./AttachmentImage";
import { formatDuration } from "./duration";
import type { BrowserRunReport } from "./browserRun";
import { visibleProse } from "./toolInput";

const TITLE = { passed: "Browser test passed", failed: "Browser test failed", stopped: "Browser test stopped" } as const;

/** How the agent's browser test went, with its video and the screenshot of its failure on demand. */
export function BrowserRunCard({ report }: { report: BrowserRunReport }) {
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
        <span className="run-card-dur">{formatDuration(ms)}</span>
      </div>
      {end?.text ? <div className="run-card-status browser-run-why">{visibleProse(end.text)}</div> : null}
      {video || screenshot ? (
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
