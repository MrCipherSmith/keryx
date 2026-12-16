// The dev bridge's Settings → Assistant limits (review F-178): every rights document `rights set` takes can be read
// back by `rights show --json`, and an answer cut at the read limit is refused instead of reaching JSON.parse.
import { expect, test } from "bun:test";
import { MAX_RIGHTS_BYTES, MAX_SETTINGS_OUTPUT_BYTES, rightsTooLarge, settingsOutput } from "../../dev/assistantSettingsLimits";

/** The largest pretty-printed rights document (as rightsDocument writes it) of project overrides within `maxBytes`. */
function rightsDocumentWithin(maxBytes: number): string {
  const projects: Record<string, Record<string, string>> = {};
  let fits = "";
  for (let i = 0; ; i += 1) {
    projects[`/work/project-${i}`] = { "project-write": "never", "read-only-tool": "suggest-only" };
    if (i % 20 !== 19) continue;
    const text = JSON.stringify({ version: 1, default: "suggest-only", classes: {}, projects }, null, 2);
    if (text.length > maxBytes) return fits;
    fits = text;
  }
}

test("F-178: the largest rights document the bridge writes is read back whole by rights show", () => {
  const document = rightsDocumentWithin(MAX_RIGHTS_BYTES);
  expect(document.length).toBeGreaterThan(MAX_RIGHTS_BYTES - 4096);
  expect(rightsTooLarge(document)).toBe(false);
  // `rights show --json` nests the document one level deeper and adds the path, the revision and the floor classes.
  const shown = JSON.stringify({
    schemaVersion: 1, outcome: "ok", path: "/data/assistant/rights.json", source: "file", revision: 9, rightsVersion: 7,
    floorClasses: ["publish", "destructive"], rights: JSON.parse(document) as unknown,
  }, null, 2);
  expect(new TextEncoder().encode(shown).length).toBeGreaterThan(MAX_RIGHTS_BYTES);
  const kept = settingsOutput("assistant rights show", shown, "");
  expect(kept.stdout).toBe(shown);
  expect(() => JSON.parse(kept.stdout) as unknown).not.toThrow();
});

test("F-178: the write limit counts bytes and the read limit is at least the write limit", () => {
  expect(MAX_SETTINGS_OUTPUT_BYTES >= MAX_RIGHTS_BYTES).toBe(true);
  expect(rightsTooLarge("a".repeat(MAX_RIGHTS_BYTES))).toBe(false);
  expect(rightsTooLarge("a".repeat(MAX_RIGHTS_BYTES + 1))).toBe(true);
  // Two bytes per character in UTF-8: half the characters already reach the limit.
  expect(rightsTooLarge("é".repeat(MAX_RIGHTS_BYTES / 2 + 1))).toBe(true);
});

test("F-178: an answer longer than the read limit is refused as cut, and stderr is capped", () => {
  expect(() => settingsOutput("assistant rights show", "a".repeat(MAX_SETTINGS_OUTPUT_BYTES + 1), "")).toThrow(/more than .* KiB/);
  const kept = settingsOutput("assistant config set", "saved", "e".repeat(MAX_SETTINGS_OUTPUT_BYTES + 10));
  expect(kept.stdout).toBe("saved");
  expect(kept.stderr.length).toBe(MAX_SETTINGS_OUTPUT_BYTES);
});
