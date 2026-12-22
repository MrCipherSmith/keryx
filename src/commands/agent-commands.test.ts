import { describe, expect, test } from "bun:test";
import {
  AGENT_SLASH_COMMANDS,
  DELEGATE_USAGE,
  SHELL_MODES,
  commandsForMode,
  describeCommand,
  describeUnavailableCommand,
  filterCommands,
  findAgentCommand,
  isCommandInMode,
  parseDelegateCommand,
  removedCommandHint,
  renderCommandHelp,
} from "./agent-commands";

// SLATE-15 (flow 161, T10 — AC1/AC2): `/goal` is added to the registry
// AGENT_ONLY (mirrors `/expand`/`/think`/`/copy` — deterministic entry is a
// TUI/readline agent-mode concept, not a chat-mode one), positioned right
// after `/new` (session-lifecycle grouping: `/new`, `/goal`, `/resume`,
// `/sessions`). RED until T11 adds this entry — the exact-order lists below
// (and `filterCommands("/", "agent")`, further down this file) are the
// pinned target shape, not yet true of the real registry.
test("AGENT_SLASH_COMMANDS lists the expected commands", () => {
  expect(AGENT_SLASH_COMMANDS.map((c) => c.name)).toEqual([
    "/help",
    "/model",
    "/models",
    "/connect",
    "/search-provider",
    "/search-connect",
    "/think",
    "/expand",
    "/copy",
    "/new",
    "/goal",
    "/resume",
    "/sessions",
    "/status",
    "/flows",
    "/task",
    "/doctor",
    "/setup",
    "/ac",
    "/workspace",
    "/review",
    "/reviews",
    "/remote-control",
    "/history",
    "/channels",
    "/intake",
    "/rendering",
    "/remote-policy",
    "/trail",
    "/notes",
    "/diag",
    "/assistant",
    "/product",
    "/governance",
    "/triggers",
    "/routing",
    "/schedule",
    "/schedules",
    "/autoreview",
    "/approvals",
    "/permissions",
    "/decisions",
    "/integrate",
    "/ci",
    "/conform",
    "/risk",
    "/scenarios",
    "/jevrules",
    "/staledocs",
    "/flow",
    "/opencomments",
    "/contract",
    "/triage",
    "/guard",
    "/route",
    "/editguard",
    "/projectctx",
    "/ref",
    "/ref-list",
    "/add-ref",
    "/ref-remove",
    "/external",
    "/external-agents",
    "/external-diff",
    "/jevprofile",
    "/mcp",
    "/compact",
    "/rewind",
    "/theme",
    "/settings",
    "/game",
    "/mode",
    "/reasoning",
    "/plan",
    "/clear",
    "/interrupt",
    "/queue",
    "/delegate",
    "/tasks",
    "/demote",
    "/bus",
    "/exit",
  ]);
});

test("SLATE-15: /goal is agent-only (deterministic entry has no chat-mode meaning)", () => {
  const goal = AGENT_SLASH_COMMANDS.find((c) => c.name === "/goal");
  expect(goal).toBeDefined();
  expect(goal?.modes).toEqual(["agent"]);
  expect(goal && goal.description.length).toBeGreaterThan(0);
});

test("SLATE-15: findAgentCommand resolves /goal (with args) in agent mode, never in chat mode", () => {
  expect(findAgentCommand("/goal do the thing --workspace w1", "agent")?.name).toBe("/goal");
  expect(findAgentCommand("/goal", "chat")).toBeUndefined();
});

test("SLATE-15: filterCommands('/g', 'agent') resolves to /goal, /governance, /guard and /game (registry order)", () => {
  // Flow 329: `/guard` (registry order between /conform and /mcp) also
  // starts with "g" and now appears in this prefix match.
  expect(filterCommands("/g", "agent").map((c) => c.name)).toEqual(["/goal", "/governance", "/guard", "/game"]);
});

