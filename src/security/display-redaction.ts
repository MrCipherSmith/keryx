// Platform-neutral display redaction for the CLI and Desktop.
import type { DetectorMatch } from "./types";
import { detectSecrets } from "./detect/secrets";
import { detectPii } from "./detect/pii";
import { detectExfil } from "./detect/exfil";
import { detectEntropy } from "./detect/entropy";
import { callsInCode, labelledValues } from "./detect/labelled-lines";
import { detectLabelledPasswords } from "./detect/labelled-passwords";
import { detectPasswordArguments } from "./detect/password-arguments";
import { withoutPlainNumbers } from "./detect/plain-numbers";

export function maskFor(match: DetectorMatch): string {
  return `[REDACTED:${match.mask ?? "sensitive"}]`;
}

// Apply fixed-width masks to every redactable span (matches carrying a `mask`).
// Non-redactable categories (prompt-injection, egress) are left in place.
export function applyRedaction(content: string, matches: DetectorMatch[]): string {
  // Single left-to-right pass over the ORIGINAL content. Sequential in-place
  // splicing with original offsets is unsafe here: masks are fixed-width and
  // almost never equal the span width, so after one splice every later original
  // offset is stale — and overlapping different-category spans (e.g. a PII email
  // nested inside a secret env-assignment) are not deduped, which previously
  // leaked raw bytes of the outer span. Advancing the cursor to the max end seen
  // keeps a covered inner/partial span from ever re-emitting original content.
  const redactable = matches
    .filter((m) => m.mask !== undefined)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  let out = "";
  let cursor = 0;
  for (const match of redactable) {
    if (match.end <= cursor) {
      continue; // fully covered by a prior mask
    }
    if (match.start < cursor) {
      // A partial overlap (two rules read one run of digits differently) is masked by the marker already
      // written; the union is hidden without a second marker.
      cursor = match.end;
      continue;
    }
    out += content.slice(cursor, match.start);
    out += maskFor(match);
    cursor = match.end;
  }
  out += content.slice(cursor);
  return out;
}

export function redactDisplayText(text: string, includeEntropy = true): string {
  const matches = displayMatches(text, includeEntropy);
  return matches.length === 0 ? text : applyRedaction(text, matches);
}

/**
 * As {@link redactDisplayText}, for Markdown shown with its line breaks: a secret on the line after its label, in code or
 * in a code block under it, is masked too, and a short password beside or under its label. In a code block the name of a
 * called function stays.
 */
export function redactDisplayLines(text: string, includeEntropy = true): string {
  const matches = displayMatches(text, includeEntropy);
  for (const { line, offset, start } of labelledValues(text)) {
    for (const match of displayMatches(line, includeEntropy)) {
      if (match.category === "secret" && match.start >= offset) matches.push({ ...match, start: match.start - offset + start, end: match.end - offset + start });
    }
  }
  matches.push(...detectLabelledPasswords(text));
  const isCall = callsInCode(text);
  const secrets = matches.filter((match) => match.mask !== "entropy" || !isCall(match.start, match.end));
  return secrets.length === 0 ? text : applyRedaction(text, secrets);
}

/** An address of this machine itself is nobody's personal data. */
const LOOPBACK = /^(?:127(?:\.\d{1,3}){3}|::1|0\.0\.0\.0)$/;

/** `PASSWORD="$(pass show db)"`: the value is what a command prints, not a text. One that prints a text of its own stays masked. */
function isSubstitution(text: string, { policyId, start }: DetectorMatch): boolean {
  if (policyId !== "secrets.env-assignment" && policyId !== "secrets.credential-file-assignment") return false;
  const command = /^\$\([^()\n]{1,200}\)(?=["'\s;&|)]|$)/.exec(text.slice(start, start + 210))?.[0];
  return command !== undefined && !/\b(?:echo|printf|print|base64|xxd|tr|rev)\b|<<</.test(command);
}

function displayMatches(text: string, includeEntropy: boolean): DetectorMatch[] {
  if (text.length === 0) return [];
  return [
    ...detectSecrets(text).filter((match) => !isSubstitution(text, match)),
    ...withoutPlainNumbers(text, detectPii(text).filter((match) => match.policyId !== "pii.ip" || !LOOPBACK.test(match.value))),
    ...detectExfil(text),
    ...detectPasswordArguments(text),
    // F-REG-F3 (flow 355 review round): honours `backends.entropy.enabled`,
    // the same gate `keryx security scan` already applies — see
    // `entropy-gate.ts`'s header for why this is a cache, not a config load.
    ...(includeEntropy ? detectEntropy(text) : []),
  ];
}
