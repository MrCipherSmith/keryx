// The texts of a request, and what is masked in them: one reading for the gate that decides whether a request may leave
// for Telegram (`broker.ts`) and for the card that shows it (`escalation.ts`, `../acp/topic-approval.ts`).
//
// A request is judged by its own texts, with their real line breaks and quotes. Its JSON form writes a line break as `\n`
// and a quote as `\"`, so a rule for a label and the line below it, or for a quoted password, does not match there. Pure.

import { detectPii, detectSecrets, redactSensitiveLines, redactSensitiveText } from "../security/service";
import { readableArgs } from "./naming";
import type { AssistantRequest } from "./types";

/** Whether the only thing the detectors see in this folder name is a phone number. */
function readsOnlyAsPhone(segment: string): boolean {
  const probe = `/${segment}/`;
  return detectSecrets(probe).length === 0 && detectPii(probe).every((match) => match.policyId === "pii.phone");
}

/** A character no text holds for a reason: it stands for a folder name while a text is judged. */
const FOLDER_MARK = "\uE0F0";

interface ProjectFolder {
  readonly pattern: RegExp;
  readonly path: string;
  readonly marked: string;
}

/**
 * The folders of the project's own path whose names are digits alone and read as a phone number
 * (`/private/tmp/claude-502/s/906515792823`), deepest first: marking a parent would stop the longer path from matching.
 */
function numericFolders(project: string): ProjectFolder[] {
  const segments = project.split("/");
  const folders: ProjectFolder[] = [];
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index] ?? "";
    if (!/^\d+$/.test(segment) || !readsOnlyAsPhone(segment)) continue;
    const parent = `${segments.slice(0, index).join("/")}/`;
    const path = `${parent}${segment}`;
    folders.push({ path, marked: `${parent}${FOLDER_MARK}${index}${FOLDER_MARK}`, pattern: new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.+-])`, "g") });
  }
  return folders;
}

const mask = (text: string): string => redactSensitiveLines(redactSensitiveText(text));

/**
 * What masks a text of a request of `project`: secrets and personal data, but for the numeric folder names of the
 * project's own path, wherever that path appears. The same number anywhere else is masked.
 */
export function requestMask(project: string): (text: string) => string {
  const folders = numericFolders(project);
  if (folders.length === 0) return mask;
  return (text) => {
    if (text.includes(FOLDER_MARK)) return mask(text);
    const marked = folders.reduce((out, folder) => out.replace(folder.pattern, () => folder.marked), text);
    const masked = mask(marked);
    // Shallowest first: a deeper path was marked with its parent still in it.
    return folders.reduceRight((out, folder) => out.replaceAll(folder.marked, () => folder.path), masked);
  };
}

const parsedJson = (text: string): unknown => {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** The string literals of a JSON text that was cut or stands inside other text, each with the key before it. */
function literalsOf(text: string): string[] {
  const texts: string[] = [];
  for (const match of text.matchAll(/(?:"((?:[^"\\]|\\.){1,200})"\s*:\s*)?"((?:[^"\\]|\\[^])*)(?:"|\\?$)/g)) {
    let value: string;
    try {
      value = JSON.parse(`"${match[2]!.replace(/\\(?:u[0-9a-fA-F]{0,3})?$/, "").replace(/[\r\n\t]/g, (char) => JSON.stringify(char).slice(1, -1))}"`) as string;
    } catch {
      // A real line break inside the quotes, or an escape JSON does not know: as it is written.
      value = match[2]!;
    }
    texts.push(value);
    if (match[1] !== undefined) texts.push(`${match[1]}: ${value}`);
  }
  return texts;
}

/** The words of a command as one line; a word with spaces in quotes. */
const commandLine = (words: readonly unknown[]): string =>
  words.filter((word) => typeof word === "string" || typeof word === "number").map((word) => (/\s/.test(String(word)) ? JSON.stringify(word) : String(word))).join(" ");

/** Every text in `value`, and each one that has a name as `name: text`: the name may be the label that makes it a secret. */
function textsIn(value: unknown, name: string | undefined, into: string[], depth = 0): void {
  if (value === undefined || value === null || typeof value === "boolean") return;
  if (typeof value === "string" || typeof value === "number") {
    const text = String(value);
    const parsed = typeof value === "string" ? parsedJson(text) : undefined;
    if (typeof parsed === "object" && parsed !== null && depth < 8) {
      textsIn(parsed, name, into, depth + 1);
      return;
    }
    into.push(text);
    // Arguments cut to their limit are no whole JSON any more, and a card may name a call with its JSON in it.
    if (/[{[]\s*\\?"/.test(text)) into.push(...literalsOf(text));
    if (name !== undefined) into.push(`${name}: ${text}`);
    return;
  }
  if (typeof value !== "object") return;
  if (depth >= 8) {
    into.push(JSON.stringify(value) ?? "");
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) textsIn(entry, name, into, depth + 1);
    if (value.some((entry) => typeof entry === "string" && entry.startsWith("-"))) into.push(commandLine(value));
    return;
  }
  const record = value as Record<string, unknown>;
  for (const [key, entry] of Object.entries(record)) {
    textsIn(entry, key, into, depth + 1);
    if (key === "value" && name !== undefined && typeof entry === "string") into.push(`${name}: ${entry}`);
  }
  // `{name: "DB_PASSWORD", value: "..."}`: the name stands beside its value.
  const title = record["name"] ?? record["key"];
  if (typeof title === "string" && ["string", "number"].includes(typeof record["value"])) into.push(`${title}: ${String(record["value"])}`);
  // `{command: "curl", args: ["-u", "me:..."]}`, read as the command line it is.
  if (typeof record["command"] === "string" && Array.isArray(record["args"])) into.push(commandLine([record["command"], ...record["args"]]));
  // An option of a question is shown as `id: label - description`.
  if (typeof record["id"] === "string" && typeof record["label"] === "string") into.push(`${record["id"]}: ${record["label"]}`);
}

/** Whether a surface that shows `request` would mask any of its texts. */
export function wouldBeMasked(request: AssistantRequest): boolean {
  const masked = requestMask(request.project);
  return requestTexts(request).some((text) => masked(text) !== text);
}

/** Every text a surface may show of `request`, as it is shown: its strings, and its arguments as a card writes them. */
export function requestTexts(request: AssistantRequest): string[] {
  // The registry id is keryx's own UUID, not the session's text: its digit runs must not read as a phone number.
  const { registryId: _registryId, args, ...rest } = request;
  const texts: string[] = [];
  for (const value of Object.values(rest)) textsIn(value, undefined, texts);
  textsIn(args, undefined, texts);
  const { main, rest: others } = readableArgs(args);
  if (typeof args === "object" || parsedJson(String(args ?? "")) !== undefined) texts.push(main, others);
  return [...new Set(texts)].filter((text) => text !== "");
}
