// The TUI's own lifecycle of a new account (flow 542): `lazyNewAccount` creates
// the record only after something verified is ready to keep (SEC-R2-W1-F-001)
// or, for a device login, without a key, and removes it again. Tested without a
// terminal, over a temp config dir.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as accountLayer from "../lib/provider-accounts";
import { addProviderAccount, listProviderAccounts, ProviderAccountError } from "../lib/provider-accounts";
import * as shellConfigLayer from "../lib/shell-config";
import { loadShellConfig, saveApiKey } from "../lib/shell-config";
import { finishAddAccount, lazyNewAccount } from "./provider-accounts-flow";

const FIRST_KEY = "test-only-first-key";
const NEW_KEY = "test-only-new-key";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "keryx-lazy-account-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const accountIds = (): string[] => listProviderAccounts(dir).map((account) => account.id);

describe("lazyNewAccount: the record and its endpoint", () => {
  test("nothing exists until create; the held endpoint is written with the record, under the account id", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", { name: "work" }, dir);
    account.saveBaseUrl("https://gateway.example");
    expect(account.created()).toBe(false);
    expect(loadShellConfig(dir).providerAccounts ?? {}).toEqual({});
    expect(loadShellConfig(dir).baseUrls?.["deepseek-2"]).toBeUndefined();

    account.create(NEW_KEY);
    expect(account.created()).toBe(true);
    const config = loadShellConfig(dir);
    expect(config.providerAccounts?.["deepseek-2"]).toMatchObject({ type: "deepseek", name: "work", apiKey: NEW_KEY });
    expect(config.baseUrls).toEqual({ "deepseek-2": "https://gateway.example" });
  });

  test("an endpoint saved after the record exists is written at once", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.create(NEW_KEY);
    account.saveBaseUrl("https://later.example");
    expect(loadShellConfig(dir).baseUrls).toEqual({ "deepseek-2": "https://later.example" });
  });

  // SEC-R3-W2-F-001 / LOG-R3-W2-F-001: saveProviderBaseUrl reports nothing when its write fails.
  test("an endpoint write that does not land leaves no account, and says so", () => {
    const spy = spyOn(shellConfigLayer, "saveProviderBaseUrl").mockImplementation(() => {});
    try {
      const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
      account.saveBaseUrl("https://gateway.example");
      expect(() => account.create(NEW_KEY)).toThrow(ProviderAccountError);
      expect(account.created()).toBe(false);
      expect(accountIds()).toEqual([]);
      expect(JSON.stringify(loadShellConfig(dir))).not.toContain(NEW_KEY);
      expect(account.discard()).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  test("an endpoint saved after the record exists that does not land removes the account again", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.create(NEW_KEY);
    const spy = spyOn(shellConfigLayer, "saveProviderBaseUrl").mockImplementation(() => {});
    try {
      expect(() => account.saveBaseUrl("https://gateway.example")).toThrow("could not be saved");
      expect(account.created()).toBe(false);
      expect(accountIds()).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test("a failed endpoint write whose removal fails too names the account left behind", () => {
    const saveSpy = spyOn(shellConfigLayer, "saveProviderBaseUrl").mockImplementation(() => {});
    let account: ReturnType<typeof lazyNewAccount>;
    const removeSpy = spyOn(accountLayer, "removeProviderAccount").mockImplementation(() => {
      throw new ProviderAccountError("could not remove deepseek-2: read-only");
    });
    try {
      account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
      account.saveBaseUrl("https://gateway.example");
      expect(() => account.create(NEW_KEY)).toThrow("could not remove deepseek-2: read-only");
      // The record is still there, so the caller's own discard() gets another go at it.
      expect(account.created()).toBe(true);
    } finally {
      removeSpy.mockRestore();
      saveSpy.mockRestore();
    }
    expect(account.discard()).toBeUndefined();
    expect(accountIds()).toEqual([]);
  });
});

describe("lazyNewAccount: creating once, and the id the account gets", () => {
  // TST-R3-W2-F-003 / TST-R3-W6-F-001: the id is chosen only when the record is written.
  test("a competing account added between the dialog's label and the write is refused; nothing stray remains", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    expect(addProviderAccount("deepseek", { name: "other" }, dir)).toBe("deepseek-2");

    expect(() => account.create(NEW_KEY)).toThrow("the new account got the id deepseek-3 instead of deepseek-2: try again");
    expect(account.created()).toBe(false);
    expect(listProviderAccounts(dir).map((a) => [a.id, a.name])).toEqual([["deepseek-2", "other"]]);
    expect(JSON.stringify(loadShellConfig(dir))).not.toContain(NEW_KEY);
    expect(account.discard()).toBeUndefined();
    expect(accountIds()).toEqual(["deepseek-2"]); // the competing account is never touched
  });

  // ARC-R4-W2-F-001: a stray record that cannot be removed is named, with the id to clear.
  test("a competing account whose stray record cannot be removed is named with its id", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    expect(addProviderAccount("deepseek", { name: "other" }, dir)).toBe("deepseek-2");
    const removeSpy = spyOn(accountLayer, "removeProviderAccount").mockImplementation(() => {
      throw new ProviderAccountError("could not remove deepseek-3: read-only");
    });
    try {
      expect(() => account.create(NEW_KEY)).toThrow(
        "the new account got the id deepseek-3 instead of deepseek-2: try again, and could not remove deepseek-3: read-only (keryx providers remove deepseek-3 clears it)",
      );
      expect(account.created()).toBe(false);
    } finally {
      removeSpy.mockRestore();
    }
  });

  test("create() then create(key) keeps one record and sets the verified key on it", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, dir);
    const account = lazyNewAccount("deepseek", "deepseek-2", { name: "work" }, dir);
    account.create();
    expect(loadShellConfig(dir).providerAccounts?.["deepseek-2"]?.apiKey).toBeUndefined();
    account.create(NEW_KEY);
    expect(accountIds()).toEqual(["deepseek-2"]);
    const config = loadShellConfig(dir);
    expect(config.providerAccounts?.["deepseek-2"]).toMatchObject({ name: "work", apiKey: NEW_KEY });
    expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });
  });

  test("an account the type cannot have is refused as worded and nothing is written", () => {
    const account = lazyNewAccount("ollama", "ollama-2", {}, dir);
    expect(() => account.create(NEW_KEY)).toThrow(ProviderAccountError);
    expect(account.created()).toBe(false);
    expect(accountIds()).toEqual([]);
  });
});

