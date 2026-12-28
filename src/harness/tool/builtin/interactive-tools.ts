// Read-only builtin tools for interactive agent mode (flow 033 / SA-01 Flow A).
//
// The durable `ToolExecutorPort.invoke` returns a HASHED receipt (`ToolResult`
// with `outputHash`, not content) — it cannot feed content back to a live model.
// So agent mode uses this lightweight, content-returning tool layer instead: it
// reuses the neutral `NormalizedToolDefinition` shape (name + description + JSON
// `inputSchema` + `risk`) and the `ToolRisk` classes, but its executor returns
// the actual output text the model needs.
//
// Every tool here is risk `read` and is CONFINED to the project root: a path that
// resolves outside the root (via `..` or an absolute escape) is rejected and
// nothing outside the root is ever read.

import { readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { lstatSync, realpathSync, statSync } from "node:fs";
import type { NormalizedToolDefinition } from "../../provider/types";
import type { AgentDeps, AgentIO } from "../../../commands/agent";
import type { CardChoice, ConfirmedCard } from "../../../lib/operator-card";
import { IMAGE_SNIFF_BYTES, type ImageMime, imageSize, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE, sniffImage } from "../../images/image-file";
import type { OpenedImage } from "../../images/message-images";
import { sentFile } from "../../images/sent-files";
import { resolveSpillReadable } from "../output-spill";
import type { WorkOriginRef } from "./work-origin";

/** The content-returning result of an interactive tool invocation. */
export interface InteractiveToolResult {
  output: string;
  isError: boolean;
  /** External content may be shown, but cannot authorize further tools this turn. */
  untrusted?: boolean;
  /**
   * Flow 393 AC11: the whole of an output the tool had to shorten for `output`. The agent loop
   * writes `full` (redacted) to the session's spill directory and shows the model `render(path)`;
   * `render(undefined)` is the view when nothing could be saved. `output` is always `render(undefined)`,
   * so a caller that ignores this field still gets a bounded result.
   */
  spill?: {
    full: string;
    render: (savedTo: string | undefined) => string;
  };
  /** A picture the call opened. The agent loop keeps it with the result, and the model sees it. */
  image?: OpenedImage;
  /** `shell_exec` only: how the command ended, as facts rather than the words in `output` (ADR-0003). */
  shellRun?: ShellRunFacts;
  /**
   * Set by the driver, never by a tool: the call's operator card was put to a person and not confirmed. `unanswered` is
   * how long it waited when nobody answered; absent, the person said no. The review gate reads it (completion-gate.ts).
   */
  unconfirmedCard?: { tool: string; package?: string; unanswered?: string };
}

/**
 * How one `shell_exec` command ended. The assistant chat's shell audit journal reads it; the model sees `output` only.
 *
 *   `exited`       ran to its end; `exitCode` says how
 *   `killed`       stopped by keryx (`killReason`: idle, over-cap, …)
 *   `timed-out`    the per-command deadline killed it
 *   `aborted`      the run's own stop killed it
 *   `running`      still running as a background task (`taskId`)
 *   `not-started`  refused or failed before it ran
 *   `unknown`      its exit status was lost
 */
export interface ShellRunFacts {
  readonly status: "exited" | "killed" | "timed-out" | "aborted" | "running" | "not-started" | "unknown";
  readonly exitCode?: number;
  readonly killReason?: string;
  readonly taskId?: string;
  /** Bytes the command wrote to stdout and stderr together, when they were counted. */
  readonly outputBytes?: number;
}

/**
 * What a tool may learn about the turn it is running inside (flow 266, D-15).
 *
 * Optional, and every existing tool ignores it: the loop used to check the abort
 * signal only BETWEEN calls, so a tool that waits was uninterruptible by
 * construction — the operator's stop could not reach it and the turn could not
 * end until the wait's own bound fired.
 *
 * The rule an aborted tool follows is release, not kill: `shell_task_wait` and
 * `shell_exec`'s yield return promptly with the tasks still RUNNING, and their
 * completions are delivered afterwards by the flow-265 drain. Aborting a wait
 * says "stop waiting", never "stop the work".
 */
export interface InteractiveToolContext {
  /** Native reviewer only: the operator owns this wait, independently of tool permission or approval. */
  onReviewerWait?: (waiting: boolean) => void;
  /** Aborted when the operator interrupts the turn this call belongs to. */
  signal?: AbortSignal;
  /**
   * Flow 295 (F8): the one-time token `confirmation` issued for THIS call. The driver
   * passes it only after the operator approved the card, so a tool that stores
   * something on confirmation can refuse an invoke that never went through the card.
   */
  confirmationToken?: string;
  /**
   * Flow 456 (AC1): where the operator answered the card of THIS call. `remote` when the yes came from the
   * remote topic (the approval mirror or a Telegram-started turn), `local` when it came from this shell. Set
   * only together with {@link confirmationToken}; a tool that records the operator's decision labels it from here.
   */
  confirmationVia?: "local" | "remote" | "auto";
  /** Flow 464 (AC1): the Telegram user id that pressed the remote card, and when. Set only with `confirmationVia: "remote"`. */
  confirmationPressedBy?: number;
  confirmationPressedAt?: string;
  /** The operator pressed the card's second yes: the id of the `choice` its `confirmation` returned. Absent: the plain yes. */
  confirmationChoice?: string;
  /** The card the operator answered, as the host recorded it: its request id and the surface it was answered on. */
  confirmationCard?: ConfirmedCard;
  /**
   * Flow 425: untrusted external content was read earlier in this turn. `ask_user` copies it onto the question, so
   * the review arbiter can tell a question that may have been shaped by that content and never decide it.
   */
  untrustedContentSeen?: boolean;
  /**
   * The id the host shows the person for THIS call, when it has one that differs from the model's own
   * (`keryx acp --profile shell`: the `tool_call` the client was shown). `spawn_subagent` copies it onto
   * its fleet events as `parentToolCallId` so a surface can link a subagent to the call that spawned it.
   * Absent in `keryx shell`; every other tool ignores it.
   */
  toolCallId?: string;
  /** `review_dispatch` only: the host's own `spawn_subagent`, wrapped for this turn, that starts its reviewers. */
  reviewerSpawnTool?: InteractiveTool;
  /**
   * Where the turn this call runs in began (`keryx acp`, `work-origin.ts`): a tool that starts work outliving the call
   * (a managed child, a message to one, a nested shell, a text for a project's session) hands it on, so that work asks as its turn does.
   */
  workOrigin?: WorkOriginRef;
  /**
   * `spawn_subagent` only: the parent turn's own gate — its approver, permission mode, plan posture and
   * auto-approval notice, read live. A `general` child answers its mutating calls through exactly these,
   * so it has the parent's permissions and no more. `review_dispatch` gets `ownerRisk` alone,
   * for the reviewers it spawns. Every other tool ignores it.
   */
  parentGate?: Pick<AgentIO, "requestApproval" | "permissionMode" | "readOnly" | "onAutoApproved" | "beforeMutation" | "ownerRisk"> & {
    /** The parent's publish-lease view, so a child's `git push` meets the same floor as the parent's. */
    busLeases?: AgentDeps["busLeases"];
    /**
     * A host that audits what runs under its gate (the assistant chat's shell audit, ADR-0003): a child under this
     * gate reports every tool call and result here, with who it is. It only listens; nothing it does reaches the child.
     */
    observeTool?: SubagentToolObserver;
  };
}

/** A subagent running under its parent's gate, as `spawn_subagent` names it to {@link SubagentToolObserver}. */
export interface SubagentIdentity {
  /** The child's worker id in this process (`sub:<n>`), also on its fleet events and its approval asks (`subagentId`). */
  readonly id: string;
  /** The label the parent gave it, or `sub-<n>`. */
  readonly label: string;
  /** The child's mode (`general`). */
  readonly mode: string;
  /** The folder the child works in. */
  readonly cwd: string;
  /** The host's id for the `spawn_subagent` call that started it ({@link InteractiveToolContext.toolCallId}). */
  readonly spawnToolCallId?: string;
}

/** What a child under the parent's gate reports of its own tool calls. Never throws into the child. */
export interface SubagentToolObserver {
  onToolCall(name: string, input: string, who: SubagentIdentity): void;
  onToolResult(name: string, result: InteractiveToolResult, who: SubagentIdentity): void;
}

/** A tool the interactive agent can offer to the model and execute for content. */
export interface InteractiveTool {
  definition: NormalizedToolDefinition;
  invoke: (input: Record<string, unknown>, ctx?: InteractiveToolContext) => Promise<InteractiveToolResult>;
  /**
   * Flow 441 AC6: the directory a shell tool runs its commands in, or `apply_patch` applies its patch in. The trust routine table judges a command
   * (`bun test`, a review command's path flags) from here, not from the process working directory; absent, the
   * process working directory stands in.
   */
  workingDirectory?: string;
  /**
   * Flow 295 (AC7): a tool whose every call needs the OPERATOR's explicit yes, whatever
   * the permission mode. `auto` included, it is never auto-approved, never remembered,
   * and never offered "always". The driver awaits this before asking. A `card` becomes
   * `ApprovalMeta.card` (the exact text the operator confirms). An `error` refuses the
   * call without asking. Only a `write`-risk tool may carry it.
   */
  confirmation?: (
    input: Record<string, unknown>,
    ctx?: Pick<InteractiveToolContext, "workOrigin">,
  ) => Promise<
    | {
        readonly card: readonly string[];
        readonly token?: string;
        /** Flow 456: the question the dialog asks (`ApprovalMeta.cardTitle`). Absent: the schedule wording. */
        readonly title?: string;
        /** A second yes (`ApprovalMeta.cardChoice`): a surface that cannot show it offers the plain yes only. */
        readonly choice?: CardChoice;
        /** Why Auto mode may not answer this card although the tool has `autoModeGrant`: the operator is asked instead. */
        readonly autoModeRefusal?: string;
      }
    | {
        readonly error: string;
        /** The error carries text from outside (a project session's words, a project's state): the refusal is marked as a result would be. */
        readonly untrusted?: true;
      }
  >;
  /**
   * Whether THIS call needs the `confirmation` card. Absent: every call does. False: the call goes through the ordinary
   * gate of its risk and mode (the assistant's `project_request_answer` on a request it may answer itself; a request it
   * may not answer always takes the card). `untrusted`: outside text was read before this call. Synchronous, with no side
   * effect.
   */
  confirmationApplies?: (input: Record<string, unknown>, untrusted?: boolean) => boolean;
  /**
   * The owner's own message already covers THIS write, so a session in Ask runs it as one in Trust does. Only for a call
   * whose own check decided so in code; outside text read before it, a card, a risk and a hook still ask.
   */
  coveredByOwner?: (input: Record<string, unknown>) => boolean;
  /** Flow 295 (F8): called with the confirmation's token when the operator declined, so the tool drops its draft. */
  confirmationDeclined?: (token: string) => void;
  /**
   * The session's `auto` permission mode answers this tool's card itself (`confirmationVia: "auto"`): the operator chose
   * Auto for decisions of this kind. Only a card whose effect stays inside local review state carries it; a GitHub write
   * never does. A hook's ask still asks.
   */
  autoModeGrant?: boolean;
  /**
   * A refusal the tool can state from the call's input and the session's state alone, before anyone is asked to
   * approve the call: the driver returns it as the call's result and does not ask. Undefined when the call may go
   * on to its approval. Read only for a `delegate`-risk tool (`spawn_subagent`'s managed start in `ask` mode,
   * keryx-external-child-channel D-11) and a `write`-risk tool (the assistant's `project_session_send` to a
   * project the registry does not hold, flow 541); synchronous, with no side effect.
   */
  refuseBeforeApproval?: (
    input: Record<string, unknown>,
    ctx?: Pick<InteractiveToolContext, "workOrigin">,
  ) => InteractiveToolResult | undefined;
  /**
   * As `refuseBeforeApproval`, for a check of the input that has to wait (a schema read from disk). Asked after it, and
   * read only for a `delegate`-risk tool (`spawn_subagent`'s brief of a managed child). No side effect.
   */
  validateBeforeApproval?: (input: Record<string, unknown>) => Promise<InteractiveToolResult | undefined>;
  /**
   * One line, in keryx's words, saying what a `write`-risk call acts on, shown on its approval (`ApprovalMeta.summary`):
   * the assistant's `project_request_answer` names the request it answers. Synchronous, with no side effect.
   */
  approvalSummary?: (input: Record<string, unknown>) => string | undefined;
}

/** Read-file output cap so a tool result stays modest. */
const MAX_READ_BYTES = 20_000;

interface ReadPart {
  text: string;
  nextLine?: number;
  pastEnd: boolean;
  lines: number;
}

/**
 * Read up to `cap` characters of `stream` starting at 1-based `startLine`.
 *
 * `read_file` used to return the first 20 KB of a file and nothing else — no
 * offset, no range — so content past the head was unreachable however the model
 * asked. The arena's one gold file keryx did name was clipped exactly there.
 * Lines, not bytes, because the line numbers the model holds are the ones
 * `search_code` and `graph_symbol` print.
 *
 * `nextLine` is set when the file continues past what was returned; the text is
 * cut at the last whole line so the continuation starts cleanly.
 */
export async function readFromLine(
  stream: ReadableStream<Uint8Array>,
  startLine: number,
  cap: number,
): Promise<ReadPart> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let line = 1;
  let out = "";
  let overflowed = false;
  let sawAny = false;
  let endsWithNewline = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      let text = done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (text.length > 0) {
        sawAny = true;
        endsWithNewline = text.endsWith("\n");
      }
      if (line < startLine) {
        let from = 0;
        while (line < startLine) {
          const newline = text.indexOf("\n", from);
          if (newline === -1) break;
          from = newline + 1;
          line += 1;
        }
        text = line < startLine ? "" : text.slice(from);
      }
      out += text;
      if (out.length > cap) {
        overflowed = true;
        break;
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  // `line` counts newlines + 1, so a file ending in "\n" would read one line longer
  // than it is — and start_line = length + 1 would return nothing instead of saying
  // it was past the end.
  const lines = !sawAny ? 0 : endsWithNewline ? line - 1 : line;
  if (!overflowed && (line < startLine || (out.length === 0 && startLine > lines))) {
    return { text: "", pastEnd: true, lines };
  }
  if (!overflowed) {
    return { text: out, pastEnd: false, lines };
  }
  const kept = out.slice(0, cap);
  const lastBreak = kept.lastIndexOf("\n");
  const body = lastBreak >= 0 ? kept.slice(0, lastBreak + 1) : kept;
  const shownLines = (body.match(/\n/g) ?? []).length;
  return { text: body, nextLine: startLine + shownLines, pastEnd: false, lines: line };
}

/**
 * The read_file result for a part that is not past the end: the text, plus the
 * paging notice when the source continues. `source` names what was read in the
 * notice ("a 4096-byte file", "the file").
 */
export function readPartResult(part: ReadPart, startLine: number, source: string): InteractiveToolResult {
  if (part.nextLine === undefined) {
    return { output: part.text, isError: false };
  }
  // Lines, not a byte count: "read 19,990 of 100,000 bytes" at start_line 1500
  // compared characters from that line with the whole file's bytes, and told
  // the model something false about how much was left.
  const notice =
    part.nextLine > startLine
      ? `truncated: showed lines ${startLine}–${part.nextLine - 1} of ${source}; continue with start_line: ${part.nextLine}`
      : `truncated: line ${startLine} alone is longer than ${MAX_READ_BYTES} characters, in ${source} — search_code finds text inside it`;
  return { output: `${part.text}\n…(${notice})`, isError: false };
}

/**
 * read_file's `start_line` (default 1), or `undefined` when it is not a positive
 * integer — the value the local tool refuses. Exported so a client-routed
 * read_file (ACP) applies the same rule before it asks the client.
 */
export function readFileStartLine(input: Readonly<Record<string, unknown>>): number | undefined {
  const startLine = input.start_line ?? 1;
  return typeof startLine === "number" && Number.isInteger(startLine) && startLine >= 1 ? startLine : undefined;
}

/**
 * Shape text another party read for read_file (ACP's `fs/read_text_file`, which
 * already starts at `startLine`) under the local tool's contract: at most
 * MAX_READ_BYTES characters, cut on a line boundary, with the same continuation
 * notice. Returns `undefined` for an empty reply past line 1 — that is past the
 * end, and only the caller's local read can say how long the file is.
 */
export async function pageReadText(text: string, startLine: number): Promise<InteractiveToolResult | undefined> {
  if (text.length === 0 && startLine > 1) {
    return undefined;
  }
  const part = await readFromLine(new Blob([text]).stream(), 1, MAX_READ_BYTES);
  const shifted = part.nextLine === undefined ? part : { ...part, nextLine: part.nextLine + startLine - 1 };
  return readPartResult(shifted, startLine, "the file");
}

/**
 * Resolve `candidate` (relative to `root`) and confine it to `root`. Returns the
 * absolute path, or `null` when it escapes.
 *
 * The check is on the REAL path. A purely lexical comparison — which this was —
 * is satisfied by a symlink inside the root that points outside it, and then
 * reads the target anyway. It is also segment-wise, so an in-project file named
 * `..hidden.ts` is not mistaken for a traversal.
 *
 * A path that does not exist yet is resolved through its NEAREST EXISTING
 * ANCESTOR (flow 292): that ancestor's real path, plus the segments that do not
 * exist yet. Checking such a path lexically — which this did until flow 292 —
 * let a not-yet-existing file under a symlinked directory that points outside
 * the root pass, and a WRITER then created it outside. A dangling symlink on the
 * way is refused outright: its target is unknowable without following it, and a
 * write through it would land wherever it points. Paths that exist resolve
 * exactly as before, so read-only callers see no change; callers still surface
 * their own not-found error.
 */
export function confineToRoot(root: string, candidate: string | undefined): string | null {
  const rootReal = realpathOr(root);
  const target = resolve(rootReal, candidate ?? ".");
  const effective = realpathThroughAncestors(target);
  if (effective === undefined) {
    return null; // a dangling symlink on the path: refuse rather than guess
  }

  if (effective === rootReal) {
    return rootReal; // the root itself
  }
  const rel = relative(rootReal, effective);
  if (rel === "" || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
    return null; // escapes the root
  }
  return effective;
}

/** Real path when it resolves, the lexical path otherwise (target may not exist yet). */
function realpathOr(candidate: string): string {
  try {
    return realpathSync(candidate);
  } catch {
    return resolve(candidate);
  }
}

/**
 * The real path of `absolute`, or — when it does not exist — the real path of
 * its nearest existing ancestor joined with the segments below it. Undefined
 * when a segment on the way exists as a symlink whose target does not (a
 * dangling link), because following it is the only way to learn where it goes.
 */
function realpathThroughAncestors(absolute: string): string | undefined {
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const real = realpathSync(current);
      return missing.length === 0 ? real : join(real, ...missing.reverse());
    } catch {
      try {
        // It exists but does not resolve: a dangling (or looping) symlink.
        lstatSync(current);
        return undefined;
      } catch {
        // Genuinely absent — step up one level.
      }
      const parent = dirname(current);
      if (parent === current) {
        return resolve(absolute);
      }
      missing.push(basename(current));
      current = parent;
    }
  }
}

