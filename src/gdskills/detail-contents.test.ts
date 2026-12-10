// A `SKILL.detail.md` is read a section at a time: `SKILL.md` names the section and
// the agent opens that part. A reader that sees only the top of a long file has to
// learn there what the file holds, so a detail document past 100 lines opens with a
// `## Contents` list naming every `##` section it carries.

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SKILLS = path.join(import.meta.dir, "bundled", "skills");
const CONTENTS_REQUIRED_PAST_LINES = 100;
const CONTENTS_WITHIN_FIRST_LINES = 15;

function detailDocuments(): string[] {
  const found: string[] = [];
  for (const category of readdirSync(SKILLS, { withFileTypes: true })) {
    if (!category.isDirectory()) continue;
    for (const skill of readdirSync(path.join(SKILLS, category.name), { withFileTypes: true })) {
      const file = path.join(SKILLS, category.name, skill.name, "SKILL.detail.md");
      if (skill.isDirectory() && existsSync(file)) found.push(file);
    }
  }
  return found;
}

/** `##` headings outside fenced blocks, in order. */
function sections(lines: string[]): string[] {
  const headings: string[] = [];
  let fenced = false;
  for (const line of lines) {
    if (line.startsWith("```")) fenced = !fenced;
    else if (!fenced && line.startsWith("## ")) headings.push(line.slice(3));
  }
  return headings;
}

describe("a long SKILL.detail.md opens with its contents", () => {
  const documents = detailDocuments();

  test("the sweep finds the detail documents that ship", () => {
    expect(documents.length).toBeGreaterThan(0);
  });

  for (const file of documents) {
    const lines = readFileSync(file, "utf8").split("\n");
    if (lines.length <= CONTENTS_REQUIRED_PAST_LINES) continue;
    const label = path.relative(SKILLS, file);

    test(`${label}: Contents comes first and lists every section`, () => {
      const at = lines.indexOf("## Contents");
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(CONTENTS_WITHIN_FIRST_LINES);

      const end = lines.findIndex((line, index) => index > at && line.startsWith("## "));
      const listed = new Set(
        lines
          .slice(at + 1, end)
          .filter((line) => line.startsWith("- "))
          .map((line) => line.slice(2)),
      );
      const missing = sections(lines).filter((heading) => heading !== "Contents" && !listed.has(heading));
      expect(missing).toEqual([]);
    });
  }
});