describe("lazyNewAccount: discard", () => {
  test("without a write there is nothing to remove", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    const removeSpy = spyOn(accountLayer, "removeProviderAccount");
    try {
      expect(account.discard()).toBeUndefined();
      expect(removeSpy).not.toHaveBeenCalled();
    } finally {
      removeSpy.mockRestore();
    }
  });

  test("after a write it removes the record with its key and endpoint, and nothing of the first account", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, dir);
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.saveBaseUrl("https://gateway.example");
    account.create(NEW_KEY);
    expect(account.discard()).toBeUndefined();
    expect(account.created()).toBe(false);
    const config = loadShellConfig(dir);
    expect(config.providerAccounts ?? {}).toEqual({});
    expect(config.baseUrls?.["deepseek-2"]).toBeUndefined();
    expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });
  });

  test("a removal the account layer refuses comes back in its own words, and the record stays for another try", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.create(NEW_KEY);
    const removeSpy = spyOn(accountLayer, "removeProviderAccount").mockImplementation(() => {
      throw new ProviderAccountError("could not remove deepseek-2: disk full");
    });
    try {
      expect(account.discard()).toBe("could not remove deepseek-2: disk full");
      expect(account.created()).toBe(true);
    } finally {
      removeSpy.mockRestore();
    }
    expect(account.discard()).toBeUndefined();
    expect(accountIds()).toEqual([]);
  });
});

