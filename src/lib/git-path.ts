// Paths as `git diff` prints them. Git puts a name that holds a quote, a backslash, a control character or (with
// `core.quotePath`, on by default) any byte outside ASCII in double quotes with C escapes: `"b/src/\303\251.ts"`. Read
// verbatim, such a path names no file.

const ESCAPES: Readonly<Record<string, number>> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, "\\": 92 };

/** The path a printed git name stands for: a C-quoted name decoded, any other returned as it is. */
export function unquoteGitPath(name: string): string {
  if (name.length < 2 || !name.startsWith('"') || !name.endsWith('"')) return name;
  const bytes: number[] = [];
  for (const match of name.slice(1, -1).matchAll(/\\([0-7]{3})|\\(.)|[^\\]+/gsu)) {
    const [part, octal, letter] = match;
    if (octal !== undefined) bytes.push(Number.parseInt(octal, 8));
    else if (letter === undefined) bytes.push(...new TextEncoder().encode(part));
    else {
      const byte = ESCAPES[letter];
      if (byte === undefined) return name;
      bytes.push(byte);
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** The path of a `---`/`+++` header (what follows the marker), without its `a/` or `b/` prefix; `/dev/null` as it is. */
export function diffHeaderPath(value: string): string {
  return unquoteGitPath(value.replace(/[\t\r].*$/s, "").trim()).replace(/^[ab]\//, "");
}

/**
 * The new-side path of a `diff --git` line. Names with a space are not quoted there, so the line is ambiguous: it is cut
 * where both sides name one file, which holds for every change but a rename (whose own `rename to` line names it).
 */
export function diffGitPath(line: string): string {
  const rest = line.replace(/^diff --git /, "").trimEnd();
  const quoted = /"(?:[^"\\]|\\.)*"$/.exec(rest);
  if (quoted !== null) return diffHeaderPath(quoted[0]);
  const middle = (rest.length - 1) / 2;
  const [before, after] = [rest.slice(0, middle), rest.slice(middle + 1)];
  if (rest[middle] === " " && before.replace(/^a\//, "") === after.replace(/^b\//, "")) return diffHeaderPath(after);
  return diffHeaderPath(rest.slice(rest.lastIndexOf(" ") + 1));
}
