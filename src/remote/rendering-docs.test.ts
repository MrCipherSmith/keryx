// The documentation of Telegram rendering (flow 395; AC10): the guide and the README remote section
// describe the four modes, and the anchors that README and the CLI reference link to exist. `mkdocs build --strict`
// is run by CI; this test holds the content and the links it would check.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { RENDER_MODES } from "./rendering-mode";

const ROOT = path.join(import.meta.dir, "..", "..");
const read = (file: string): string => readFileSync(path.join(ROOT, file), "utf8");

const GUIDE = "docs/docs/guides/drive-keryx-remotely.md";
const ANCHOR = "how-replies-look-in-telegram";

function guideSection(): string {
  const text = read(GUIDE);
  const start = text.indexOf("### How replies look in Telegram");
  expect(start).toBeGreaterThanOrEqual(0);
  const next = text.indexOf("\n### ", start + 1);
  return text.slice(start, next === -1 ? undefined : next);
}

function readmeRemote(): string {
  const text = read("README.md");
  const start = text.indexOf("### Remote control from Telegram");
  expect(start).toBeGreaterThanOrEqual(0);
  return text.slice(start, text.indexOf("\n## ", start));
}

describe("the guide section", () => {
  test("the heading the README and the CLI reference link to exists", () => {
    expect(guideSection()).toContain("### How replies look in Telegram");
    expect(readmeRemote()).toContain(`drive-keryx-remotely.md#${ANCHOR}`);
    expect(read("docs/docs/cli-reference.md")).toContain(`drive-keryx-remotely.md#${ANCHOR}`);
    expect(read(GUIDE)).toContain(`(#${ANCHOR})`);
  });

  test("it names every mode and the default, and where it is set", () => {
    const text = guideSection();
    for (const mode of RENDER_MODES) {
      expect(text).toContain(`\`${mode}\``);
    }
    expect(text).toContain("`auto`");
    expect(text).toContain("default");
    expect(text).toContain("remote/config.json");
    expect(text).toContain("/settings");
  });
});

describe("the README remote section", () => {
  test("it names the setting, the modes, the fallback and the sample command", () => {
    const text = readmeRemote().replace(/\s+/g, " ");
    expect(text).toContain("`remote.rendering`");
    for (const mode of RENDER_MODES) {
      expect(text).toContain(mode);
    }
    expect(text).toContain("table");
    expect(text).toContain("nested lists");
    expect(text).toContain("falls back");
    expect(text).toContain("never dropped");
    expect(text).toContain("keryx remote format-sample");
    expect(text).toContain("/settings");
    expect(text).toContain("/channels");
  });
});

describe("the other docs that list commands", () => {
  test("the by-task page and the CLI reference list `keryx remote`", () => {
    expect(read("docs/docs/commands-by-task.md")).toContain("keryx remote");
    expect(read("docs/docs/cli-reference.md")).toContain("## remote");
  });
});