test("filterCommands: a trailing space after a fully-typed command name matches nothing (the composer dropdown must not stay open once the user is typing arguments)", () => {
  // A `.trim()`'d query would still equal "/goal", the bare command name —
  // that kept the TUI `/`-dropdown reopening itself every time a command with
  // required arguments (`/goal <text>`) was accepted, since the composer
  // value right after acceptance IS "/goal " (name + one trailing space).
  expect(filterCommands("/goal ", "agent")).toEqual([]);
  expect(filterCommands("/goal", "agent").map((c) => c.name)).toEqual(["/goal"]);
});

test("flow 167: /queue is agent-only (main-queue remove/edit/force has no chat-mode meaning)", () => {
  const queue = AGENT_SLASH_COMMANDS.find((c) => c.name === "/queue");
  expect(queue).toBeDefined();
  expect(queue?.modes).toEqual(["agent"]);
  expect(queue && queue.description.length).toBeGreaterThan(0);
});

test("flow 167: findAgentCommand resolves /queue (with args) in agent mode, never in chat mode", () => {
  expect(findAgentCommand("/queue remove 2", "agent")?.name).toBe("/queue");
  expect(findAgentCommand("/queue", "chat")).toBeUndefined();
});

test("flow 167: filterCommands('/q', 'agent') resolves to /queue", () => {
  expect(filterCommands("/q", "agent").map((c) => c.name)).toEqual(["/queue"]);
});

test("flow 374: /settings is agent-only, resolves with args in agent mode and never in chat mode", () => {
  const settings = AGENT_SLASH_COMMANDS.find((c) => c.name === "/settings");
  expect(settings?.modes).toEqual(["agent"]);
  expect(findAgentCommand("/settings", "agent")?.name).toBe("/settings");
  expect(findAgentCommand("/settings", "chat")).toBeUndefined();
  expect(filterCommands("/sett", "agent").map((c) => c.name)).toEqual(["/settings"]);
  expect(filterCommands("/sett", "chat")).toEqual([]);
});

test("every command declares at least one mode, and every mode resolves a description", () => {
  for (const command of AGENT_SLASH_COMMANDS) {
    expect(command.modes.length).toBeGreaterThan(0);
    for (const mode of command.modes) {
      expect(SHELL_MODES).toContain(mode);
      expect(describeCommand(command, mode).length).toBeGreaterThan(0);
    }
  }
});

test("commandsForMode: agent lists its commands in stable order", () => {
  expect(commandsForMode("agent").map((c) => c.name)).toEqual([
    "/help",
    "/model",
    "/connect",
    "/search-provider",
    "/search-connect",
    "/think",
    "/expand",
    "/copy",
    "/new",
    "/goal",
    "/resume",
    "/sessions",
    "/status",
    "/flows",
    "/task",
    "/doctor",
    "/setup",
    "/ac",
    "/workspace",
    "/review",
    "/reviews",
    "/remote-control",
    "/history",
    "/channels",
    "/intake",
    "/rendering",
    "/remote-policy",
    "/trail",
    "/notes",
    "/diag",
    "/assistant",
    "/product",
    "/governance",
    "/triggers",
    "/routing",
    "/schedule",
    "/schedules",
    "/autoreview",
    "/approvals",
    "/permissions",
    "/decisions",
    "/integrate",
    "/ci",
    "/conform",
    "/risk",
    "/scenarios",
    "/jevrules",
    "/staledocs",
    "/flow",
    "/opencomments",
    "/contract",
    "/triage",
    "/guard",
    "/route",
    "/editguard",
    "/projectctx",
    "/ref",
    "/ref-list",
    "/add-ref",
    "/ref-remove",
    "/external",
    "/external-agents",
    "/external-diff",
    "/jevprofile",
    "/mcp",
    "/compact",
    "/rewind",
    "/theme",
    "/settings",
    "/game",
    "/mode",
    "/reasoning",
    "/plan",
    "/clear",
    "/interrupt",
    "/queue",
    "/delegate",
    "/tasks",
    "/demote",
    "/bus",
    "/exit",
  ]);
});

