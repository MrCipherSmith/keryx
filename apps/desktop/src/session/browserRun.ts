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

const VIDEO = /^video of the run for the user: (.+\.mp4) \(\d/;
const SCREENSHOT = /^screenshot of the failure: (.+\.png)$/;
const FILES = /^(no )?(video of the run|screenshot of the failure)/;

/** The tool a call is for: keryx's own agent calls every MCP tool through `use_tool`. */
function toolOf(item: Extract<Item, { kind: "tool" }>): string {
  const input = item.rawInput;
  if (item.title === "use_tool" && typeof input === "object" && input !== null && "tool_name" in input) return String(input.tool_name);
  return item.title;
}

/**
 * The host's text in a call's output. `use_tool` gives the MCP content as JSON, cut at a size, so the
 * text may have no end; what came through whole is read.
 */
function hostText(output: string): string {
  if (!/^\s*\[/.test(output)) return output;
  const start = /"text":\s*"/.exec(output);
  if (!start) return output;
  const from = start.index + start[0].length;
  const whole = /^(?:[^"\\]|\\u[\da-fA-F]{4}|\\[^u])*/.exec(output.slice(from))?.[0] ?? "";
  try {
    // A cut text is followed by the note about the cut, whose line breaks are real ones.
    return JSON.parse(`"${whole.replaceAll("\n", "\\n")}"`) as string;
  } catch {
    return "";
  }
}

/**
 * The report in a tool call's output; `null` for any other call, and for a run that never began.
 * The output also holds the page's own words, which can look like the host's lines. So the outcome is
 * the first line that is one, and the files are named right after it, before any word of the page.
 */
export function browserRunReport(item: Extract<Item, { kind: "tool" }>): BrowserRunReport | null {
  if (!/(^|[^a-z])browser_run$/.test(toolOf(item)) || typeof item.rawOutput !== "string") return null;
  const lines = hostText(item.rawOutput).split("\n");
  const at = lines.findIndex((l) => PASSED.test(l) || ENDED.test(l));
  if (at < 0) return null;
  const head = lines[at] ?? "";
  const passed = PASSED.exec(head);
  const ended = ENDED.exec(head);
  const report = lines.slice(at + 1);
  const steps = report.findIndex((l) => !FILES.test(l));
  const files = steps < 0 ? report : report.slice(0, steps);
  const named = (pattern: RegExp) => files.map((l) => pattern.exec(l)?.[1]).find((path) => path !== undefined) ?? null;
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
    video: named(VIDEO),
    screenshot: named(SCREENSHOT),
  };
}
