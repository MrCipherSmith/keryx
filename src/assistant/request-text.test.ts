// The door and the card read a request alike: what would be shown masked is refused, and never gets Allow.

import { describe, expect, test } from "bun:test";
import { permissionOptionsFor } from "../acp/permission";
import { topicApproval } from "../acp/topic-approval";
import { holdsSecret } from "./broker";
import { renderEscalation, shownRequest } from "./escalation";
import type { AssistantRequest } from "./types";

/** Made up, and put together here so that no scanner reads one in the file. */
const PW = ["Zq8v", "Lm3xTr"].join("");
const LONG = ["kD8f2LmQp9", "xZr4TvWn7Yb3"].join("");

const row = (over: Partial<AssistantRequest>): AssistantRequest => ({
  id: "ra1", sessionId: "s1", project: "/work/app", class: "project-write", kind: "command", tool: "shell_exec", args: "ls", reason: "Run a command",
  raisedAt: "2026-12-25T10:00:00.000Z", sessionStateRef: "s1:1", ...over,
});
const command = (text: string): AssistantRequest => row({ args: JSON.stringify({ command: text }) });
const patch = (text: string): AssistantRequest => row({ kind: "edit", tool: "apply_patch", args: JSON.stringify({ patch: text }), reason: "Edit" });
const verbsOf = (request: AssistantRequest) => renderEscalation(request, { reason: "suggest-only", approvalCard: { home: "/home/x" } }).verbs;
const topic = (tool: string, input: unknown) => {
  const meta = { fingerprint: "f", destructive: false };
  return topicApproval({ context: { sessionId: "s1", project: "/work/app", tool, input: JSON.stringify(input), meta, reason: tool, stateRef: "s1:1" }, options: permissionOptionsFor(meta) });
};

const FENCE = "```";
const SECRET_COMMANDS = [
  ...[PW, LONG].flatMap((value) => [
    `cat > n.txt <<'E'\npassword:\n${value}\nE`,
    `echo 'API key:\n${value}'`,
    `echo "Password: ${value}"`,
    `echo '**Password** — \`${value}\`'`,
    `cat <<'E'\nПароль:\n${FENCE}\n${value}\n${FENCE}\nE`,
  ]),
  `curl -su deploy:${PW} https://api.example.com/v1`,
  `curl -sSu deploy:${PW} https://api.example.com/v1`,
  `curl -fsSLu deploy:${PW} https://api.example.com/v1`,
  `curl -s \\\n  -u deploy:${PW} \\\n  https://api.example.com/v1`,
  `curl -u "deploy:my ${PW} pass" https://api.example.com/v1`,
  `curl -dpassword=${PW} https://api.example.com/v1`,
  `mysql -u root --password="two words ${PW}" db`,
  "echo 'call 5550123456 now'",
];

const HEAD = "diff --git a/x.ts b/x.ts\n";
const PLAIN: AssistantRequest[] = [
  command("bun test src"),
  command("curl http://127.0.0.1:3000/x"),
  command('PASSWORD="$(pass show db)" ./x.sh'),
  patch(`diff --cc x.ts\nindex 5626123,5550123..1234567\n--- a/x.ts\n+++ b/x.ts\n@@@ -1,1 -1,1 +1,1 @@@\n--old\n++new\n`),
  command("echo 'password: required'"),
  command("grep -rn 'password: string' src"),
  command("curl -sSL -o out.json https://api.example.com/v1"),
  patch(`${HEAD}index 5626123..1234567 100644\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\n`),
  patch(`${HEAD}deleted file mode 100644\nindex 5550123..0000000\n--- a/x.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n`),
  patch(`${HEAD}new file mode 100644\nindex 0000000..5550123\n--- /dev/null\n+++ b/x.ts\n@@ -0,0 +1,2 @@\n+const at = 1798160066123;\n+const id = 5550123456;\n`),
  patch("--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-  password: string;\n+  password?: string;\n"),
];

describe("a request that would be shown masked", () => {
  test.each(SECRET_COMMANDS)("is refused at the door and gets no Allow: %s", (text) => {
    const request = command(text);
    expect(holdsSecret(request)).toBe(true);
    expect(shownRequest(request).redacted).toBe(true);
    expect(verbsOf(request)).not.toContain("allow");
    expect(topic("shell_exec", { command: text }).kind).toBe("desktop");
  });

  test("a patch that adds a password", () => {
    const text = `--- a/x.md\n+++ b/x.md\n@@ -1 +1,3 @@\n-old\n+Password:\n+\n+${PW}\n`;
    expect(holdsSecret(patch(text))).toBe(true);
    expect(verbsOf(patch(text))).not.toContain("allow");
    expect(topic("apply_patch", { patch: text }).kind).toBe("desktop");
  });

  test("every string is read, wherever it stands", () => {
    const text = `password:\n${PW}`;
    const places: Record<string, Partial<AssistantRequest>> = {
      nested: { args: { a: { b: ["x", text] } } },
      "under its own key": { args: { password: PW } },
      "in the call's JSON": { args: JSON.stringify({ env: { DB_PASSWORD: PW } }) },
      reason: { reason: text },
      task: { sessionTask: text },
      name: { sessionName: `password: ${PW}` },
      "JSON inside a card's text": { args: `Call: tool ${JSON.stringify({ note: text })}` },
      "a name beside its value": { args: { name: "DB_PASSWORD", value: PW } },
      "a value inside its name": { args: { password: { value: PW } } },
      "a list under its name": { args: { passwords: [PW] } },
      "an option in a list": { args: ["--password", PW] },
      "a command and its list": { args: { command: "curl", args: ["-u", `me:${PW}`, "https://x.dev"] } },
      "a number": { args: { name: "DB_PASSWORD", value: 84720163112 } },
      "JSON cut to its limit": { args: JSON.stringify({ note: `${text}\nand more` }).slice(0, -6) },
    };
    expect(Object.entries(places).filter(([, over]) => !holdsSecret(row(over))).map(([name]) => name)).toEqual([]);
  });

  test("a command that only starts like JSON", () => {
    expect(holdsSecret(row({ args: `[ -n "x" ] && curl -su deploy:${PW} "https://api.example.com"` }))).toBe(true);
  });
});

describe("an ordinary request", () => {
  test.each(PLAIN.map((request) => [String(request.args), request] as const))("passes, whole and with Allow: %s", (_args, request) => {
    expect(holdsSecret(request)).toBe(false);
    expect(shownRequest(request).redacted).toBe(false);
    expect(verbsOf(request)).toContain("allow");
  });

  test("a project folder named by digits is shown, the same number elsewhere is not", () => {
    const project = "/private/tmp/s/906515792823";
    const inside = { ...command(`ls ${project}/src ${project}`), project };
    expect(holdsSecret(inside)).toBe(false);
    expect(shownRequest(inside).main).toContain(`${project}/src`);
    expect(verbsOf(inside)).toContain("allow");
    const outside = { ...command("echo call 906515792823"), project };
    expect(holdsSecret(outside)).toBe(true);
    expect(verbsOf(outside)).not.toContain("allow");
  });
});

test("long arguments are judged in linear time", () => {
  const started = performance.now();
  holdsSecret(row({ args: `{"a":"${'\\"password: '.repeat(1_300)}` }));
  holdsSecret(row({ args: '{"'.repeat(8_000) }));
  holdsSecret(row({ args: "\\".repeat(16_000) }));
  expect(performance.now() - started).toBeLessThan(3_000);
});
