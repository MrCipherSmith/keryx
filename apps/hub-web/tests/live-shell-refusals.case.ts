import { describe, expect, it } from "vitest";
import { LIVE_SHELL_CONTROL_REFUSALS } from "../../../src/hub/remote-v2/live-shells";
import { LIVE_SHELL_REFUSAL_CODES } from "../src/features/remote/live-shells";
import en from "../src/i18n/remote.en";
import ru from "../src/i18n/remote.ru";

describe("the live-shell refusals the page knows are the Hub's", () => {
  // The Hub answers its own list on a refused write, and `session-author-required` to a reader who is not the author.
  const hub = [...Object.keys(LIVE_SHELL_CONTROL_REFUSALS), "session-author-required"].sort();

  it("knows every code the Hub refuses control with, and no other", () => {
    expect(Object.keys(LIVE_SHELL_REFUSAL_CODES).sort()).toEqual(hub);
  });

  it("has a text for every code in both languages", () => {
    for (const catalog of [en, ru]) {
      const texts = (catalog as unknown as { liveShells: { refused: Record<string, string> } }).liveShells.refused;
      expect(Object.keys(texts).sort()).toEqual(hub);
      for (const code of hub) expect(texts[code]!.length).toBeGreaterThan(20);
    }
  });
});
