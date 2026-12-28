// What a shell command an approval shows would delete or download, in plain words. A reading aid next to the full
// command, never a safety verdict: a command this file does not recognise gets no line, not a "looks safe".

import { commandWord, splitWords, stripAssignments, stripHeredocBodies, structuralCommands, withoutRedirections } from "../../../../src/lib/shell-syntax";

export interface CommandEffect {
  kind: "delete" | "network";
  text: string;
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const INTERPRETERS = new Set([...SHELLS, "python", "python3", "node", "bun", "deno", "ruby", "perl"]);
/** Commands that run the command named after them. */
const WRAPPERS = new Set(["sudo", "doas", "env", "command", "exec", "nohup", "time", "nice", "builtin", "xargs"]);
/** Wrapper options that take a separate value. */
const WRAPPER_VALUE = /^-[ugnIPLsdE]$/;
const LOCAL_HOST = /^(?:localhost|.*\.localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)$/;
const MAX_NESTING = 4;
const MAX_NAMED = 3;

/** The words of the command a wrapper (`sudo -u x rm …`, `FOO=1 env rm …`) ends up running. */
function peel(words: readonly string[]): string[] {
  let rest = stripAssignments(words);
  while (WRAPPERS.has(commandWord(rest))) {
    let i = 1;
    while (i < rest.length && rest[i]!.startsWith("-")) i += WRAPPER_VALUE.test(rest[i]!) ? 2 : 1;
    rest = stripAssignments(rest.slice(i));
  }
  return rest;
}

/** Every simple command, those inside `sh -c "…"` included. */
function simpleCommands(command: string, nesting = 0): string[][] {
  if (nesting >= MAX_NESTING) return [];
  return structuralCommands(stripHeredocBodies(command)).flatMap((raw) => {
    const words = peel(splitWords(withoutRedirections(raw)));
    if (!SHELLS.has(commandWord(words))) return [words];
    const flag = words.findIndex((w, i) => i > 0 && /^-[a-z]*c$/.test(w));
    const script = flag < 0 ? undefined : words[flag + 1];
    return script === undefined ? [words] : [words, ...simpleCommands(script.replace(/\\(["$`\\])/g, "$1"), nesting + 1)];
  });
}

/** Up to three names, then how many more there are. */
function names(list: readonly string[]): string {
  const unique = [...new Set(list)];
  if (unique.length > MAX_NAMED) return `${unique.slice(0, MAX_NAMED).join(", ")} and ${unique.length - MAX_NAMED} more`;
  return unique.length > 1 ? `${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}` : unique[0] ?? "";
}

function removal(words: readonly string[]): { targets: string[]; recursive: boolean } {
  const end = words.indexOf("--");
  const isOption = (w: string, i: number) => w.startsWith("-") && w !== "-" && (end < 0 || i < end);
  const args = words.map((w, i) => ({ w, option: i === end || isOption(w, i) })).slice(1);
  return {
    targets: args.filter((a) => !a.option).map((a) => a.w),
    recursive: args.some((a) => a.option && (a.w === "--recursive" || /^-[a-zA-Z]*[rR]/.test(a.w))),
  };
}

/** `curl` and `wget` options that send something out. `-d@file`, `-Ffile=@x` and `--data-raw=…` are attached forms. */
const SENDS = /^(?:-[dFT]|--(?:data|form|upload-file|json|post-data|post-file)\b)/;

/** The hosts a `curl` or `wget` reaches; null for one that cannot be named, nothing for this computer. */
function hosts(words: readonly string[]): Array<string | null> {
  const urls = words.slice(1).filter((w) => /^(?:https?|ftps?):\/\//i.test(w));
  if (urls.length === 0) return words.length > 1 && !words.slice(1).every((w) => /^(?:-V|--version|-h|--help)$/.test(w)) ? [null] : [];
  return urls.flatMap((url) => {
    // The host is filled in when the command runs, so it cannot be named here.
    if (/^[a-z]+:\/\/[^/?#]*[$`{]/i.test(url)) return [null];
    try {
      const host = new URL(url).hostname;
      return LOCAL_HOST.test(host) ? [] : [host];
    } catch {
      return [null];
    }
  });
}

/** Unnamed hosts are said too: naming only the known ones would read as the whole list. */
function addresses(reached: ReadonlyArray<string | null>): string {
  const known = reached.filter((h): h is string => h !== null);
  return known.length === 0 ? "the network" : names(known) + (known.length < reached.length ? " and another address" : "");
}

/** What `command` would delete and download, as sentences; empty when it shows neither. */
export function commandEffects(command: string): CommandEffect[] {
  const commands = simpleCommands(command);
  const whole: string[] = [];
  const files: string[] = [];
  const got: Array<string | null> = [];
  const sent: Array<string | null> = [];
  for (const words of commands) {
    const name = commandWord(words);
    if (name === "rm") {
      const { targets, recursive } = removal(words);
      (recursive ? whole : files).push(...targets);
    } else if (name === "curl" || name === "wget") (words.some((w) => SENDS.test(w)) ? sent : got).push(...hosts(words));
  }
  const out: CommandEffect[] = [];
  if (whole.length > 0) out.push({ kind: "delete", text: `Deletes ${names(whole)} with everything inside.` });
  if (files.length > 0) out.push({ kind: "delete", text: `Deletes ${names(files)}.` });
  if (sent.length > 0) out.push({ kind: "network", text: `Sends data to ${addresses(sent)}.` });
  if (got.length > 0) {
    const piped = /\|\s*(?:(?:sudo|env|exec)\s+(?:-\S+\s+)*)?(?:\S*\/)?([a-z0-9]+)/gi;
    const runs = [...command.matchAll(piped)].some((m) => INTERPRETERS.has(m[1]!.toLowerCase()));
    out.push({ kind: "network", text: `Downloads from ${addresses(got)}${runs ? " and may run what it gets" : ""}.` });
  }
  return out;
}
