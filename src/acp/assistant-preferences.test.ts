// preference_save, preferences_list and preference_remove (AV-6.1, ADR-0006 S2).
//
// Nothing is saved, removed or tightened without the operator's press, in any permission mode; what is stored is exactly
// what the card showed; the second button only tightens; the next turn's context follows; the flag off changes nothing.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SessionFeedDeps } from "../assistant/session-feed";
import { listPending } from "../assistant/broker";
import { renderEscalation } from "../assistant/escalation";
import { PREFERENCE_TEXT_MAX, PREFERENCE_WHY_MAX, PREFERENCES_BLOCK_TITLE, readPreferences, type PreferenceDeps } from "../assistant/preferences";
import type { AssistantRequest } from "../assistant/types";
import type { CardChoice } from "../lib/operator-card";
import { createAssistantSeam } from "./assistant-leg";
import { assistantRightsPath } from "../assistant/paths";
import { loadRights } from "../assistant/rights";
import type { InteractiveTool, InteractiveToolContext } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedRequest } from "../harness/provider/types";
import { preferenceTools, TIGHTEN_CHOICE_ID } from "./assistant-preferences";
import { ACP_PERMISSION_OPTION_IDS, CARD_CHOICE_OPTION_ID } from "./permission";
import { ACP_CLIENT_METHODS } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { callsOf, recordingProvider, removeFixtureFiles, shellHarness, textRound, toolRound, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 60_000;
const TEXT = "Ask me before you run anything in alpha.";
const SAVE = { text: TEXT, why: "the owner said so in this chat", rightsClass: "project-shell" };

let base: string;
let deps: PreferenceDeps & { readonly dir: string };
beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-preference-tools-")));
  deps = { dir: path.join(base, "broker"), env: { KERYX_HOME: path.join(base, "home") } };
});
afterEach(() => {
  removeFixtureFiles();
  rmSync(base, { recursive: true, force: true });
});

const saved = () => readPreferences(deps).preferences.map((preference) => preference.text);
const nothingWritten = () => {
  expect(existsSync(path.join(base, "home"))).toBe(false);
  expect(existsSync(deps.dir) && existsSync(assistantRightsPath(deps.dir))).toBe(false);
  expect(readPreferences(deps)).toEqual({ preferences: [], unused: [] });
};
function rightOf(cls: "project-shell" | "project-write"): string {
  const loaded = loadRights(deps.dir);
  if (!loaded.ok) throw new Error(loaded.detail);
  return loaded.rights.classes[cls] ?? loaded.rights.default;
}

function tools(now?: () => number): { list: InteractiveTool; save: InteractiveTool; remove: InteractiveTool } {
  const [list, save, remove] = preferenceTools(deps, now) as [InteractiveTool, InteractiveTool, InteractiveTool];
  return { list, save, remove };
}
async function cardOf(tool: InteractiveTool, input: Record<string, unknown>) {
  const card = await tool.confirmation?.(input);
  if (card === undefined || "error" in card) throw new Error(`no card: ${JSON.stringify(card)}`);
  return { ...card, token: card.token ?? "" };
}
const press = (token: string, extra: Partial<InteractiveToolContext> = {}): InteractiveToolContext =>
  ({ confirmationToken: token, confirmationVia: "local", ...extra }) as InteractiveToolContext;

