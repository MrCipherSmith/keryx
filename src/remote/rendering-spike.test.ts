// The Bot API 10.3 spike note (flow 395; AC1): docs/requirements/keryx-telegram-rendering/spike.md.
// The note is what the renderer, the fake and the fallback chain were built against, so the test
// holds its numbers equal to the ones in code and keeps bot tokens out of it.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { RICH_LIMITS } from "./rich-types";

const SPIKE = path.join(import.meta.dir, "..", "..", "docs", "requirements", "keryx-telegram-rendering", "spike.md");

interface Fact {
  id: string;
  text: string;
  anchors: string[];
}

function readSpike(): string {
  return readFileSync(SPIKE, "utf8");
}

function facts(): Fact[] {
  const rows: Fact[] = [];
  for (const line of readSpike().split("\n")) {
    const match = /^\| ([VSLAE]\d+) \| (.*) \| ((?:`#[^`]+`(?:, )?)+) \|$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined && match[3] !== undefined) {
      rows.push({ id: match[1], text: match[2], anchors: [...match[3].matchAll(/`(#[^`]+)`/g)].map((m) => m[1] ?? "") });
    }
  }
  return rows;
}

describe("the numbers in the note are the ones in the code", () => {
  const limit = (id: string): string => facts().find((row) => row.id === id)?.text ?? "";

  test("characters, blocks, nesting and table columns", () => {
    expect(limit("L1")).toContain(`**${RICH_LIMITS.characters}**`);
    expect(limit("L2")).toContain(`**${RICH_LIMITS.blocks}**`);
    expect(limit("L3")).toContain(`**${RICH_LIMITS.nesting}**`);
    expect(limit("L4")).toContain(`**${RICH_LIMITS.tableColumns}**`);
  });

  test("the values are the documented 32768, 500, 16 and 20", () => {
    expect([RICH_LIMITS.characters, RICH_LIMITS.blocks, RICH_LIMITS.nesting, RICH_LIMITS.tableColumns]).toEqual([32768, 500, 16, 20]);
  });

  test("the ordinary text limit stays 4096 beside them", () => {
    expect(limit("L6")).toContain("4096");
  });
});

describe("the live probe", () => {
  test("it never contains something shaped like a bot token", () => {
    expect(readSpike()).not.toMatch(/\b\d{6,}:[A-Za-z0-9_-]{30,}\b/);
  });
});