test("commandsForMode: chat gets its commands and none of the agent-only trio", () => {
  const chat = commandsForMode("chat").map((c) => c.name);
  expect(chat).toEqual([
    "/help",
    "/model",
    "/models",
    "/connect",
    "/new",
    "/status",
    "/flows",
    "/doctor",
    "/setup",
    "/history",
    "/compact",
    "/theme",
    "/clear",
    "/bus",
    "/exit",
  ]);
  expect(chat).not.toContain("/think");
  expect(chat).not.toContain("/expand");
  expect(chat).not.toContain("/copy");
});

// Flow 273 (agent bus P2): /bus is a presence/messaging command, not a tool,
// so it is available in both modes exactly like /status and /flows above.
test("/bus is available in both modes", () => {
  const bus = AGENT_SLASH_COMMANDS.find((c) => c.name === "/bus");
  expect(bus?.modes).toEqual(["chat", "agent"]);
  expect(findAgentCommand("/bus", "chat")?.name).toBe("/bus");
  expect(findAgentCommand("/bus @release hi", "agent")?.name).toBe("/bus");
});

test("/status and /flows are available in both modes; old aliases are gone", () => {
  for (const name of ["/status", "/flows"]) {
    const command = AGENT_SLASH_COMMANDS.find((c) => c.name === name);
    expect(command?.modes).toEqual(["chat", "agent"]);
    expect(findAgentCommand(name, "chat")?.name).toBe(name);
    expect(findAgentCommand(name, "agent")?.name).toBe(name);
  }
  expect(findAgentCommand("/session-info", "agent")).toBeUndefined();
  expect(findAgentCommand("/info", "agent")).toBeUndefined();
});

test("/expand, /think and /copy are agent-only; /models is chat-only; /connect is available in both modes", () => {
  for (const name of ["/expand", "/think", "/copy"]) {
    const command = AGENT_SLASH_COMMANDS.find((c) => c.name === name);
    expect(command?.modes).toEqual(["agent"]);
  }
  for (const name of ["/models"]) {
    const command = AGENT_SLASH_COMMANDS.find((c) => c.name === name);
    expect(command?.modes).toEqual(["chat"]);
  }
  const connect = AGENT_SLASH_COMMANDS.find((c) => c.name === "/connect");
  expect(connect?.modes).toEqual(["chat", "agent"]);
});

// Flow 471 (AC1): the add/reconfigure command was folded into `/connect`.
// The removed name is built from parts so this file names it nowhere literally.
describe("the removed provider command (flow 471, AC1)", () => {
  const removed = `/${"provider"}`;

  test("is not registered in any mode and does not resolve", () => {
    expect(AGENT_SLASH_COMMANDS.some((c) => c.name === removed)).toBe(false);
    expect(findAgentCommand(removed, "agent")).toBeUndefined();
    expect(findAgentCommand(removed, "chat")).toBeUndefined();
    expect(filterCommands(removed, "agent")).toEqual([]);
    expect(filterCommands(removed, "chat")).toEqual([]);
  });

  test("falls through to Unknown command, with a /connect hint", () => {
    const hint = removedCommandHint(`${removed} openai`);
    expect(hint).toContain("/connect");
    expect(removedCommandHint("/connect")).toBeUndefined();
    expect(removedCommandHint("/nope")).toBeUndefined();
  });
});

test("/model and /connect carry PER-MODE descriptions, not one flattened entry (R4)", () => {
  const model = AGENT_SLASH_COMMANDS.find((c) => c.name === "/model");
  const connect = AGENT_SLASH_COMMANDS.find((c) => c.name === "/connect");
  expect(model).toBeDefined();
  expect(connect).toBeDefined();
  if (model === undefined || connect === undefined) {
    return;
  }
  expect(describeCommand(model, "chat")).not.toBe(describeCommand(model, "agent"));
  expect(describeCommand(connect, "chat")).not.toBe(describeCommand(connect, "agent"));
  // chat's /model takes an argument and opens no picker; the TUI's opens one.
  expect(describeCommand(model, "chat")).toContain("<name>");
  expect(describeCommand(model, "agent")).toContain("picker");
  // chat's /connect is a connected-only switch; agent wording names the two tabs.
  expect(describeCommand(connect, "chat")).toContain("connected");
  expect(describeCommand(connect, "agent")).toContain("Connected");
  expect(describeCommand(connect, "agent")).toContain("Add provider");
});

