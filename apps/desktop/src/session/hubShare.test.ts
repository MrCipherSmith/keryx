import { describe, expect, test } from "bun:test";
import { COMMAND_METHOD } from "../acp/commands";
import { HUB_SHARE, HubShareCommands, hubShareOutcome, supportsHubShare, type HubShareState, type Later } from "./hubShare";

const STATES: readonly HubShareState[] = ["off", "connecting", "shared", "lost"];
/** Longer than any timer these tests leave behind by mistake would take to fire. */
const afterTimers = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

/** A clock the test holds: each hold's timer, whether it was called off, and the way to let it reach its end. */
function clock(): { later: Later; timers: { ms: number; stopped: boolean; run(): void }[]; live(): number } {
  const timers: { ms: number; stopped: boolean; run(): void }[] = [];
  return {
    timers,
    live: () => timers.filter((timer) => !timer.stopped).length,
    later: (run, ms) => {
      const timer = { ms, stopped: false, run };
      timers.push(timer);
      return () => { timer.stopped = true; };
    },
  };
}

describe("supportsHubShare", () => {
  test("needs the share extension and the command request the switch goes through, each on its own is not enough", () => {
    expect(supportsHubShare([HUB_SHARE, COMMAND_METHOD, "_keryx/info"])).toBe(true);
    expect(supportsHubShare([HUB_SHARE])).toBe(false);
    expect(supportsHubShare([COMMAND_METHOD])).toBe(false);
    expect(supportsHubShare([])).toBe(false);
  });
});

describe("what a reported state settles", () => {
  test("a turn-off is settled by off only; a turn-on by connecting or shared; lost settles neither", () => {
    const outcomes = (command: "on" | "off") => STATES.filter((state) => hubShareOutcome(command, state, undefined));
    expect(outcomes("off")).toEqual(["off"]);
    expect(outcomes("on")).toEqual(["connecting", "shared"]);
  });

  test("a state keryx re-sends unchanged is no outcome, whichever way the command turns", () => {
    for (const state of STATES) {
      expect(hubShareOutcome("on", state, state)).toBe(false);
      expect(hubShareOutcome("off", state, state)).toBe(false);
    }
    // The same state after another one is news again.
    expect(hubShareOutcome("on", "shared", "connecting")).toBe(true);
    expect(hubShareOutcome("off", "off", "lost")).toBe(true);
  });
});