describe("the tools", () => {
  test("a save without a card's token, with a foreign one, or approved by a mode writes nothing", async () => {
    const { save } = tools();
    for (const ctx of [undefined, press("made-up"), press((await cardOf(save, SAVE)).token, { confirmationVia: "auto" })]) {
      const out = await save.invoke(SAVE, ctx);
      expect(out.isError).toBe(true);
      expect(out.output).toContain("nothing was saved");
    }
    nothingWritten();
  });

  test("the card shows the exact text that is stored; another text on the same token is refused", async () => {
    const { save } = tools();
    const card = await cardOf(save, { text: "  Use   bun. ", why: " said  so " });
    expect(card.card).toContain("Text: Use bun.");
    expect(card.card).toContain("Why: said so");
    expect(card.choice).toBeUndefined();
    expect((await save.invoke({ text: "Use npm.", why: "said so" }, press(card.token))).isError).toBe(true);
    nothingWritten();
    // The token was spent on the refused call.
    expect((await save.invoke({ text: "Use bun.", why: "said so" }, press(card.token))).isError).toBe(true);
    const again = await cardOf(save, { text: "Use bun.", why: "said so" });
    expect((await save.invoke({ text: "Use bun.", why: "said so" }, press(again.token))).isError).toBe(false);
    expect(saved()).toEqual(["Use bun."]);
  });

  test("the longest text and reason, on a card with a second button, still fit a Telegram message with every button", async () => {
    const { save } = tools();
    const long = (max: number) => "<&> word ".repeat(max).slice(0, max - 1) + "x";
    const input = { text: long(PREFERENCE_TEXT_MAX), why: long(PREFERENCE_WHY_MAX), rightsClass: "review-confirm" };
    const card = await cardOf(save, input);
    const seam = createAssistantSeam({ env: { KERYX_ASSISTANT: "1" }, dir: deps.dir, deadlineMs: 5_000, pollMs: 5 });
    const turn = new AbortController();
    seam?.approvalLeg({ sessionId: "s1", project: base, tool: "preference_save", input: JSON.stringify(input), reason: "r", stateRef: "s1:t", meta: { fingerprint: "f", destructive: false, card: card.card, cardTitle: card.title ?? "", cardChoice: card.choice as CardChoice, untrustedOrigin: true } })(turn.signal, () => true);
    while (listPending(deps.dir).length === 0) await Bun.sleep(5);
    const rendered = renderEscalation(listPending(deps.dir)[0] as AssistantRequest, { reason: "self-request" });
    turn.abort();
    expect(rendered.verbs).toContain("allow");
    expect(rendered.verbs).toContain("alt");
    expect(rendered.text).not.toContain("Call:");
    expect(rendered.text.length).toBeLessThan(4_096);
  });

  test("a declined card and an expired one are worth nothing", async () => {
    let now = 0;
    const { save } = tools(() => now);
    const declined = await cardOf(save, SAVE);
    save.confirmationDeclined?.(declined.token);
    expect((await save.invoke(SAVE, press(declined.token))).isError).toBe(true);
    const old = await cardOf(save, SAVE);
    now = 365 * 24 * 60 * 60_000;
    expect((await save.invoke(SAVE, press(old.token))).isError).toBe(true);
    nothingWritten();
  });

  test("the plain yes saves and leaves the rights file alone; the second yes also sets the class to never", async () => {
    const { save } = tools();
    const card = await cardOf(save, SAVE);
    expect(card.choice).toEqual({ id: TIGHTEN_CHOICE_ID, label: "Save, always ask me: shell commands" });
    expect(card.card.join("\n")).toContain("sets project-shell to never");
    expect((await save.invoke(SAVE, press(card.token))).isError).toBe(false);
    expect(existsSync(assistantRightsPath(deps.dir))).toBe(false);

    const other = { ...SAVE, text: "Never run shell commands on your own." };
    const second = await cardOf(save, other);
    const out = await save.invoke(other, press(second.token, { confirmationChoice: TIGHTEN_CHOICE_ID }));
    expect(JSON.parse(out.output)).toMatchObject({ saved: true, rights: "project-shell now never: the owner is asked" });
    expect(rightOf("project-shell")).toBe("never");
    // Already never: a later card about the same class has nothing left to offer.
    expect((await cardOf(save, { ...SAVE, text: "One more." })).choice).toBeUndefined();
  });

  test("a second yes on a card that named no class changes no right", async () => {
    const { save } = tools();
    const input = { text: "Use bun.", why: "said so" };
    const out = await save.invoke(input, press((await cardOf(save, input)).token, { confirmationChoice: TIGHTEN_CHOICE_ID }));
    expect(out.isError).toBe(false);
    expect(existsSync(assistantRightsPath(deps.dir))).toBe(false);
  });

  test("a value, a floor class or a second copy of a preference is refused before a card is shown", async () => {
    const { save } = tools();
    for (const rightsClass of ["publish", "destructive", "answer", "project-shell=answer", 1]) {
      expect(await save.confirmation?.({ ...SAVE, rightsClass })).toHaveProperty("error");
    }
    await save.invoke(SAVE, press((await cardOf(save, SAVE)).token));
    expect(await save.confirmation?.(SAVE)).toHaveProperty("error");
  });

  test("the list names each preference's source; remove takes its own card showing the text", async () => {
    const { list, save, remove } = tools();
    await save.invoke(SAVE, press((await cardOf(save, SAVE)).token, { confirmationCard: { requestId: "req-7", where: "telegram" } }));
    const [row] = (JSON.parse((await list.invoke({})).output) as { preferences: { id: string }[] }).preferences;
    expect(row).toMatchObject({ text: TEXT, why: SAVE.why, source: { confirmedBy: "owner", card: "req-7", where: "telegram" } });
    const id = row?.id ?? "";

    expect((await remove.invoke({ id })).isError).toBe(true);
    const card = await cardOf(remove, { id });
    expect(card.card).toContain(`Text: ${TEXT}`);
    expect((await remove.invoke({ id }, press(card.token, { confirmationVia: "auto" }))).isError).toBe(true);
    expect(saved()).toEqual([TEXT]);
    expect((await remove.invoke({ id }, press((await cardOf(remove, { id })).token))).isError).toBe(false);
    expect(saved()).toEqual([]);
    expect(await remove.confirmation?.({ id })).toHaveProperty("error");
  });
});

