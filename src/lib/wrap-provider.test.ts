// Flow 550 (ADR-0001 P3), review round 2: `ProviderPort.reasoningEffortSent` is optional,
// so a decorator that drops it makes `/reasoning` fall silent for a provider that can say.
// `wrapProvider` forwards it, and invents none for an inner provider that has none; the
// decorators below are the ones a test can build.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardUsage } from "../commands/trigger-dispatch";
import { observeReviewProvider } from "../commands/shell-events";
import { guardReviewRequests } from "../review/request-budget";
import { boundedProbeProvider } from "../harness/probe/native-turn";
import { createMeteredRoutingProvider, createRoutingExecutionProvider } from "../harness/routing/routing-provider";
import { observedNativeProvider } from "../session/native-runtime";
import { wrapProvider } from "./wrap-provider";
import type { ReasoningEffortSupport } from "../harness/routing/reasoning-effort-support";
import type { NormalizedRequest, ProviderPort, StreamOptions } from "../harness/provider/types";

const ANSWER: ReasoningEffortSupport = { kind: "sent", level: "high", clampedFrom: "max", accepted: ["low", "high"] };

function inner(report: boolean): { port: ProviderPort; asked: [string, string][]; described: (string | undefined)[] } {
  const asked: [string, string][] = [];
  const described: (string | undefined)[] = [];
  const port: ProviderPort = {
    describe: (modelId) => {
      described.push(modelId);
      return { providerId: "p", providerRevision: "r", models: [] } as unknown as ReturnType<ProviderPort["describe"]>;
    },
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
  return { port, asked, described };
}

/** A fixed-target routing wrapper: every request goes to `target-model`, whatever the request names. */
function metered(port: ProviderPort): ProviderPort {
  return createMeteredRoutingProvider({
    provider: port,
    target: { providerId: "p", modelId: "target-model" },
    receipt: {} as never,
    budget: {} as never,
    selectionTimeoutMs: 1_000,
    beforeIo: async () => ({ ok: true }),
    estimatedCostUsd: () => null,
  });
}

/** An inner provider whose `reasoningEffortSent` lives on its class's prototype, as the shipped adapters' does. */
class ClassProvider implements ProviderPort {
  readonly asked: [string, string][] = [];
  describe(): ReturnType<ProviderPort["describe"]> {
    return { providerId: "p", providerRevision: "r", models: [] } as unknown as ReturnType<ProviderPort["describe"]>;
  }
  async *stream(_request: NormalizedRequest, _options: StreamOptions): AsyncIterable<never> {
    return;
  }
  reasoningEffortSent(modelId: string, requested: string): ReasoningEffortSupport {
    this.asked.push([modelId, requested]);
    return ANSWER;
  }
}

const decorators: { name: string; wrap: (port: ProviderPort, dir: string) => ProviderPort; asks?: string }[] = [
  { name: "createMeteredRoutingProvider (TUI and native routed turns)", wrap: (port) => metered(port), asks: "target-model" },
  { name: "observedNativeProvider (native session turn)", wrap: (port) => observedNativeProvider(port, (r, o) => port.stream(r, o)) },
  { name: "wrapProvider", wrap: (port) => wrapProvider(port, { stream: (r, o) => port.stream(r, o) }) },
  { name: "guardReviewRequests (readline, autonomous review profile)", wrap: (port) => guardReviewRequests(port, "/nonexistent/budget.db") },
  { name: "observeReviewProvider (readline, autonomous review profile)", wrap: (port, dir) => observeReviewProvider(port, { emit: () => undefined } as never, { participant: "coordinator" }, "p", "m", dir) },
  { name: "guardUsage", wrap: (port) => guardUsage(port, () => undefined) },
  { name: "boundedProbeProvider", wrap: (port) => boundedProbeProvider(port) },
];

describe("a ProviderPort decorator keeps reasoningEffortSent", () => {
  for (const { name, wrap, asks } of decorators) {
    test(`${name}: forwards the inner provider's answer, from the inner provider`, () => {
      const dir = mkdtempSync(join(tmpdir(), "keryx-forward-effort-"));
      try {
        const { port, asked } = inner(true);
        const wrapped = wrap(port, dir);
        expect(wrapped.reasoningEffortSent?.("model-x", "max")).toEqual(ANSWER);
        expect(asked).toEqual([[asks ?? "model-x", "max"]]);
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

// Without it a local model's turn goes back to guessing the window, and a prompt that is too long is cut without a word.
describe("a ProviderPort decorator keeps servedWindow", () => {
  for (const { name, wrap, asks } of decorators) {
    test(name, async () => {
      const dir = mkdtempSync(join(tmpdir(), "keryx-forward-window-"));
      try {
        const asked: string[] = [];
        const servedWindow = {
          current: (modelId: string) => (asked.push(modelId), 4096),
          refresh: async (modelId: string) => void asked.push(modelId),
        };
        const wrapped = wrap({ ...inner(false).port, servedWindow }, dir);
        expect(wrapped.servedWindow?.current("model-x")).toBe(4096);
        await wrapped.servedWindow?.refresh("model-x");
        expect(asked).toEqual([asks ?? "model-x", asks ?? "model-x"]);
        expect(wrap(inner(false).port, dir).servedWindow).toBeUndefined();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

// Flow 563: `requiresToolReplay` follows the model, so a decorator that drops the id gives another model's answer.
describe("a ProviderPort decorator passes describe's model id on", () => {
  for (const { name, wrap, asks } of decorators) {
    test(name, () => {
      const dir = mkdtempSync(join(tmpdir(), "keryx-forward-describe-"));
      try {
        const { port, described } = inner(true);
        const wrapped = wrap(port, dir);
        described.length = 0;
        wrapped.describe("model-x");
        expect(described).toEqual([asks ?? "model-x"]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

describe("a ProviderPort decorator over a provider class", () => {
  test("observedNativeProvider keeps a reasoningEffortSent that sits on the inner provider's prototype", () => {
    const port = new ClassProvider();
    expect(observedNativeProvider(port, (r, o) => port.stream(r, o)).reasoningEffortSent?.("model-x", "high")).toEqual(ANSWER);
    expect(port.asked).toEqual([["model-x", "high"]]);
  });
});

// The routed provider picks its inner provider per request, after the request exists, so no single provider can say
// what the next request sends: it reports nothing rather than one candidate's answer.
test("createRoutingExecutionProvider has no reasoningEffortSent, even over providers that have one", () => {
  const { port } = inner(true);
  const routed = createRoutingExecutionProvider({
    description: port.describe(),
    config: {} as never,
    budget: {} as never,
    routeFor: async () => { throw new Error("not routed in this test"); },
    providerFor: () => port,
    beforeIo: async () => ({ ok: true }),
  });
  expect(routed.reasoningEffortSent).toBeUndefined();
});