test("isCommandInMode reflects the declared modes", () => {
  const expand = AGENT_SLASH_COMMANDS.find((c) => c.name === "/expand");
  expect(expand).toBeDefined();
  if (expand === undefined) {
    return;
  }
  expect(isCommandInMode(expand, "agent")).toBe(true);
  expect(isCommandInMode(expand, "chat")).toBe(false);
});

test("filterCommands: `/` returns all of the mode's commands", () => {
  expect(filterCommands("/", "agent").map((c) => c.name)).toEqual([
    "/help",
    "/model",
    "/connect",
    "/search-provider",
    "/search-connect",
    "/think",
    "/expand",
    "/copy",
    "/new",
    "/goal",
    "/resume",
    "/sessions",
    "/status",
    "/flows",
    "/task",
    "/doctor",
    "/setup",
    "/ac",
    "/workspace",
    "/review",
    "/reviews",
    "/remote-control",
    "/history",
    "/channels",
    "/intake",
    "/rendering",
    "/remote-policy",
    "/trail",
    "/notes",
    "/diag",
    "/assistant",
    "/product",
    "/governance",
    "/triggers",
    "/routing",
    "/schedule",
    "/schedules",
    "/autoreview",
    "/approvals",
    "/permissions",
    "/decisions",
    "/integrate",
    "/ci",
    "/conform",
    "/risk",
    "/scenarios",
    "/jevrules",
    "/staledocs",
    "/flow",
    "/opencomments",
    "/contract",
    "/triage",
    "/guard",
    "/route",
    "/editguard",
    "/projectctx",
    "/ref",
    "/ref-list",
    "/add-ref",
    "/ref-remove",
    "/external",
    "/external-agents",
    "/external-diff",
    "/jevprofile",
    "/mcp",
    "/compact",
    "/rewind",
    "/theme",
    "/settings",
    "/game",
    "/mode",
    "/reasoning",
    "/plan",
    "/clear",
    "/interrupt",
    "/queue",
    "/delegate",
    "/tasks",
    "/demote",
    "/bus",
    "/exit",
  ]);
  expect(filterCommands("/", "chat").map((c) => c.name)).toEqual([
    "/help",
    "/model",
    "/models",
    "/connect",
    "/new",
    "/status",
    "/flows",
    "/doctor",
    "/setup",
    "/history",
    "/compact",
    "/theme",
    "/clear",
    "/bus",
    "/exit",
  ]);
});

