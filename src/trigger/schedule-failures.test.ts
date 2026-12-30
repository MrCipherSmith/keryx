// When a failing schedule is told about: once per kind of failure, until it works again.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TriggerRunOutcomeKind } from "./record";
import {
  decideFailureNotice,
  failureEpisodePath,
  readFailureEpisode,
  withTold,
  writeFailureEpisode,
  type FailureEpisode,
  type ScheduleProblemKind,
} from "./schedule-failures";

const AT = new Date("2027-01-05T10:00:00.000Z");

/** Play runs in order; answers which of them are told. Every told one is handed over. */
function play(runs: readonly (ScheduleProblemKind | "ok" | "ok-on-fallback" | "nothing-to-do" | "paused")[], options: { once?: boolean; owners?: string[] } = {}): boolean[] {
  let episode: FailureEpisode | undefined;
  return runs.map((run, i) => {
    const outcome: TriggerRunOutcomeKind =
      run === "ok" || run === "ok-on-fallback" ? "ok" : run === "nothing-to-do" ? "skipped-no-work" : run === "paused" ? "no-op" : "failed";
    const kind = run === "ok-on-fallback" ? "fallback-used" : outcome === "failed" ? (run as ScheduleProblemKind) : undefined;
    const decided = decideFailureNotice(
      episode,
      { outcome, problem: kind === undefined ? undefined : { kind, text: "why" }, once: options.once ?? false },
      options.owners?.[i] ?? "owner",
      AT,
    );
    episode = decided.tell && kind !== undefined ? withTold(decided.episode!, kind) : decided.episode;
    return decided.tell;
  });
}

describe("decideFailureNotice", () => {
  test("the same failure is told once, and again only after a run succeeded", () => {
    expect(play(["provider", "provider", "provider", "ok", "provider"])).toEqual([true, false, false, false, true]);
  });
  test("another kind of failure is told, going back to the first is not", () => {
    expect(play(["credential", "timeout", "credential"])).toEqual([true, true, false]);
  });
  test("a paused fire and a gate that found nothing do not end a model failure", () => {
    expect(play(["provider", "paused", "nothing-to-do", "provider"])).toEqual([true, false, false, false]);
  });
  test("a gate that works again ends a gate failure", () => {
    expect(play(["gate-failed", "nothing-to-do", "gate-failed"])).toEqual([true, false, true]);
  });
  test("an unreachable gate is told on the second miss in a row", () => {
    expect(play(["gate-unreachable", "nothing-to-do", "gate-unreachable", "gate-unreachable", "gate-unreachable"])).toEqual([false, false, false, true, false]);
  });
  test("work on the fallback model is told once, until the own model works", () => {
    expect(play(["ok-on-fallback", "ok-on-fallback", "ok", "ok-on-fallback"])).toEqual([true, false, false, true]);
  });
  test("a fallback that completes the run ends the failures before it", () => {
    expect(play(["provider", "ok-on-fallback", "provider"])).toEqual([true, true, true]);
  });
  test("a one-time run is told at once, whatever the kind", () => {
    expect(play(["gate-unreachable"], { once: true })).toEqual([true]);
  });
  test("an edited schedule starts again", () => {
    expect(play(["provider", "provider"], { owners: ["a", "b"] })).toEqual([true, true]);
  });
});

describe("the stored episode", () => {
  let root = "";
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "keryx-failures-"));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  test("it is read back as written, and removed when it ends", async () => {
    const episode: FailureEpisode = { version: 1, owner: "o", since: AT.toISOString(), runs: 2, kind: "provider", told: ["provider"] };
    await writeFailureEpisode(root, "check", episode);
    expect(await readFailureEpisode(root, "check")).toEqual(episode);
    await writeFailureEpisode(root, "check", undefined);
    expect(await readFailureEpisode(root, "check")).toBeUndefined();
  });

  test("a damaged file reads as no episode", async () => {
    const file = failureEpisodePath(root, "check");
    await mkdir(path.dirname(file), { recursive: true });
    for (const text of ["{", "null", '{"version":1,"owner":"o"}', '{"version":1,"owner":"o","since":"x","runs":1,"kind":"k","told":[]}']) {
      await writeFile(file, text);
      expect(await readFailureEpisode(root, "check")).toBeUndefined();
    }
  });
});