// ---------------------------------------------------------------------------
// The server wiring
// ---------------------------------------------------------------------------

function wire(rounds: readonly Round[], flag = "1"): { h: ShellHarness; requests: NormalizedRequest[] } {
  const configDir = path.join(base, "config");
  mkdirSync(configDir, { recursive: true });
  const { provider, requests } = recordingProvider(rounds);
  const NO_FEED: SessionFeedDeps = { remote: () => [], leases: () => [], presence: () => [] };
  const h = shellHarness({
    serverOptions: {
      profile: "assistant",
      provider,
      assistantWorkspace: path.join(base, "assistant"),
      shellConfigDir: configDir,
      assistantSessionFeed: NO_FEED,
      assistant: { dir: deps.dir, env: { ...deps.env, KERYX_ASSISTANT_PREFERENCES: flag } },
    },
  });
  return { h, requests };
}

async function drive(h: ShellHarness, sessionId: string, text: string, optionId: string): Promise<Frame[]> {
  const start = h.frames.length;
  const promptId = h.prompt(sessionId, text);
  const asks: Frame[] = [];
  for (;;) {
    const next = await h.waitFor(
      (f) => (f.id === promptId && f.method === undefined) || (f.method === ACP_CLIENT_METHODS.sessionRequestPermission && !asks.some((ask) => ask.id === f.id) && h.frames.indexOf(f) >= start),
    );
    if (next.method === undefined) return asks;
    asks.push(next);
    h.respond(next.id, { result: { outcome: { outcome: "selected", optionId } } });
  }
}

const systemOf = (request: NormalizedRequest | undefined): string => JSON.stringify(request);
const outputOf = (h: ShellHarness, name: string): string => callsOf(h.frames, name).updates.map((u) => String(u.rawOutput ?? "")).join("\n");

