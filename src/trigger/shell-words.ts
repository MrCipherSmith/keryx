// Reads a command line into the words a shell would pass to each program, for the unattended floor
// (`unattended.ts`). Quotes of every kind, escapes, continued lines and redirections are taken out, a
// line break inside a quoted word stays inside that word, and substitutions and heredoc bodies are
// read apart from the words around them. Not a shell: variables, braces and globs stay as written.
//
// Pure: no I/O, no clock, no env.

import { closingBacktick, closingParen } from "../lib/shell-syntax";

export interface ShellCommand {
  words: string[];
  /** Files an output redirection names. */
  writes: string[];
  /** Text fed to the command: heredoc bodies and here-strings. */
  input: string[];
  /** True when a pipe feeds it. */
  pipedIn: boolean;
}

/** `'…'` after `$`: the characters the listed escapes stand for. */
const ANSI_ESCAPE = /\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|[\s\S])/g;
const ANSI_LETTERS: Record<string, string> = { n: "\n", t: "\t", r: "\r", f: "\f", v: "\v", a: "\x07", b: "\b", e: "\x1b", E: "\x1b" };
const REDIRECTION = /^(?:&>>?|<<<|<<-|<<|<>|<&|<|>>|>\||>&|>)/;
const MAX_NESTING = 16;

function ansiDecoded(body: string): string {
  return body.replace(ANSI_ESCAPE, (_whole, code: string) => {
    if (/^[xuU]/.test(code) && code.length > 1) return String.fromCodePoint(Math.min(parseInt(code.slice(1), 16), 0x10ffff));
    if (/^[0-7]+$/.test(code)) return String.fromCodePoint(parseInt(code, 8));
    return ANSI_LETTERS[code] ?? code;
  });
}

/** Every simple command of `text`, those inside substitutions included. */
export function shellCommands(text: string, depth = 0): ShellCommand[] {
  if (depth >= MAX_NESTING) return [];
  const found: ShellCommand[] = [];
  const blank = (pipedIn: boolean): ShellCommand => ({ words: [], writes: [], input: [], pipedIn });
  let command = blank(false);
  let word = "";
  let started = false;
  let redirect: string | undefined;
  const heredocs: { delimiter: string; stripTabs: boolean; command: ShellCommand }[] = [];

  const add = (chars: string): void => {
    word += chars;
    started = true;
  };
  const endWord = (): void => {
    if (!started) return;
    if (redirect === undefined) command.words.push(word);
    else if (redirect === "<<<") command.input.push(word);
    else if (redirect.startsWith("<<")) heredocs.push({ delimiter: word, stripTabs: redirect === "<<-", command });
    else if (redirect.includes(">")) command.writes.push(word);
    redirect = undefined;
    word = "";
    started = false;
  };
  const endCommand = (pipedIn: boolean): void => {
    endWord();
    redirect = undefined;
    if (command.words.length > 0 || command.writes.length > 0 || command.input.length > 0) found.push(command);
    command = blank(pipedIn);
  };
  const substitution = (from: number, backtick: boolean): number => {
    const close = backtick ? closingBacktick(text, from) : closingParen(text, from);
    found.push(...shellCommands(text.slice(from, close), depth + 1));
    add("$_");
    return close;
  };
  // A quote that never closes: the shell has run the lines before it, so what follows is still read.
  const unclosed = (from: number): number => {
    found.push(...shellCommands(text.slice(from), depth + 1));
    return text.length;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === "\\") {
      if (next !== undefined && next !== "\n") add(next);
      i++;
    } else if (ch === "$" && next === "'") {
      let end = i + 2;
      while (end < text.length && text[end] !== "'") end += text[end] === "\\" ? 2 : 1;
      if (end >= text.length) i = unclosed(i + 2);
      else {
        add(ansiDecoded(text.slice(i + 2, end)));
        i = end;
      }
    } else if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) i = unclosed(i + 1);
      else {
        add(text.slice(i + 1, end));
        i = end;
      }
    } else if (ch === '"' || (ch === "$" && next === '"')) {
      const open = ch === "$" ? i + 2 : i + 1;
      add("");
      let j = open;
      for (; j < text.length && text[j] !== '"'; j++) {
        const inner = text[j]!;
        const after = text[j + 1];
        if (inner === "\\" && after !== undefined && '$`"\\\n'.includes(after)) {
          if (after !== "\n") add(after);
          j++;
        } else if (inner === "`") j = substitution(j + 1, true);
        else if (inner === "$" && after === "(") j = substitution(j + 2, false);
        else add(inner);
      }
      i = j >= text.length ? unclosed(open) : j;
    } else if (ch === "`") {
      i = substitution(i + 1, true);
    } else if ((ch === "$" || ch === "<" || ch === ">") && next === "(") {
      i = substitution(i + 2, false);
    } else if (ch === "#" && !started) {
      const end = text.indexOf("\n", i);
      i = (end < 0 ? text.length : end) - 1;
    } else if (ch === "<" || ch === ">" || (ch === "&" && next === ">")) {
      // Digits written against the operator are its file descriptor, not a word.
      if (/^\d+$/.test(word)) {
        word = "";
        started = false;
      }
      endWord();
      redirect = REDIRECTION.exec(text.slice(i))![0];
      i += redirect.length - 1;
    } else if (ch === "\n") {
      endCommand(false);
      for (const heredoc of heredocs.splice(0)) {
        const body: string[] = [];
        while (i < text.length - 1) {
          const end = text.indexOf("\n", i + 1);
          const line = text.slice(i + 1, end < 0 ? text.length : end);
          i = end < 0 ? text.length - 1 : end;
          if ((heredoc.stripTabs ? line.replace(/^\t+/, "") : line) === heredoc.delimiter) break;
          body.push(line);
        }
        heredoc.command.input.push(body.join("\n"));
        if (!found.includes(heredoc.command)) found.push(heredoc.command);
      }
    } else if (ch === "|" && next !== "|") {
      endCommand(true);
      if (next === "&") i++;
    } else if (ch === ";" || ch === "&" || ch === "|" || ch === "(" || ch === ")") {
      endCommand(false);
      if (next === ch && (ch === "&" || ch === "|")) i++;
    } else if (/\s/.test(ch)) {
      endWord();
    } else {
      add(ch);
    }
  }
  endCommand(false);
  return found;
}
