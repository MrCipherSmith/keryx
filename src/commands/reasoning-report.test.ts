// Flow 550 (ADR-0001 P3, AC7): the `/reasoning` lines every host prints. What is sent
// comes from the provider; the model's own default from one profile load per command.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadModelCapabilityProfile } from "../harness/routing/model-capability-resolve";
import { setModelCapabilityField } from "../harness/routing/model-profile";
import type { ReasoningEffortSupport } from "../harness/routing/reasoning-effort-support";
import type { ReasoningEffortLevel } from "../lib/reasoning-effort";
import { formatReasoningEffortSupport, reasoningCommandModelOf, reasoningCommandReport } from "./reasoning-report";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "keryx-reasoning-report-"));
  dirs.push(dir);
  return dir;
};

/** A provider that answers `reasoningEffortSent` from a table and counts the questions. */
function answering(answers: Partial<Record<ReasoningEffortLevel, ReasoningEffortSupport>>): {
  reasoningEffortSent: (modelId: string, level: ReasoningEffortLevel) => ReasoningEffortSupport;
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    reasoningEffortSent: (modelId, level) => {
      asked.push(`${modelId}:${level}`);
      return answers[level] ?? { kind: "not-sent", reason: "no-wire" };
    },
  };
}

describe("formatReasoningEffortSupport", () => {
  test("a clamped level names the ask and the accepted levels", () => {
    expect(formatReasoningEffortSupport("deepseek/deepseek-v4-pro", "medium", { kind: "sent", level: "high", clampedFrom: "medium", accepted: ["low", "high", "max"] })).toBe(
      "deepseek/deepseek-v4-pro gets high (asked medium; accepts low, high, max)",
    );
  });

  test("an accepted level is just reported", () => {
    expect(formatReasoningEffortSupport("anthropic/claude-opus-4-7", "high", { kind: "sent", level: "high" })).toBe("anthropic/claude-opus-4-7 gets high");
  });

  test("each reason a level is not sent reads on its own", () => {
    const line = (reason: "off" | "no-levels" | "no-wire" | "reserved-path") => formatReasoningEffortSupport("p/m", "high", { kind: "not-sent", reason });
    expect(line("off")).toBe("p/m: no effort is sent — reasoning effort is off");
    expect(line("no-levels")).toBe("p/m: no effort is sent — keryx knows no effort levels for this model");
    expect(line("no-wire")).toBe("p/m: no effort is sent — keryx knows no effort field for this model on its API");
    expect(line("reserved-path")).toBe("p/m: no effort is sent — the model's effort field names a request field keryx never lets a profile write");
  });

  test("a requestParams override says /reasoning does not change what is sent", () => {
    expect(formatReasoningEffortSupport("my-gw/m", "low", { kind: "overridden", key: "reasoning_effort" })).toBe(
      "my-gw/m: the provider's reasoning.requestParams sets reasoning_effort on every request, so /reasoning does not change what is sent",
    );
  });
});

describe("reasoningCommandReport", () => {
  test("the support line is the provider's own answer, for the model the session runs", () => {
    const provider = answering({ medium: { kind: "sent", level: "high", clampedFrom: "medium" } });
    const report = reasoningCommandReport(reasoningCommandModelOf({ provider, providerId: "deepseek", modelId: "deepseek-v4-pro", modelProfileDir: tempDir() }));
    expect(report.supportLine("medium")).toBe("deepseek/deepseek-v4-pro gets high (asked medium)");
    expect(provider.asked).toEqual(["deepseek-v4-pro:medium"]);
  });

  test("a provider that cannot say gives no line; no model gives nothing at all", () => {
    expect(reasoningCommandReport(reasoningCommandModelOf({ provider: {}, providerId: "p", modelId: "m", modelProfileDir: tempDir() })).supportLine("high")).toBeUndefined();
    const none = reasoningCommandReport(reasoningCommandModelOf({ providerId: "p" }));
    expect(none.supportLine("high")).toBeUndefined();
    expect(none.ownDefault()).toBeUndefined();
    expect(none.setLines("high", { saved: true })).toEqual([]);
  });

  test("the model's own default comes from the dir the loop reads, loaded once per command (review performance F-001)", async () => {
    const dir = tempDir();
    await setModelCapabilityField("anthropic", "claude-opus-4-7", { path: "reasoning.defaultEffort", value: "low" }, dir);
    let loads = 0;
    const counting: typeof loadModelCapabilityProfile = (...args) => {
      loads += 1;
      return loadModelCapabilityProfile(...args);
    };
    const provider = answering({ high: { kind: "sent", level: "high" } });
    const report = reasoningCommandReport(reasoningCommandModelOf({ provider, providerId: "anthropic", modelId: "claude-opus-4-7", modelProfileDir: dir }), counting);
    expect(report.ownDefault()).toBe("low");
    expect(report.supportLine("low")).toBe("anthropic/claude-opus-4-7: no effort is sent — keryx knows no effort field for this model on its API");
    expect(report.setLines("high", { saved: true })).toEqual([
      "anthropic/claude-opus-4-7 gets high",
      "saved as the global default; after a restart this model's own default (low) applies",
    ]);
    expect(loads).toBe(1);
  });

  test("a level not saved globally (ACP) never mentions the global default, and loads no profile", () => {
    let loads = 0;
    const counting: typeof loadModelCapabilityProfile = (...args) => {
      loads += 1;
      return loadModelCapabilityProfile(...args);
    };
    const report = reasoningCommandReport(reasoningCommandModelOf({ provider: answering({}), providerId: "p", modelId: "m", modelProfileDir: tempDir() }), counting);
    expect(report.setLines("high", { saved: false })).toEqual(["p/m: no effort is sent — keryx knows no effort field for this model on its API"]);
    expect(loads).toBe(0);
  });

  test("a model with no default of its own has none: `unknown` never poses as a level (mutant M-REP-3)", () => {
    const report = reasoningCommandReport(reasoningCommandModelOf({ provider: answering({ high: { kind: "sent", level: "high" } }), providerId: "acme", modelId: "no-default", modelProfileDir: tempDir() }));
    expect(report.ownDefault()).toBeUndefined();
    expect(report.setLines("high", { saved: true })).toEqual(["acme/no-default gets high"]);
  });

  test("a profile that cannot be loaded gives no default rather than failing the command (mutant M-REP-1)", () => {
    const failing: typeof loadModelCapabilityProfile = () => {
      throw new Error("model-profiles.json unreadable");
    };
    const report = reasoningCommandReport(reasoningCommandModelOf({ provider: answering({ high: { kind: "sent", level: "high" } }), providerId: "acme", modelId: "m", modelProfileDir: tempDir() }), failing);
    expect(report.ownDefault()).toBeUndefined();
    expect(report.setLines("high", { saved: true })).toEqual(["acme/m gets high"]);
  });
});