// LOG-R2-W4-F-002: a device login stores its grant under the account id, so the
// record is written first and has no credential. A kill or a closed terminal
// during the poll must not leave it behind.
describe("lazyNewAccount: a record written for a device login goes with a kill or a closed terminal", () => {
  const listenersOf = (signal: NodeJS.Signals): unknown[] => [...process.listeners(signal)];

  /** The one listener a guarded account added for `signal`: those present now minus those present before. */
  function addedListener(signal: NodeJS.Signals, before: readonly unknown[]): () => void {
    const added = listenersOf(signal).filter((listener) => !before.includes(listener));
    expect(added).toHaveLength(1);
    return added[0] as () => void;
  }

  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    test(`${signal} removes the record, then ends the process the way the signal says`, () => {
      const ended: NodeJS.Signals[] = [];
      const before = listenersOf(signal);
      const account = lazyNewAccount("openai-codex", "openai-codex-2", { name: "work" }, dir, { terminate: (s) => ended.push(s) });
      account.create(); // a device login: a record, no key
      expect(accountIds()).toEqual(["openai-codex-2"]);

      addedListener(signal, before)();
      expect(accountIds()).toEqual([]);
      expect(ended).toEqual([signal]);
      expect(listenersOf(signal)).toEqual(before); // the guard is gone once it has run
      // The id is not handed out again.
      expect(addProviderAccount("openai-codex", {}, dir)).toBe("openai-codex-3");
    });
  }

  for (const end of ["settle", "discard"] as const) {
    test(`${end}: the record stops being guarded`, () => {
      const before = { term: listenersOf("SIGTERM"), hup: listenersOf("SIGHUP") };
      const account = lazyNewAccount("openai-codex", "openai-codex-2", {}, dir, { terminate: () => {} });
      account.create();
      expect(listenersOf("SIGTERM")).toHaveLength(before.term.length + 1);
      account[end]();
      expect(listenersOf("SIGTERM")).toEqual(before.term);
      expect(listenersOf("SIGHUP")).toEqual(before.hup);
    });
  }

  // TST-R6-W7-F-002: every test above injects `terminate`; the default ends the process with the signal itself.
  test("by default the guard removes the record, then re-sends the signal to this process", () => {
    const kill = spyOn(process, "kill").mockImplementation((() => true) as typeof process.kill);
    const before = listenersOf("SIGTERM");
    const account = lazyNewAccount("openai-codex", "openai-codex-2", {}, dir);
    try {
      account.create();
      addedListener("SIGTERM", before)();
      expect(accountIds()).toEqual([]);
      expect(kill).toHaveBeenCalledTimes(1);
      expect(kill).toHaveBeenCalledWith(process.pid, "SIGTERM");
    } finally {
      account.settle();
      kill.mockRestore();
    }
  });

  test("an account created with its verified key needs no guard", () => {
    const before = listenersOf("SIGTERM");
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir, { terminate: () => {} });
    account.create(NEW_KEY);
    expect(listenersOf("SIGTERM")).toEqual(before);
  });
});