/** A picture as `read_file` returns it, or why it cannot be shown. */
async function openImage(file: Blob, mime: ImageMime): Promise<InteractiveToolResult> {
  const smaller = "Make a smaller copy with shell_exec (macOS: `sips -Z 1600 <picture> --out <copy>`) and open that.";
  if (file.size > MAX_IMAGE_BYTES) {
    return { output: `read_file: the picture is ${megabytes(file.size)}, and at most ${megabytes(MAX_IMAGE_BYTES)} can be shown. ${smaller}`, isError: true };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const size = imageSize(bytes, mime);
  if (size === undefined) return { output: `read_file: this ${mime} file is damaged and cannot be shown.`, isError: true };
  const { width, height } = size;
  if (Math.max(width, height) > MAX_IMAGE_SIDE) {
    return { output: `read_file: the picture is ${width}x${height} px, and at most ${MAX_IMAGE_SIDE} px a side can be shown. ${smaller}`, isError: true };
  }
  return {
    output: `Picture: ${mime}, ${width}x${height} px, ${megabytes(file.size)}. It comes with this result; if you do not see it, say so instead of guessing what it shows.`,
    isError: false,
    image: { mime, bytes, width, height },
  };
}

const megabytes = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(2)} MB`;

/**
 * The three read-only builtin tools, bound to `root` (the project root).
 *
 * `options.getSessionDir` (flow 387 T14) is a LAZY getter for the live session dir:
 * `read_file` may additionally read `<sessionDir>/tool-output/**` by absolute path,
 * so the spilled output the model is told about is openable. Omitted (subagents,
 * trigger/ACP rosters — none of which spill) → project root only, as before.
 */
