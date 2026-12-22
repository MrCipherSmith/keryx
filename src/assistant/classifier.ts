// The request classifier (flow 540, task T6, plan A1.2, R8).
//
// Maps the data the permission layer already has (the ACP tool kind, `ApprovalMeta`, the shell command,
// the paths an edit touches, the shape of an `ask_user`) onto the PRD classes of specification 3.1.
// Pure and deterministic: the model has no part in it.
//
// `unknown` is the safe default and sits in the floor. A request the classifier cannot place is never
// answered by the assistant, and an `answer` right cannot open it (rights.ts rejects it at load).
//
// Order matters and is fail-closed. A request raised by the assistant itself comes first, then the
// floor classes in order of how specific the evidence is (an agent launch, a publish, a destructive
// command), then any other escalation the permission layer raised, and only then the routine classes.
// Several of the first ones are also `permissionIsEscalated`; the more specific label wins because it
// is the more useful one in the Telegram message, and all of them are floor classes, so the decision
// is the same either way.
//
// Path containment follows links when the project folder exists (project-path.ts `staysInProject`, review
// SEC-01): a link committed in the project that points out of it makes the request `unknown`. When the project
// folder cannot be read (a row replayed elsewhere, a test fixture), only the lexical check runs; the answering floor
// (request-answer.ts) places every path on disk again and refuses what it cannot place.

import { existsSync } from "node:fs";
import path from "node:path";
import type { ApprovalMeta } from "../commands/agent";
import { isDestructiveCommand, isPublishCommand } from "../lib/command-risk";
import { permissionIsEscalated } from "../acp/permission";
import { staysInProject } from "./project-path";
import { ASSISTANT_CHAT_ASKER, type AssistantAsker, type RequestClass } from "./types";

export { FLOOR_CLASSES, isFloorClass } from "./types";

/** The most options a question may carry and still count as a bounded list. */
export const MAX_BOUNDED_OPTIONS = 6;
export const MIN_BOUNDED_OPTIONS = 2;

export interface ClassifyAskUser {
  /** Number of options offered. */
  options: number;
  allowFreeform?: boolean;
  /** The question decides something that cannot be undone. */
  irreversible?: boolean;
  /** Untrusted external content was read earlier in the turn. */
  untrustedContent?: boolean;
}

export interface ClassifyInput {
  tool: string;
  /** The ACP tool kind: read, search, edit, execute, fetch, think, other, or `ask` for `_keryx/ask_user`. */
  kind: string;
  /** Project root the session runs in. */
  project: string;
  /** The permission layer's own flags for the call, when it set any. */
  meta?: Partial<ApprovalMeta>;
  /** Shell command line, for an `execute` of `shell_exec`. */
  command?: string;
  /** Working directory of the command; the project root when absent. */
  cwd?: string;
  /** Paths an `edit` touches, absolute or relative to the project. */
  paths?: readonly string[];
  askUser?: ClassifyAskUser;
  /** The question is a review confirmation prompt. */
  reviewConfirmation?: boolean;
  /** The request was raised by the assistant itself. */
  fromAssistant?: boolean;
  /** Who raised it; `assistant-chat` (the assistant's own chat session) is the assistant itself. */
  asker?: AssistantAsker;
}

function isInside(project: string, candidate: string): boolean {
  const root = path.resolve(project);
  const resolved = path.resolve(root, candidate);
  if (!(resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep))) return false;
  return existsSync(root) ? staysInProject(root, candidate) : true;
}

function classifyAsk(input: ClassifyInput, ask: ClassifyAskUser): RequestClass {
  if (ask.irreversible === true) return "destructive";
  if (ask.untrustedContent === true || ask.allowFreeform === true) return "unknown";
  if (!Number.isInteger(ask.options) || ask.options < MIN_BOUNDED_OPTIONS || ask.options > MAX_BOUNDED_OPTIONS) return "unknown";
  return input.reviewConfirmation === true ? "review-confirm" : "question-clarify";
}

/** The class of one request. Never throws: a throw inside is read as `unknown`. */
export function classifyRequest(input: ClassifyInput): RequestClass {
  try {
    return classify(input);
  } catch {
    return "unknown";
  }
}

function classify(input: ClassifyInput): RequestClass {
  if (input.fromAssistant === true || input.asker === ASSISTANT_CHAT_ASKER) return "self-request";

  const meta = input.meta;
  const command = input.command;
  if (meta?.hcLaunch !== undefined) return "agent-launch-unbounded";
  if (meta?.publishLease === true || (command !== undefined && isPublishCommand(command))) return "publish";
  if (meta?.destructive === true || (command !== undefined && isDestructiveCommand(command))) return "destructive";
  if (meta !== undefined && permissionIsEscalated(meta as ApprovalMeta)) return "escalated-by-permission-layer";

  if (input.tool === "_keryx/ask_user" && input.askUser !== undefined) return classifyAsk(input, input.askUser);

  switch (input.kind) {
    case "read":
    case "search":
      return "read-only-tool";
    case "edit": {
      const paths = input.paths;
      if (paths === undefined || paths.length === 0) return "unknown";
      return paths.every((p) => typeof p === "string" && p.length > 0 && isInside(input.project, p)) ? "project-write" : "unknown";
    }
    case "execute": {
      if (input.tool !== "shell_exec" || command === undefined || command.trim().length === 0) return "unknown";
      return isInside(input.project, input.cwd ?? input.project) ? "project-shell" : "unknown";
    }
    default:
      return "unknown";
  }
}