test("filterCommands: prefix narrows the set (agent)", () => {
  expect(filterCommands("/h", "agent").map((c) => c.name)).toEqual(["/help", "/history"]);
  expect(filterCommands("/c", "agent").map((c) => c.name)).toEqual([
    "/connect",
    "/copy",
    "/channels",
    "/ci",
    "/conform",
    "/contract",
    "/compact",
    "/clear",
  ]);
  expect(filterCommands("/e", "agent").map((c) => c.name)).toEqual(["/expand", "/editguard", "/external", "/external-agents", "/external-diff", "/exit"]);
  expect(filterCommands("/co", "agent").map((c) => c.name)).toEqual([
    "/connect",
    "/copy",
    "/conform",
    "/contract",
    "/compact",
  ]);
  expect(filterCommands("/m", "agent").map((c) => c.name)).toEqual(["/model", "/mcp", "/mode"]);
  expect(filterCommands("/re", "agent").map((c) => c.name)).toEqual(["/resume", "/review", "/reviews", "/remote-control", "/rendering", "/remote-policy", "/ref", "/ref-list", "/ref-remove", "/rewind", "/reasoning"]);
  // `/integrate` shares this prefix with `/interrupt` — a cost of the name
  // chosen for the MCP publisher view. Unlike `/mcp` vs `/mcps` the two are
  // plainly different words and the completion menu shows both, so the prefix
  // is ambiguous rather than dangerous. Pinned so the pair is a decision on
  // record, not a surprise the next person rediscovers at the prompt.
  expect(filterCommands("/int", "agent").map((c) => c.name)).toEqual([
    "/intake",
    "/integrate",
    "/interrupt",
  ]);
  expect(filterCommands("/s", "agent").map((c) => c.name)).toEqual([
    "/search-provider",
    "/search-connect",
    "/sessions",
    "/status",
    "/setup",
    "/schedule",
    "/schedules",
    "/scenarios",
    "/staledocs",
    "/settings",
  ]);
  expect(filterCommands("/i", "agent").map((c) => c.name)).toEqual([
    "/intake",
    "/integrate",
    "/interrupt",
  ]);
  expect(filterCommands("/f", "agent").map((c) => c.name)).toEqual(["/flows", "/flow"]);
  expect(filterCommands("/n", "agent").map((c) => c.name)).toEqual(["/new", "/notes"]);
  expect(filterCommands("/comp", "agent").map((c) => c.name)).toEqual(["/compact"]);
});

test("filterCommands: prefix narrows the set (chat)", () => {
  expect(filterCommands("/m", "chat").map((c) => c.name)).toEqual(["/model", "/models"]);
  expect(filterCommands("/p", "chat").map((c) => c.name)).toEqual([]);
  expect(filterCommands("/p", "agent").map((c) => c.name)).toEqual(["/product", "/permissions", "/projectctx", "/plan"]);
  expect(filterCommands("/e", "chat").map((c) => c.name)).toEqual(["/exit"]);
  expect(filterCommands("/c", "chat").map((c) => c.name)).toEqual([
    "/connect",
    "/compact",
    "/clear",
  ]);
  expect(filterCommands("/s", "chat").map((c) => c.name)).toEqual(["/status", "/setup"]);
  expect(filterCommands("/f", "chat").map((c) => c.name)).toEqual(["/flows"]);
  expect(filterCommands("/re", "chat")).toEqual([]);
});

test("filterCommands: options carry the mode's own wording", () => {
  const chatModel = filterCommands("/model", "chat")[0];
  const agentModel = filterCommands("/model", "agent")[0];
  expect(chatModel?.description).toContain("<name>");
  expect(agentModel?.description).toContain("picker");
});

test("filterCommands: no match → empty; non-slash → empty", () => {
  expect(filterCommands("/zzz", "agent")).toEqual([]);
  expect(filterCommands("hello", "agent")).toEqual([]);
  expect(filterCommands("", "agent")).toEqual([]);
  expect(filterCommands("/zzz", "chat")).toEqual([]);
});

test("findAgentCommand resolves the first token, aliases /quit to /exit", () => {
  expect(findAgentCommand("/clear", "agent")?.name).toBe("/clear");
  expect(findAgentCommand("/help extra args", "agent")?.name).toBe("/help");
  expect(findAgentCommand("/quit", "agent")?.name).toBe("/exit");
  expect(findAgentCommand("/quit", "chat")?.name).toBe("/exit");
  expect(findAgentCommand("/nope", "agent")).toBeUndefined();
  expect(findAgentCommand("just text", "agent")).toBeUndefined();
});

test("findAgentCommand is mode-scoped: another mode's command does NOT resolve", () => {
  expect(findAgentCommand("/expand", "agent")?.name).toBe("/expand");
  expect(findAgentCommand("/expand", "chat")).toBeUndefined();
  expect(findAgentCommand("/models", "chat")?.name).toBe("/models");
  expect(findAgentCommand("/models", "agent")).toBeUndefined();
});

