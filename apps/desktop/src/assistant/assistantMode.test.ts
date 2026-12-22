import { describe, expect, test } from "bun:test";
import { assistantModeToApply, readChosenAssistantMode, rememberAssistantMode } from "./assistantMode";

const modes = (currentModeId: string) => ({ currentModeId, availableModes: [{ id: "ask" }, { id: "trust" }, { id: "auto" }] });

describe("assistant permission mode", () => {
  test("a session that opens in Auto is moved to trust", () => {
    expect(assistantModeToApply(modes("auto"), undefined)).toBe("trust");
    expect(assistantModeToApply(modes("ask"), undefined)).toBe("trust");
  });
  test("a session already in trust is left alone", () => {
    expect(assistantModeToApply(modes("trust"), undefined)).toBeUndefined();
  });
  test("the operator's choice wins over the default", () => {
    expect(assistantModeToApply(modes("trust"), "auto")).toBe("auto");
    expect(assistantModeToApply(modes("auto"), "auto")).toBeUndefined();
  });
  test("a mode the server does not offer is not asked for", () => {
    expect(assistantModeToApply({ currentModeId: "auto", availableModes: [{ id: "auto" }] }, undefined)).toBeUndefined();
    expect(assistantModeToApply(undefined, undefined)).toBeUndefined();
  });
  test("the choice is remembered through the storage", () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(readChosenAssistantMode(storage)).toBeUndefined();
    rememberAssistantMode("ask", storage);
    expect(readChosenAssistantMode(storage)).toBe("ask");
  });
});
