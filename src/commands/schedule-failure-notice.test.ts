// Sending the notice of a failed run: which ways it goes, what it says, and what is remembered.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TriggerEntry } from "../trigger/config";
import { readFailureEpisode } from "../trigger/schedule-failures";
import { desktopNotificationCommand, settleFailureNotice, type FailureNoticeDeps, type FinishedRun } from "./schedule-failure-notice";

let root = "";
let shown: string[] = [];
let queued: { runId: string; text: string }[] = [];
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-notice-"));
  shown = [];
  queued = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

function entry(once?: string): TriggerEntry {
  return {
    name: "check",
    enabled: true,
    source: "store",
    confirmedHash: "hash",
    fire: { kind: "schedule", cron: "0 10 5 1 *", ...(once !== undefined ? { once } : {}) },
    action: { kind: "agent-task" },
  } as unknown as TriggerEntry;
}
function deps(over: { desktop?: boolean; telegram?: boolean } = {}): FailureNoticeDeps {
  return {
    desktop: async (title, body) => {
      shown.push(`${title} | ${body}`);
      return over.desktop ?? true;
    },
    telegramConfigured: () => over.telegram ?? false,
    enqueue: async (_root, _name, item) => {
      queued.push({ runId: item.runId, text: item.text });
      return true;
    },
  };
}
const failed = (text = "provider error: 401 key refused"): FinishedRun => ({ runId: "r1", outcome: "failed", problem: { kind: "provider", text } });

describe("settleFailureNotice", () => {
  test("the first failure is shown, the second is not, a success ends it", async () => {
    expect(await settleFailureNotice(root, entry(), failed(), deps())).toEqual({ status: "told", kind: "provider", via: ["desktop"] });
    expect(shown).toEqual(['Schedule "check" failed | provider error: 401 key refused. You will not be told again about this until a run succeeds.']);
    expect(await settleFailureNotice(root, entry(), failed(), deps())).toEqual({ status: "already-told", kind: "provider" });
    expect((await readFailureEpisode(root, "check"))?.runs).toBe(2);
    expect(await settleFailureNotice(root, entry(), { runId: "r3", outcome: "ok", problem: undefined }, deps())).toBeUndefined();
    expect(await readFailureEpisode(root, "check")).toBeUndefined();
    expect(shown).toHaveLength(1);
  });

  test("with Telegram connected the message is queued under its own id", async () => {
    expect(await settleFailureNotice(root, entry(), failed(), deps({ telegram: true }))).toEqual({ status: "told", kind: "provider", via: ["desktop", "telegram"] });
    expect(queued[0]?.runId).toBe("r1-failure");
    expect(queued[0]?.text).toStartWith('Schedule "check" failed: provider error: 401 key refused.');
  });

  test("a notice that went nowhere is tried again by the next failure", async () => {
    expect(await settleFailureNotice(root, entry(), failed(), deps({ desktop: false }))).toEqual({ status: "undelivered", kind: "provider" });
    expect((await settleFailureNotice(root, entry(), failed(), deps()))?.status).toBe("told");
  });

  test("a one-time run says that it will not start again", async () => {
    await settleFailureNotice(root, entry("2027-01-05T10:00"), failed(), deps());
    expect(shown[0]).toContain("It was a one-time run, so it will not start again by itself.");
  });

  test("a secret, a control character and a long text in the reason do not get through", async () => {
    const secret = `ghp_${"a".repeat(36)}`;
    await settleFailureNotice(root, entry(), failed(`bad token ${secret}\u001b[31m ${"x".repeat(2000)}`), deps({ telegram: true }));
    for (const text of [shown[0]!, queued[0]!.text]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain("\u001b");
      expect(text.length).toBeLessThan(600);
    }
  });

  test("a notifier that throws does not break the run", async () => {
    const broken: FailureNoticeDeps = { ...deps(), desktop: () => Promise.reject(new Error("no display")) };
    expect(await settleFailureNotice(root, entry(), failed(), broken)).toEqual({ status: "undelivered", kind: "provider" });
  });
});

test("the desktop command passes both texts as arguments, never as code or options", () => {
  const body = '"; do shell script "id" <b>&';
  const mac = desktopNotificationCommand("darwin", "-t", body)!;
  expect(mac[1].slice(-2)).toEqual(["-t", body]);
  expect(mac[1].filter((_, i) => mac[1][i - 1] === "-e").join("\n")).not.toContain("shell script");
  const linux = desktopNotificationCommand("linux", "-t", body)!;
  expect(linux[1]).toEqual(["--app-name=keryx", "--", "-t", '"; do shell script "id" &lt;b&gt;&amp;']);
  expect(desktopNotificationCommand("win32", "t", "b")).toBeUndefined();
});
