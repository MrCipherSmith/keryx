/** The text output and the help of `keryx skills overlay`. */
import type { OverlayResult } from "./overlay";

export function renderOverlayResult(result: OverlayResult): string {
  const heading = `# skills overlay ${result.command}${result.dryRun ? " (dry run)" : ""}`;
  const from = [
    `Source: ${result.source}`,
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
  return `${lines.join("\n")}\n`;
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

Source layouts, the first that holds anything:
  project-skills/<module>/<name>/ and rules/project/, at the root or under
  .metaproject/; or skills/<name>/ with rules/ beside it, the module taken from
  the SKILL.md category as \`keryx skills import\` takes it.

--from:
  a directory, or an https, ssh or file:// repository URL. A repository is
  fetched into a temporary clone with hooks off and removed afterwards; git's
  own credentials are used. A URL that carries a credential is refused.
--ref:
  branch, tag or full commit of a repository (default: its head).
--path:
  a directory inside the source that holds the overlay.

The installed source, commit and file hashes are recorded in
.metaproject/project-skills/overlay.json; commit it with the packages. One
overlay per project: \`update --from\` moves to another source. \`update\` without
options reads the recorded source, ref and path.

Each package (all its files) and each rule:
  not in the project              installed
  unchanged since installed       replaced when the source changed, removed when
                                  the source dropped it
  edited in the project           kept: \`modified\`, or \`orphaned\` when the source
                                  dropped it
  there, but not from the overlay adopted when identical, else kept: \`local\`
--force replaces \`modified\` and \`local\` ones; it never removes an \`orphaned\` one.
Only recorded files that are unchanged are ever deleted.

Every file goes through the security gate of \`keryx skills import\`. A finding
that refuses one file withholds its whole package; the others are installed and
the command exits 1 (--allow-flagged overrides a prompt-injection refusal after
you read the file). A package named like a bundled skill is always refused. A
destination that leaves the project through a symlink refuses the whole run.

Exit codes: 0 done (kept local edits included), 1 something was refused,
2 keryx could not tell (unreadable record or source); nothing was written then.
--dry-run writes nothing and exits 0.
`);
}