// ARC-R4-W10-F-001: what a finished connect sequence means for the new account, without a terminal.
describe("finishAddAccount", () => {
  const LABEL = "work (DeepSeek)";
  const row = { name: "deepseek-2", label: LABEL, models: [] };
  const ready = (models: string[], failure?: unknown) =>
    ({ kind: "ready", provider: row, models: { models, ...(failure !== undefined ? { failure } : {}) } }) as never;

  test("a ready sequence with models and a written record keeps the account (settled, not discarded)", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.create(NEW_KEY);
    const outcome = finishAddAccount(account, { result: ready(["m1", "m2"]) }, LABEL, "deepseek-2");
    expect(outcome).toMatchObject({ kind: "connected", label: LABEL, modelCount: 2 });
    expect(accountIds()).toEqual(["deepseek-2"]);
  });

  // TST-R6-W7-F-001: only a keyless (device login) record is guarded, so only it can be settled.
  test("a kept device-login account is settled: its signal guard is removed, the record stays", () => {
    const before = { term: [...process.listeners("SIGTERM")], hup: [...process.listeners("SIGHUP")] };
    const account = lazyNewAccount("openai-codex", "openai-codex-2", {}, dir, { terminate: () => {} });
    try {
      account.create(); // a device login: a record, no key, guarded
      expect(process.listeners("SIGTERM")).toHaveLength(before.term.length + 1);
      const outcome = finishAddAccount(account, { result: ready(["m1"]) }, LABEL, "openai-codex-2");
      expect(outcome).toMatchObject({ kind: "connected", modelCount: 1 });
      expect(accountIds()).toEqual(["openai-codex-2"]);
      expect(process.listeners("SIGTERM")).toEqual(before.term);
      expect(process.listeners("SIGHUP")).toEqual(before.hup);
    } finally {
      account.settle();
    }
  });

  test("a ready sequence whose record was never written discards and reports not connected", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    expect(finishAddAccount(account, { result: ready(["m1"]) }, LABEL, "deepseek-2")).toEqual({ kind: "failed", text: `${LABEL}: no models returned` });
  });

  test("no models removes the record again", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.create(NEW_KEY);
    expect(finishAddAccount(account, { result: ready([]) }, LABEL, "deepseek-2")).toEqual({ kind: "failed", text: `${LABEL}: no models returned` });
    expect(accountIds()).toEqual([]);
  });

  test("backing out removes the record and carries the notice", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.create();
    const outcome = finishAddAccount(account, { result: { kind: "back", notice: "no key entered" } }, LABEL, "deepseek-2");
    expect(outcome).toEqual({ kind: "back", notice: `${LABEL}: no key entered` });
    expect(accountIds()).toEqual([]);
  });

  test("a removal that fails on top of a failure names the account left behind", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.create();
    const removeSpy = spyOn(accountLayer, "removeProviderAccount").mockImplementation(() => {
      throw new ProviderAccountError("could not remove deepseek-2: read-only");
    });
    try {
      expect(finishAddAccount(account, { result: { kind: "back" } }, LABEL, "deepseek-2")).toEqual({
        kind: "failed",
        text: `${LABEL}: not connected, and could not remove deepseek-2: read-only`,
      });
    } finally {
      removeSpy.mockRestore();
    }
    expect(account.discard()).toBeUndefined();
  });

  test("an account-layer refusal is shown as worded; any other throw is rethrown after the discard", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.create();
    expect(finishAddAccount(account, { threw: { error: new ProviderAccountError("the endpoint could not be saved") } }, LABEL, "deepseek-2")).toEqual({
      kind: "failed",
      text: `${LABEL}: the endpoint could not be saved`,
    });
    expect(accountIds()).toEqual([]);
    const other = lazyNewAccount("deepseek", "deepseek-3", {}, dir); // an id is never reused
    other.create();
    const boom = new TypeError("unexpected");
    expect(() => finishAddAccount(other, { threw: { error: boom } }, LABEL, "deepseek-3")).toThrow(boom);
    expect(accountIds()).toEqual([]);
  });

  test("a throw whose removal fails too names the id to clear", () => {
    const account = lazyNewAccount("deepseek", "deepseek-2", {}, dir);
    account.create();
    const removeSpy = spyOn(accountLayer, "removeProviderAccount").mockImplementation(() => {
      throw new ProviderAccountError("could not remove deepseek-2: read-only");
    });
    try {
      expect(finishAddAccount(account, { threw: { error: new TypeError("x") } }, LABEL, "deepseek-2")).toEqual({
        kind: "failed",
        text: `${LABEL}: could not finish, and could not remove deepseek-2: read-only (keryx providers remove deepseek-2 clears it)`,
      });
    } finally {
      removeSpy.mockRestore();
    }
    account.discard();
  });
});
