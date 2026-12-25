import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { embeddedReportSlots, projectReportSlots, projectReviewOverlay, publicProjectReport, retainProjectReportOverlay, type ReviewOverlay } from "./report-overlay";

const vantage: ReviewOverlay = { kind: "slots", id: "vantage-review", source: "", names: ["verified-clean", "how-run"],
  requiresApproval: true, rereadDiscussion: true };

test("Vantage report ingest keeps check evidence and renders every mandatory check", () => {
  const evidence = "- **Testing gate** — Existing integration test covers the behavior.\n- Live run — Not run: static review only.";
  const slots = { overlay: "vantage-review", slots: { "verified-clean": evidence, "how-run": "The project reviewer inspected the diff." } };
  const input = ["# Review", "", "Evidence level: static only", "", "<!-- slot:verified-clean -->", "",
    "```keryx:report-slots", JSON.stringify(slots), "```"].join("\n");
  const saved = retainProjectReportOverlay(vantage, input);
  expect(retainProjectReportOverlay(vantage, saved)).toBe(saved);
  const stored = JSON.parse(embeddedReportSlots(saved)!);
  expect(stored.slots["verified-clean"].split("\n").filter((line: string) => line.startsWith("- "))).toHaveLength(9);
  expect(stored.slots["verified-clean"]).toContain("Testing gate — Existing integration test covers the behavior.");
  expect(stored.slots["verified-clean"]).toContain("Live run — Not run: static review only.");
  expect(stored.slots["verified-clean"]).toContain("Owner intent — Not verified in this round.");
  expect(projectReportSlots(vantage, saved, 1, "changes", true)["verified-clean"]).toBe(stored.slots["verified-clean"]);
  const body = publicProjectReport(saved);
  expect(body).toContain("### Vantage mandatory checks");
  expect(body).toContain(slots.slots["how-run"]);
  expect(body).not.toContain("keryx:report-slots");
});

test("a rule the overlay requires is found at its old name and at the one keryx moved it to", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "keryx-report-overlay-"));
  const put = async (relative: string, text: string): Promise<void> => {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), text);
  };
  try {
    await put(".metaproject/skills/gdskills/review/review-orchestrator/templates/review-report.md", "<!-- slot:how-run -->\n");
    await put(".metaproject/project-skills/orchestration/house-review/templates/report-overlay.md",
      "```yaml\nextends: review-orchestrator\noverlay: house-review\nslots: [how-run]\nrequires_rules: [core/git-rules.mdc]\n```\n\n## slot: how-run\n");
    expect((await projectReviewOverlay(root)).overlayWarning).toContain("missing a required project rule");
    for (const at of ["process", "core"]) {
      await put(`.metaproject/rules/project/${at}/git-rules.mdc`, "house\n");
      expect((await projectReviewOverlay(root)).overlay).toMatchObject({ kind: "slots", id: "house-review" });
      await rm(path.join(root, ".metaproject/rules/project"), { recursive: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
