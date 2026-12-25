/** The text output and the help of `keryx skills overlay`. */
import { terminalSafeLines } from "../lib/terminal-safe";
import { maskUserInfo } from "../lib/url-credentials";
import type { OverlayResult } from "./overlay-types";

export function renderOverlayResult(result: OverlayResult): string {
  const heading = `# skills overlay ${result.command}${result.dryRun ? " (dry run)" : ""}`;
  const from = [
    `Source: ${maskUserInfo(result.source)}`,
    result.path === undefined ? "" : `path ${result.path}`,
    result.ref === undefined ? "" : `ref ${result.ref}`,
    result.commit === undefined ? "" : `commit ${result.commit}`,
  ].filter(Boolean);
  const rows = [
    ...result.packages.map((row) => ({ label: `${row.module}/${row.name}`, ...row })),
    ...result.rules.map((row) => ({ label: `rule ${row.ref}`, ...row })),
  ];
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1);
  const lines = [heading, "", from.join(", "), "", [...counts].map(([status, count]) => `${status}: ${count}`).join(" · "), ""];
  lines.push(...rows.map((row) => `- ${row.status} \`${row.label}\`${row.reason === undefined ? "" : ` — ${row.reason}`}`));
  if (result.skipped.length > 0) {
    lines.push("", "## Not read from the source", "", ...result.skipped.map((row) => `- ${row.path} — ${row.reason}`));
  }
  if (result.outcome === "refused") {
    lines.push("", "A refused package or rule was not written; what was installed before is left as it was.");
  }
  // Names, reasons and paths come from the source; `--json` prints them as they are.
  return `${terminalSafeLines(lines)}\n`;
}

export function printSkillsOverlayHelp(): void {
  console.log(`keryx skills overlay

Install a team's whole overlay of project skills and rules with one command, and
bring it up to date later without losing local edits.

Usage:
  keryx skills overlay install --from <dir|git-url> [--ref <ref>] [--path <dir>]
                      [--dry-run] [--force] [--allow-flagged] [--json]
  keryx skills overlay update [--from <dir|git-url>] [--ref <ref>] [--path <dir>]
                      [--dry-run] [--force] [--allow-flagged] [--json]

Source layouts, the first with a package or rule that can be read:
  project-skills/<module>/<name>/ and rules/project/, at the root or under
  .metaproject/; or skills/<name>/ with rules/ beside it, the module taken from
  the SKILL.md category as \`keryx skills import\` takes it (without one, a
  review-* or code-* name is module review; any other stops the whole run).
Every file of a package is copied; of rules/, only *.md and *.mdc. A symlink, a
non-UTF-8 file and one that cannot be read are listed as not read; what was
installed from one before stays (\`skipped\`). A package marked deprecated is
skipped, and counts as dropped if the overlay installed it before. Scripts are
installed without their executable bit.
A rule named like one keryx moved out of core/ is installed at its new name:
git-rules.mdc under core/ as process/git-rules.mdc. A source with both is refused there.
The layout is recorded. Later runs read only that one and list what another
holds as not read; only \`update --path\` chooses the layout again. When all
installed skills or all installed rules left that layout and another has some, or
one of them is in another under the same name, a run that would remove any of
them stops with exit 2, removes nothing and prints the command to run; those you
edited are kept and do not stop it. rules/project/ is never read as part of the
skills/ layout.

--from:
  a directory, or an https, ssh or file:// repository URL. A repository is
  fetched into a temporary clone with hooks off and removed afterwards; git's
  own credentials and your own SSH command are used, and git never prompts. A
  value that carries a credential, a query or a fragment is refused.
--ref:
  branch, tag or full commit of a repository (default: its head). Refused for a
  directory; to read a local repository at a ref, use file://<absolute path>.
--path:
  a directory inside the source (folder or repository) that holds the overlay;
  \`.\` is the root of the source.

The installed source, commit and file hashes are recorded in
.metaproject/project-skills/overlay.json; commit it with the packages. One
overlay per project: \`update --from\` moves to another source, \`update --path\` to
another directory of the recorded one. \`update\` without options reads the
recorded source, ref, path and layout. \`install\` from the recorded source does
what \`update\` does, removals included, and keeps the recorded ref.

Each package (all its files) and each rule:
  not in the project              installed
  unchanged since installed       replaced when the source changed, removed when
                                  the source dropped it
  edited in the project           kept: \`modified\`, or \`orphaned\` when the source
                                  dropped it
  there, but not from the overlay adopted when identical, else kept: \`local\`
--force replaces \`modified\` and \`local\` ones; it never removes an \`orphaned\` one.
Only recorded files that are unchanged are deleted; --force also deletes an
edited one where the new version needs its place (a file that became a
directory, or the reverse), and an edited rule at its old core/ name.
One edited file keeps its whole package as it is. The header of SKILL.md,
verification.md, files you added and line endings do not count as edits; a source
file that changed only in line endings is still installed. Deleting a whole
package or rule, \`keryx skills remove\` included, gets it installed again by the
next update while the source still has it.

Every file goes through the security gate of \`keryx skills import\`. A finding
that refuses one file withholds its whole package; the others are installed and
the command exits 1 (--allow-flagged overrides a prompt-injection refusal after
you read the file). A package named like a bundled skill is always refused. A
destination that leaves the project through a symlink refuses the whole run.

Exit codes:
  0  done, kept local edits included
  1  something was refused, or the command was used wrongly
  2  keryx could not tell: no .metaproject/, unreadable record, unreadable,
     unreachable, reorganised or empty source, or one with nothing readable. A failed write also exits 2; run it again.
--dry-run writes nothing. Its report exits 0 even with \`would-refuse\` rows; a
run that cannot produce a report exits 1 or 2 as above.
`);
}
