// Shared by the assistant service's tests (ADR-0002): a real ACP server in this process behind a child's line
// protocol, a provider that holds its rounds, and a scripted child for the supervisor's edges.

import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SessionFeedDeps } from "../assistant/session-feed";
import type { ProviderPort } from "../harness/provider/types";
import type { ChatConnection } from "./assistant-service";
import { ACP_AGENT_METHODS, ACP_PROTOCOL_VERSION } from "./protocol";
import { runAcpServer, type AcpServerOptions } from "./server";

export const NO_FEED: SessionFeedDeps = { remote: () => [], leases: () => [], presence: () => [] };

export interface Box {
  base: string;
  dir: string;
  dataDir: string;
}

export function newBox(): Box {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-svc-")));
  const dir = path.join(base, "keryx");
  const dataDir = path.join(base, "data");
  mkdirSync(dir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  return { base, dir, dataDir };
}

/** A line queue that ends: what a child's stdout is to the host. */
export function lineQueue() {
  const items: string[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  return {
    push(line: string) {
      items.push(line);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    iterable: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (items.length > 0) yield items.shift() as string;
          if (ended) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
        }
      },
    } as AsyncIterable<string>,
  };
}

/** A real ACP server in the assistant profile, in this process, behind a child's line protocol. `kill()` is a crash. */
export function inProcessChat(box: Box, provider: ProviderPort, extra: Partial<AcpServerOptions> = {}) {
  const input = lineQueue();
  const output = lineQueue();
  let dead = false;
  let resolveExit: (how: string) => void = () => undefined;
  const exited = new Promise<string>((resolve) => {
    resolveExit = resolve;
  });
  const shutdown = new AbortController();
  const done = runAcpServer({
    input: input.iterable,
    write: (chunk) => {
      if (dead) return;
      for (const line of chunk.split("\n")) if (line.trim() !== "") output.push(line);
    },
    logError: () => undefined,
    provider,
    providerId: "test",
    modelId: "test-model",
    profile: "assistant",
    dataDir: box.dataDir,
    hooksEnv: { KERYX_HOOKS: "off" },
    keryxMcp: { configured: () => false, start: () => undefined },
    assistantWorkspace: path.join(box.base, "workspace"),
    shellConfigDir: box.dir,
    assistantSessionFeed: NO_FEED,
    assistant: { env: {}, dir: box.dir, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 },
    shutdown: shutdown.signal,
    ...extra,
  });
  const end = (how: string): void => {
    if (dead) return;
    dead = true;
    output.end();
    resolveExit(how);
    shutdown.abort();
    input.end();
  };
  void done.then(() => end("code 0"));
  const conn: ChatConnection = {
    pid: 0,
    send: (line) => {
      if (!dead) input.push(`${line}\n`);
    },
    lines: output.iterable,
    exited,
    terminate: () => end("code 143"),
    kill: () => end("signal SIGKILL"),
  };
  return { conn, done };
}

/** A provider whose every round waits until `release`, or until its turn is aborted. */
export function heldProvider(inner: ProviderPort): { provider: ProviderPort; asked: () => number; release: () => void } {
  let asked = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    asked: () => asked,
    release,
    provider: {
      ...inner,
      stream: (request, opts) => ({
        async *[Symbol.asyncIterator]() {
          asked += 1;
          await Promise.race([gate, new Promise<void>((resolve) => opts.signal?.addEventListener("abort", () => resolve()))]);
          if (opts.signal?.aborted === true) return;
          yield* inner.stream(request, opts);
        },
      }),
    },
  };
}

/** A scripted child: `answer` gets each frame the host sends and may reply; `push` sends a frame to the host. */
export function fakeChild(answer: (frame: Record<string, unknown>, reply: (frame: Record<string, unknown>) => void) => void) {
  const output = lineQueue();
  const sent: Record<string, unknown>[] = [];
  let resolveExit: (how: string) => void = () => undefined;
  const exited = new Promise<string>((resolve) => {
    resolveExit = resolve;
  });
  const reply = (frame: Record<string, unknown>): void => output.push(JSON.stringify({ jsonrpc: "2.0", ...frame }));
  const conn: ChatConnection = {
    pid: 4321,
    send: (line) => {
      const frame = JSON.parse(line) as Record<string, unknown>;
      sent.push(frame);
      answer(frame, reply);
    },
    lines: output.iterable,
    exited,
    terminate: () => {
      output.end();
      resolveExit("code 143");
    },
    kill: () => {
      output.end();
      resolveExit("signal SIGKILL");
    },
  };
  return { conn, sent, push: reply };
}

/** Answers the handshake the way a server does: initialize, then a new session `s1`. */
export const handshakeAnswers = (frame: Record<string, unknown>, reply: (frame: Record<string, unknown>) => void): boolean => {
  if (frame["method"] === ACP_AGENT_METHODS.initialize) {
    reply({ id: frame["id"], result: { protocolVersion: ACP_PROTOCOL_VERSION } });
    return true;
  }
  if (frame["method"] === ACP_AGENT_METHODS.sessionNew) {
    reply({ id: frame["id"], result: { sessionId: "s1" } });
    return true;
  }
  return false;
};