describe("wire", () => {
  for (const mode of ["ask", "trust", "auto"]) {
    test(`mode ${mode}: the save waits for the card; declined, nothing is written`, async () => {
      const { h, requests } = wire([toolRound("c1", "preference_save", SAVE), textRound("Not saved."), textRound("Hi.")]);
      try {
        await h.initialize();
        const { sessionId } = await h.newSession();
        const set = h.request("session/set_mode", { sessionId, modeId: mode });
        expect((await h.waitFor((f) => f.id === set)).error).toBeUndefined();
        const asks = await drive(h, sessionId, "remember that", ACP_PERMISSION_OPTION_IDS.rejectOnce);
        expect(asks).toHaveLength(1);
        expect(JSON.stringify(asks[0]?.params)).toContain(`Text: ${TEXT}`);
        nothingWritten();
        await drive(h, sessionId, "hello", ACP_PERMISSION_OPTION_IDS.rejectOnce);
        expect(systemOf(requests.at(-1))).not.toContain(PREFERENCES_BLOCK_TITLE);
      } finally {
        await h.end();
      }
    }, TIMEOUT_MS);
  }

  test("the second button saves and tightens; the next turn reads the block; a removal is out of the turn after it", async () => {
    const removal: { id: string } = { id: "" };
    const rounds = [toolRound("c1", "preference_save", SAVE), textRound("Saved."), textRound("Hi.")];
    const { h, requests } = wire(rounds);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const [ask] = await drive(h, sessionId, "remember that", CARD_CHOICE_OPTION_ID);
      const options = (ask?.params as { options: { optionId: string; name: string; kind: string }[] }).options;
      expect(options.map(({ optionId, kind }) => [optionId, kind])).toEqual([
        [ACP_PERMISSION_OPTION_IDS.allowOnce, "allow_once"],
        [CARD_CHOICE_OPTION_ID, "allow_once"],
        [ACP_PERMISSION_OPTION_IDS.rejectOnce, "reject_once"],
        [ACP_PERMISSION_OPTION_IDS.rejectAlways, "reject_always"],
      ]);
      expect(options[1]?.name).toBe("Save, always ask me: shell commands");
      expect(outputOf(h, "preference_save")).toContain('"saved":true');
      expect(saved()).toEqual([TEXT]);
      expect(rightOf("project-shell")).toBe("never");
      // The turn that saved it was built before the press.
      expect(systemOf(requests[0])).not.toContain(PREFERENCES_BLOCK_TITLE);
      await drive(h, sessionId, "hello", ACP_PERMISSION_OPTION_IDS.rejectOnce);
      expect(systemOf(requests.at(-1))).toContain(PREFERENCES_BLOCK_TITLE);
      expect(systemOf(requests.at(-1))).toContain(`- ${TEXT} [pref-`);
      removal.id = readPreferences(deps).preferences[0]?.id ?? "";
    } finally {
      await h.end();
    }

    const second = wire([toolRound("c1", "preference_remove", removal), textRound("Removed."), textRound("Hi.")]);
    try {
      await second.h.initialize();
      const { sessionId } = await second.h.newSession();
      expect(await drive(second.h, sessionId, "forget that", ACP_PERMISSION_OPTION_IDS.allowOnce)).toHaveLength(1);
      expect(systemOf(second.requests[0])).toContain(PREFERENCES_BLOCK_TITLE);
      await drive(second.h, sessionId, "hello", ACP_PERMISSION_OPTION_IDS.rejectOnce);
      expect(systemOf(second.requests.at(-1))).not.toContain(PREFERENCES_BLOCK_TITLE);
      // Removing a preference gives no right back.
      expect(rightOf("project-shell")).toBe("never");
    } finally {
      await second.h.end();
    }
  }, TIMEOUT_MS);

  test("the plain yes on a card with a second button does not tighten", async () => {
    const { h } = wire([toolRound("c1", "preference_save", SAVE), textRound("Saved.")]);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      await drive(h, sessionId, "remember that", ACP_PERMISSION_OPTION_IDS.allowOnce);
      expect(saved()).toEqual([TEXT]);
      expect(existsSync(assistantRightsPath(deps.dir))).toBe(false);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("flag off: no tool, no file, and the same prompt whether or not preferences are saved", async () => {
    const promptOf = async (flag: string): Promise<{ system: string; names: string[] }> => {
      const { h, requests } = wire([textRound("Hi.")], flag);
      try {
        await h.initialize();
        const { sessionId } = await h.newSession();
        await drive(h, sessionId, "hello", ACP_PERMISSION_OPTION_IDS.rejectOnce);
        const request = requests[0] as NormalizedRequest;
        // The only part of the prompt that differs per session.
        const system = request.systemInstruction.replace(/(control nudge · )[A-Za-z0-9_-]+/g, "$1<nonce>");
        return { system, names: (request.tools ?? []).map((tool) => tool.name) };
      } finally {
        await h.end();
      }
    };
    const off = await promptOf("");
    expect(existsSync(path.join(base, "home"))).toBe(false);
    expect(existsSync(deps.dir) ? readdirSync(deps.dir) : []).not.toContain("preferences.json");
    const on = await promptOf("1");
    expect(on.names.filter((name) => !off.names.includes(name)).sort()).toEqual(["preference_remove", "preference_save", "preferences_list"]);
    // With nothing saved, the system text is the same with the flag on.
    expect(on.system).toBe(off.system);

    const { save } = tools();
    await save.invoke(SAVE, press((await cardOf(save, SAVE)).token));
    const offWithSaved = await promptOf("0");
    expect(offWithSaved).toEqual(off);
  }, TIMEOUT_MS);
});
