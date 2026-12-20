// Flow 550 (ADR-0001 P3), review round 2: `ProviderPort.reasoningEffortSent` is optional,
// so a decorator that builds a fresh `{ describe, stream }` object drops it and `/reasoning`
// falls silent for a provider that can say. Each decorator on a path to a host must
// forward it, and must not invent one for an inner provider that has none.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardUsage } from "../../commands/trigger-dispatch";
import { observeReviewProvider } from "../../commands/shell-events";
import { guardReviewRequests } from "../../review/request-budget";
import { boundedProbeProvider } from "../probe/native-turn";
import { withReasoningEffortSentOf } from "./forward-reasoning-effort";
import type { ReasoningEffortSupport } from "../routing/reasoning-effort-support";
import type { ProviderPort } from "./types";

const ANSWER: ReasoningEffortSupport = { kind: "sent", level: "high", clampedFrom: "max", accepted: ["low", "high"] };

function inner(report: boolean): { port: ProviderPort; asked: [string, string][] } {
  const asked: [string, string][] = [];
  const port: ProviderPort = {
    describe: () => ({ providerId: "p", providerRevision: "r", models: [] }) as unknown as ReturnType<ProviderPort["describe"]>,
    async *stream() {
      return;
    },
    ...(report
      ? {
          reasoningEffortSent(modelId: string, requested: string) {
            asked.push([modelId, requested]);
            return ANSWER;
          },
        }
      : {}),
  };
  return { port, asked };
}

const decorators: { name: string; wrap: (port: ProviderPort, dir: string) => ProviderPort }[] = [
  { name: "withReasoningEffortSentOf", wrap: (port) => withReasoningEffortSentOf(port, { describe: () => port.describe(), stream: (r, o) => port.stream(r, o) }) },
  { name: "guardReviewRequests (readline, autonomous review profile)", wrap: (port) => guardReviewRequests(port, "/nonexistent/budget.db") },
  { name: "observeReviewProvider (readline, autonomous review profile)", wrap: (port, dir) => observeReviewProvider(port, { emit: () => undefined } as never, { participant: "coordinator" }, "p", "m", dir) },
  { name: "guardUsage", wrap: (port) => guardUsage(port, () => undefined) },
  { name: "boundedProbeProvider", wrap: (port) => boundedProbeProvider(port) },
];

describe("a ProviderPort decorator keeps reasoningEffortSent", () => {
  for (const { name, wrap } of decorators) {
    test(`${name}: forwards the inner provider's answer, from the inner provider`, () => {
      const dir = mkdtempSync(join(tmpdir(), "keryx-forward-effort-"));
      try {
        const { port, asked } = inner(true);
        const wrapped = wrap(port, dir);
        expect(wrapped.reasoningEffortSent?.("model-x", "max")).toEqual(ANSWER);
        expect(asked).toEqual([["model-x", "max"]]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test(`${name}: an inner provider that cannot say stays unable to`, () => {
      const dir = mkdtempSync(join(tmpdir(), "keryx-forward-effort-"));
      try {
        expect(wrap(inner(false).port, dir).reasoningEffortSent).toBeUndefined();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