test("describeUnavailableCommand explains a wrong-mode command and stays quiet otherwise", () => {
  const message = describeUnavailableCommand("/expand", "chat");
  expect(message).toBeDefined();
  expect(message).toContain("/expand");
  expect(message).toContain("agent mode");
  expect(message).toContain("chat mode");
  expect(describeUnavailableCommand("/models", "agent")).toContain("chat mode");
  // Available here, or not a command at all → nothing to explain.
  expect(describeUnavailableCommand("/expand", "agent")).toBeUndefined();
  expect(describeUnavailableCommand("/help", "chat")).toBeUndefined();
  expect(describeUnavailableCommand("/nope", "chat")).toBeUndefined();
  expect(describeUnavailableCommand("just text", "chat")).toBeUndefined();
});

test("renderCommandHelp lists the mode's commands with the mode's descriptions", () => {
  const chat = renderCommandHelp("chat");
  expect(chat.startsWith("Commands:\n")).toBe(true);
  for (const option of commandsForMode("chat")) {
    expect(chat).toContain(option.name);
    expect(chat).toContain(option.description);
  }
  expect(chat).not.toContain("/expand");
  const agent = renderCommandHelp("agent");
  expect(agent).toContain("/expand");
  expect(agent).toContain("/connect");
});

test("renderCommandHelp `only` restricts the list to a surface's subset", () => {
  const help = renderCommandHelp("agent", ["/help", "/expand"]);
  expect(help).toContain("/help");
  expect(help).toContain("/expand");
  expect(help).not.toContain("/compact");
});

test("AC9: renderCommandHelp renders multi-line descriptions with hanging indent matching description column", () => {
  const help = renderCommandHelp("agent", ["/model"]);
  const lines = help.trim().split("\n");
  expect(lines[0]).toBe("Commands:");
  expect(lines[1]?.startsWith("  /model")).toBe(true);

  // When rendered with narrow maxColumns that forces wrapping:
  const narrow = renderCommandHelp("agent", ["/model"], 35);
  const narrowLines = narrow.trim().split("\n").slice(1);
  expect(narrowLines.length).toBeGreaterThan(1);
  const firstCol = narrowLines[0]!.indexOf("Switch");
  // Continuation lines must indent exactly to match description column
  for (let i = 1; i < narrowLines.length; i++) {
    const line = narrowLines[i]!;
    const descStart = line.search(/\S/);
    expect(descStart).toBe(firstCol);
  }
});

test("renderCommandHelp never leaves trailing whitespace, wrapped or not", () => {
  for (const help of [renderCommandHelp("agent"), renderCommandHelp("agent", undefined, 60)]) {
    for (const line of help.split("\n")) {
      expect(line).toBe(line.trimEnd());
    }
  }
});


// --- /delegate (flow 176 T18) ----------------------------------------------
// Package: docs/requirements/keryx-external-agent-runtime §8.2, prd R25.
// Pure parsing against the registry TABLE — nothing here starts a process.

test("parseDelegateCommand: agent plus task", () => {
  expect(parseDelegateCommand("codex-cli find the flaky test")).toEqual({
    ok: true,
    agentId: "codex-cli",
    task: "find the flaky test",
  });
});

test("parseDelegateCommand: the task keeps its own whitespace and newlines", () => {
  const parsed = parseDelegateCommand("claude-cli look at  src/a.ts\nand src/b.ts");
  expect(parsed).toEqual({ ok: true, agentId: "claude-cli", task: "look at  src/a.ts\nand src/b.ts" });
});

test("parseDelegateCommand: an empty tail shows the usage line", () => {
  const parsed = parseDelegateCommand("   ");
  expect(parsed.ok).toBe(false);
  if (parsed.ok) return;
  expect(parsed.reason).toContain("/delegate <agent> <task>");
});

test("parseDelegateCommand: an agent with no task is refused, never dispatched", () => {
  // Guessing which half the operator meant would spend real subscription quota
  // on a one-word task.
  const parsed = parseDelegateCommand("codex-cli");
  expect(parsed.ok).toBe(false);
  if (parsed.ok) return;
  expect(parsed.reason).toContain("both an agent and a task");
});

