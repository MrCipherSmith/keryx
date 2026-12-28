// A unified patch split by file, for a view that colours it. Nothing is dropped silently: a line that is not a header
// already told by the file name stays in the output as it was written.

import { diffLines, diffStats, looksLikeUnifiedDiff, type DiffLine } from "../components/unifiedDiff";

export interface PatchFile {
  /** The file the patch changes, or "old → new" for a rename. */
  path: string;
  change: "changed" | "new" | "deleted";
  added: number;
  removed: number;
  /** Hunk headers and lines; `+`, `-` and the leading space are still in `text`. */
  lines: DiffLine[];
}

/** `a/src/x.ts\t2026…` as `src/x.ts`; null for `/dev/null`. */
function headerPath(line: string, prefix: "a/" | "b/"): string | null {
  const path = line.slice(4).split("\t")[0]!.trim();
  if (path === "/dev/null") return null;
  return path.startsWith(prefix) ? path.slice(2) : path;
}

/** The files of a patch with `--- `/`+++ ` headers; null for any other text, which is then shown raw. */
export function patchFiles(text: string): PatchFile[] | null {
  if (!looksLikeUnifiedDiff(text)) return null;
  const files: PatchFile[] = [];
  let before: DiffLine[] = [];
  const lines = diffLines(text);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const next = lines[i + 1];
    if (line.kind === "meta" && line.text.startsWith("--- ") && next?.kind === "meta" && next.text.startsWith("+++ ")) {
      const from = headerPath(line.text, "a/");
      const to = headerPath(next.text, "b/");
      if (from === null && to === null) return null;
      files.push({
        path: from !== null && to !== null && from !== to ? `${from} → ${to}` : (to ?? from)!,
        change: from === null ? "new" : to === null ? "deleted" : "changed",
        added: 0,
        removed: 0,
        lines: before,
      });
      before = [];
      i += 1;
      continue;
    }
    // `diff --git` and `index` lines repeat the names below them.
    if (line.kind === "meta" && /^(?:diff --git |index )/.test(line.text)) continue;
    // Any other header line belongs to the file it introduces: the next one, unless it closes a hunk.
    const file = files[files.length - 1];
    if (line.kind === "meta" && !line.text.startsWith("\\")) before.push(line);
    else if (file) file.lines.push(line);
    else before.push(line);
  }
  const last = files[files.length - 1];
  if (!last) return null;
  last.lines.push(...before);
  for (const file of files) Object.assign(file, diffStats(file.lines));
  return files;
}