describe("one command per session", () => {
  test("a session takes a command exactly when it has none: in flight and held both refuse a second", () => {
    const commands = new HubShareCommands();
    const first = commands.begin("s1", "on")!;
    expect(commands.begin("s1", "off")).toBeNull();
    expect(commands.hold("s1", first, 60_000, () => {})).toBe(true);
    expect(commands.begin("s1", "off")).toBeNull();
    // Another session is not affected.
    expect(commands.begin("s2", "off")).not.toBeNull();
    expect(commands.end("s1", first)).toBe(true);
    expect(commands.begin("s1", "off")).not.toBeNull();
    commands.drop();
  });

  test("in flight: only the command's outcome settles it, and it stays the session's command until its answer", () => {
    for (const [command, others, outcome] of [["off", ["lost", "shared", "connecting"], "off"], ["on", ["lost", "off"], "shared"]] as const) {
      const commands = new HubShareCommands();
      const record = commands.begin("s1", command)!;
      let last: HubShareState | undefined;
      for (const state of others) {
        expect(commands.report("s1", state, last)).toBe(false);
        last = state;
      }
      expect(record.settled).toBe(false);
      expect(commands.report("s1", outcome, last)).toBe(false);
      expect(record.settled).toBe(true);
      expect(commands.owns("s1", record)).toBe(true);
    }
  });

  test("held: lost, a flip, a re-sent state and another session's outcome do not end the hold; the outcome does", () => {
    const commands = new HubShareCommands();
    const record = commands.begin("s1", "off")!;
    commands.hold("s1", record, 60_000, () => {});
    expect(commands.report("s1", "lost", "shared")).toBe(false);
    expect(commands.report("s1", "shared", "lost")).toBe(false);
    expect(commands.report("s1", "off", "off")).toBe(false);
    expect(commands.report("s2", "off", "shared")).toBe(false);
    expect(commands.owns("s1", record)).toBe(true);
    expect(commands.report("s1", "off", "shared")).toBe(true);
    expect(commands.owns("s1", record)).toBe(false);
  });

  test("an earlier command's record is not the session's command: its continuation owns nothing and ends nothing", () => {
    const commands = new HubShareCommands();
    const old = commands.begin("s1", "on")!;
    commands.drop("s1"); // the session was released
    const current = commands.begin("s1", "on")!; // loaded again, a new command
    expect(commands.owns("s1", old)).toBe(false);
    expect(commands.end("s1", old)).toBe(false);
    expect(commands.hold("s1", old, 0, () => {})).toBe(false);
    expect(commands.owns("s1", current)).toBe(true);
    expect(current.phase).toBe("flight");
    commands.drop();
  });

  test("the backstop ends a hold once, and the session takes a command again", async () => {
    const commands = new HubShareCommands();
    const record = commands.begin("s1", "on")!;
    let ended = 0;
    commands.hold("s1", record, 0, () => { ended += 1; });
    await afterTimers();
    expect(ended).toBe(1);
    expect(commands.owns("s1", record)).toBe(false);
    expect(commands.begin("s1", "on")).not.toBeNull();
    commands.drop();
  });

  test("a release, a reset, the outcome and the answer each end the hold's timer with the command", () => {
    const time = clock();
    const commands = new HubShareCommands(time.later);
    let fired = 0;
    const hold = (sessionId: string) => {
      const record = commands.begin(sessionId, "on")!;
      commands.hold(sessionId, record, 60_000, () => { fired += 1; });
      return record;
    };
    const records = new Map(["released", "reported", "ended", "reset-a", "reset-b"].map((id) => [id, hold(id)]));
    expect(time.timers.map((timer) => timer.ms)).toEqual([60_000, 60_000, 60_000, 60_000, 60_000]);
    expect(time.live()).toBe(5);
    // Each way a command ends calls its own timer off: the timer itself, not only what it would have done.
    commands.drop("released");
    expect(time.timers.map((timer) => timer.stopped)).toEqual([true, false, false, false, false]);
    commands.report("reported", "connecting", undefined);
    expect(time.timers.map((timer) => timer.stopped)).toEqual([true, true, false, false, false]);
    commands.end("ended", records.get("ended")!);
    expect(time.timers.map((timer) => timer.stopped)).toEqual([true, true, true, false, false]);
    commands.drop();
    expect(time.live()).toBe(0);
    for (const [id, record] of records) expect(commands.owns(id, record)).toBe(false);
    // A timer that fires all the same finds its command over and frees nothing.
    for (const timer of time.timers) timer.run();
    expect(fired).toBe(0);
  });

  test("the hold's backstop runs on the clock the commands were given, after the wait asked for", () => {
    const time = clock();
    const commands = new HubShareCommands(time.later);
    const record = commands.begin("s1", "off")!;
    let freed = 0;
    expect(commands.hold("s1", record, 60_000, () => { freed += 1; })).toBe(true);
    expect(time.timers.map((timer) => timer.ms)).toEqual([60_000]);
    expect(freed).toBe(0);
    time.timers[0]!.run();
    expect(freed).toBe(1);
    expect(commands.owns("s1", record)).toBe(false);
    expect(time.live()).toBe(0);
  });

  test("a release ends only that session's command", () => {
    const commands = new HubShareCommands();
    const kept = commands.begin("s1", "on")!;
    commands.begin("s2", "off");
    commands.drop("s2");
    expect(commands.owns("s1", kept)).toBe(true);
    expect(commands.begin("s2", "on")).not.toBeNull();
    commands.drop();
  });
});