test("parseDelegateCommand: an unknown agent points at `keryx agents external list`", () => {
  const parsed = parseDelegateCommand("gpt-cli do the thing");
  expect(parsed.ok).toBe(false);
  if (parsed.ok) return;
  expect(parsed.reason).toContain('unknown external agent "gpt-cli"');
  expect(parsed.reason).toContain("keryx agents external list");
});

test("parseDelegateCommand: a short name resolves to the registry id (flow 373)", () => {
  expect(parseDelegateCommand("claude do x")).toEqual({ ok: true, agentId: "claude-cli", task: "do x" });
  expect(parseDelegateCommand("Codex do x")).toEqual({ ok: true, agentId: "codex-cli", task: "do x" });
  expect(parseDelegateCommand("agy do x")).toEqual({ ok: true, agentId: "antigravity-cli", task: "do x" });
  expect(parseDelegateCommand("antigravity do x")).toEqual({ ok: true, agentId: "antigravity-cli", task: "do x" });
});

test("parseDelegateCommand: an unknown name is still refused with the list of known agents, naming what was typed", () => {
  const parsed = parseDelegateCommand("nonexistent x");
  expect(parsed.ok).toBe(false);
  if (!parsed.ok) {
    expect(parsed.reason).toContain('"nonexistent"');
    expect(parsed.reason).toContain("claude-cli");
    expect(parsed.reason).toContain("codex-cli");
  }
});

test("the /delegate usage names the short forms and the enable command (flow 373, AC6)", () => {
  expect(DELEGATE_USAGE).toContain("/delegate claude");
  expect(DELEGATE_USAGE).toContain("/external-agents on");
});

test("/external-agents is agent-mode only and its description says it is not /external (flow 373, AC6)", () => {
  const entry = AGENT_SLASH_COMMANDS.find((c) => c.name === "/external-agents");
  expect(entry).toBeDefined();
  expect(findAgentCommand("/external-agents on", "agent")?.name).toBe("/external-agents");
  expect(findAgentCommand("/external-agents on", "chat")).toBeUndefined();
  expect(describeCommand(entry!, "agent")).toContain("not /external");
  // The prefix match must not steal `/external on` from `/external`.
  expect(findAgentCommand("/external on", "agent")?.name).toBe("/external");
});

test("/delegate is agent-mode only and its help text names both arguments", () => {
  const entry = AGENT_SLASH_COMMANDS.find((c) => c.name === "/delegate");
  expect(entry).toBeDefined();
  expect(entry?.modes).toEqual(["agent"]);
  expect(describeCommand(entry!, "agent")).toContain("/delegate <agent> <task>");
  expect(findAgentCommand("/delegate codex-cli hi", "agent")?.name).toBe("/delegate");
  expect(findAgentCommand("/delegate codex-cli hi", "chat")).toBeUndefined();
  expect(describeUnavailableCommand("/delegate codex-cli hi", "chat")).toContain("agent mode");
});

// --- /plan (flow 265: read-only toggle) -------------------------------------

test("/plan is agent-only (mirrors /mode: chat has no tools for read-only to gate)", () => {
  const plan = AGENT_SLASH_COMMANDS.find((c) => c.name === "/plan");
  expect(plan).toBeDefined();
  expect(plan?.modes).toEqual(["agent"]);
  expect(plan && plan.description.length).toBeGreaterThan(0);
  expect(describeCommand(plan!, "agent")).toContain("/plan [on|off]");
});

test("/plan is present in the agent-mode command list, absent from chat-mode", () => {
  expect(commandsForMode("agent").map((c) => c.name)).toContain("/plan");
  expect(commandsForMode("chat").map((c) => c.name)).not.toContain("/plan");
  expect(findAgentCommand("/plan on", "agent")?.name).toBe("/plan");
  expect(findAgentCommand("/plan", "chat")).toBeUndefined();
  expect(describeUnavailableCommand("/plan", "chat")).toContain("agent mode");
});