export function resolveReferenceFolders(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 16) throw new Error("Expected at most 16 reference folders");
  const folders = new Set<string>();
  for (const path of value) {
    if (typeof path !== "string" || !isAbsolute(path) || /\p{Cc}/u.test(path)) {
      throw new Error("Reference folders must be absolute paths without control characters");
    }
    try {
      const folder = realpathSync(path);
      if (!statSync(folder).isDirectory()) throw new Error("Not a directory");
      folders.add(folder);
    } catch {
      throw new Error(`Reference folder is missing or not a directory: ${path}`);
    }
  }
  return [...folders];
}

export function builtinReadOnlyTools(
  root: string,
  options: { getSessionDir?: () => string | undefined; referenceFolders?: readonly string[] } = {},
): InteractiveTool[] {
  const folders = options.referenceFolders ?? [];
  const referenceTarget = (path: string): string | null => {
    if (folders.length === 0 || !isAbsolute(path)) return null;
    const target = realpathThroughAncestors(resolve(path));
    if (target === undefined) return null;
    for (const folder of folders) {
      const rel = relative(folder, target);
      if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`)) return target;
    }
    return null;
  };
  const getCwd: InteractiveTool = {
    definition: {
      name: "get_cwd",
      description: "Return the current working directory (the project root).",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      risk: "read",
    },
    invoke: async () => ({ output: root, isError: false }),
  };

  const listDir: InteractiveTool = {
    definition: {
      name: "list_dir",
      description:
        "List the entries of a directory inside the project. Input: { path?: string } relative to the project root (default '.').",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
        additionalProperties: false,
      },
      risk: "read",
    },
    invoke: async (input) => {
      const requested = typeof input.path === "string" ? input.path : ".";
      const target = confineToRoot(root, requested) ?? referenceTarget(requested);
      if (target === null) {
        return { output: `path escapes the project root: ${requested}`, isError: true };
      }
      try {
        const entries = await readdir(target, { withFileTypes: true });
        const lines = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort();
        return { output: lines.length > 0 ? lines.join("\n") : "(empty)", isError: false };
      } catch (cause) {
        return {
          output: `list_dir failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          isError: true,
        };
      }
    },
  };

  const readFileTool: InteractiveTool = {
    definition: {
      name: "read_file",
      description:
        "Read a UTF-8 text file inside the project. Input: { path: string, start_line?: number } — path " +
        "relative to the project root, start_line 1-based (default 1). Returns at most " +
        `${MAX_READ_BYTES} characters from start_line. When the file continues past that, the output ends ` +
        "with a notice naming the start_line to read the next part from — use it to page through a large " +
        "file, or jump straight to a line that search_code or graph_symbol reported. " +
        "Also opens a picture (PNG, JPEG, GIF, WebP): you see it. A file the operator attached or sent opens by the path you were given.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" }, start_line: { type: "integer", minimum: 1 } },
        required: ["path"],
        additionalProperties: false,
      },
      risk: "read",
    },
    invoke: async (input) => {
      const requested = typeof input.path === "string" ? input.path : "";
      if (requested.length === 0) {
        return { output: "read_file requires a non-empty 'path'", isError: true };
      }
      const startLine = readFileStartLine(input);
      if (startLine === undefined) {
        return { output: "read_file: start_line must be a positive integer", isError: true };
      }
      // Flow 387 T14: the project root first; failing that, ONLY the live session's
      // spilled-output directory (read-only, realpath-confined, absolute paths).
      const own = confineToRoot(root, requested) ?? referenceTarget(requested) ?? resolveSpillReadable(options.getSessionDir?.(), requested);
      const target = own ?? sentFile(requested);
      if (target === undefined) {
        return {
          output:
            `path escapes the project root: ${requested}. read_file only reads inside the working directory (${root}); ` +
            `for a file outside it use shell_exec \`cat <path>\`, or run keryx from a directory that contains it. ` +
            `To see a picture outside it, copy the picture inside with shell_exec first.`,
          isError: true,
        };
      }
      try {
        const file = Bun.file(target);
        const size = file.size;
        // What such a file holds is data, whoever sent it.
        const outside = own === null ? { untrusted: true } : {};
        const mime = sniffImage(new Uint8Array(await file.slice(0, IMAGE_SNIFF_BYTES).arrayBuffer()));
        if (mime !== undefined) return { ...(await openImage(file, mime)), ...outside };
        if (startLine === 1 && size <= MAX_READ_BYTES) {
          return { output: await file.text(), isError: false, ...outside };
        }
        // Streamed, never loaded whole: the model can issue this freely and in
        // parallel, and reading a 256 MiB file to return 20 KB of it cost 256 MiB
        // of RSS once (stress findings T1/L3). The stream is cancelled as soon as
        // the cap is filled.
        const part = await readFromLine(file.stream(), startLine, MAX_READ_BYTES);
        if (part.pastEnd) {
          return {
            output: `read_file: start_line ${startLine} is past the end of the file (it has ${part.lines} lines)`,
            isError: true,
          };
        }
        return { ...readPartResult(part, startLine, `a ${size}-byte file`), ...outside };
      } catch (cause) {
        return {
          output: `read_file failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          isError: true,
        };
      }
    },
  };

  const tools = [getCwd, listDir, readFileTool];
  if (folders.length > 0) tools.push({
    definition: {
      name: "list_reference_folders",
      description: "List configured read-only reference folders. Use their absolute paths with list_dir and read_file.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      risk: "read",
    },
    invoke: async () => ({ output: JSON.stringify(folders), isError: false }),
  });
  return tools;
}
