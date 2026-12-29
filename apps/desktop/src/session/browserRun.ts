import type { Item } from "./reducer";

/** What a finished `browser_run` call tells of its test. */
export interface BrowserRunReport {
  outcome: "passed" | "failed" | "stopped";
  steps: number;
  ms: number;
  /** The step it ended at and why, unless it passed. */
  end: { step: number; text: string } | null;
  /** The page logged errors, or had requests that failed. */
  pageErrors: boolean;
  video: string | null;
  screenshot: string | null;
}

const PASSED = /^PASSED: (\d+) steps in (\d+) ms$/;
const ENDED = /^(FAILED|STOPPED by the user) at step (\d+) of (\d+) after (\d+) ms/;

const lastMatch = (lines: readonly string[], pattern: RegExp): string | null => {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = pattern.exec(lines[i] ?? "");
    if (m) return m[1] ?? null;
  }
  return null;
};

/**
 * The report in a tool call's output; `null` for any other call, and for a run that never began.
 * The output also holds the page's own words, which can look like the host's lines: only what stands
 * where the host puts it counts. The lines that name the files come after the page's words, so the
 * last one is taken; and the host opens nothing but this project's recordings and images.
 */
export function browserRunReport(item: Extract<Item, { kind: "tool" }>): BrowserRunReport | null {
  if (!/(^|[^a-z])browser_run$/.test(item.title) || typeof item.rawOutput !== "string") return null;
  const lines = item.rawOutput.split("\n");
  // Text of keryx's own may stand before the host's.
  const at = lines.findIndex((l) => PASSED.test(l) || ENDED.test(l));
  if (at < 0) return null;
  const head = lines[at] ?? "";
  const passed = PASSED.exec(head);
  const ended = ENDED.exec(head);
  const report = lines.slice(at + 1);
  const page = report.findIndex((l) => /^(the page now:|changes on the page:|nothing changed on the page|The page is on another site now)/.test(l));
  const own = page < 0 ? report : report.slice(0, page);
  const step = ended ? Number(ended[2]) : 0;
  const line = own.find((l) => l.startsWith(`${step} FAILED `) || l.startsWith(`${step} STOPPED `));
  return {
    outcome: passed ? "passed" : ended?.[1] === "FAILED" ? "failed" : "stopped",
    steps: Number(passed ? passed[1] : ended?.[3]),
    ms: Number(passed ? passed[2] : ended?.[4]),
    end: ended ? { step, text: (line ?? "").replace(/^\d+ (FAILED|STOPPED) /, "") } : null,
    pageErrors: own.some((l) => l === "console errors:" || l === "failed requests:"),
    video: lastMatch(report, /^video of the run for the user: (.+\.mp4) \(\d/),
    screenshot: lastMatch(report, /^screenshot of the failure: (.+\.png)$/),
  };
}
