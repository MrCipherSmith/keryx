import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHubApplication, loadHubConfig, type HubServerConfig } from "../server";
import { PUSH_PRESENCE_SECONDS_DEFAULT } from "./contract";
import { isPresenceSeconds, resolvePushConfig } from "./index";

let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "hub-push-config-")); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

const environment = (extra: Record<string, string> = {}): Record<string, string> => ({
  KERYX_HUB_DATA_DIR: join(directory, "data"), KERYX_HUB_OPERATOR_TOKEN: "operator-" + "o".repeat(64), KERYX_HUB_AGENT_TOKEN: "agent-" + "a".repeat(64), ...extra,
});
const application = (push: unknown): void => {
  const config = { dataDir: join(directory, "data"), operatorToken: "operator-" + "o".repeat(64), agentToken: "agent-" + "a".repeat(64), push } as HubServerConfig;
  createHubApplication(config).close();
};

test("push is on by default with a 60 second presence window and no extra hosts", () => {
  expect(PUSH_PRESENCE_SECONDS_DEFAULT).toBe(60);
  expect(loadHubConfig(environment()).push).toEqual({ enabled: true, presenceSeconds: 60, endpointHosts: [] });
  expect(resolvePushConfig(undefined)).toEqual({ enabled: true, presenceSeconds: 60, endpointHosts: [] });
  expect(resolvePushConfig({ presenceSeconds: 0 })).toEqual({ enabled: true, presenceSeconds: 0, endpointHosts: [] });
});

test("the three variables are read from the environment", () => {
  const config = loadHubConfig(environment({ KERYX_HUB_PUSH_ENABLED: "false", KERYX_HUB_PUSH_PRESENCE_SECONDS: "0", KERYX_HUB_PUSH_ENDPOINT_HOSTS: "Push.Example.net, *.relay.example.org" }));
  expect(config.push).toEqual({ enabled: false, presenceSeconds: 0, endpointHosts: ["push.example.net", "*.relay.example.org"] });
  expect(loadHubConfig(environment({ KERYX_HUB_PUSH_ENABLED: "true", KERYX_HUB_PUSH_PRESENCE_SECONDS: "3600", KERYX_HUB_PUSH_ENDPOINT_HOSTS: "" })).push).toEqual({ enabled: true, presenceSeconds: 3600, endpointHosts: [] });
});

test("KERYX_HUB_PUSH_ENABLED accepts only true or false", () => {
  for (const value of ["", "TRUE", "1", "yes", "on", " true"])
    expect(() => loadHubConfig(environment({ KERYX_HUB_PUSH_ENABLED: value })), value).toThrow("Invalid KERYX_HUB_PUSH_ENABLED; expected true or false");
});

test("KERYX_HUB_PUSH_PRESENCE_SECONDS accepts only 0 or an integer from 30 to 3600", () => {
  // The page reports every 20 seconds: a window of 1 to 29 would lapse between two reports.
  for (const value of ["", " ", "-1", "1", "20", "29", "3601", "1.5", "30.5", "abc", "1e2x", "NaN"])
    expect(() => loadHubConfig(environment({ KERYX_HUB_PUSH_PRESENCE_SECONDS: value })), value).toThrow("Invalid KERYX_HUB_PUSH_PRESENCE_SECONDS; expected 0 or an integer between 30 and 3600");
  for (const value of [0, 30, 31, 120, 3600]) expect(loadHubConfig(environment({ KERYX_HUB_PUSH_PRESENCE_SECONDS: String(value) })).push?.presenceSeconds).toBe(value);
});

test("the environment and a configuration object are held to one presence rule", () => {
  for (const value of [0, 30, 60, 3600]) expect(`${value} ${isPresenceSeconds(value)}`).toBe(`${value} true`);
  for (const value of [-1, 1, 29, 29.5, 3601, Number.NaN, Number.POSITIVE_INFINITY, "60", null, undefined]) expect(`${String(value)} ${isPresenceSeconds(value)}`).toBe(`${String(value)} false`);
});

test("KERYX_HUB_PUSH_ENDPOINT_HOSTS accepts only host names and *.suffix entries", () => {
  for (const value of ["*", "https://push.example.net", "push.example.net:443", "a b", "push.example.net,*"])
    expect(() => loadHubConfig(environment({ KERYX_HUB_PUSH_ENDPOINT_HOSTS: value })), value).toThrow("Invalid KERYX_HUB_PUSH_ENDPOINT_HOSTS; expected comma-separated host names or *.suffix entries");
});

test("a configuration object is validated when the application starts", () => {
  expect(() => application({ enabled: "yes" })).toThrow("KERYX_HUB_PUSH_ENABLED must be true or false");
  for (const presenceSeconds of [-1, 1, 29, 3601, 1.5, Number.NaN, "60"])
    expect(() => application({ presenceSeconds }), String(presenceSeconds)).toThrow("KERYX_HUB_PUSH_PRESENCE_SECONDS must be 0 or an integer between 30 and 3600");
  expect(() => application({ presenceSeconds: 30 })).not.toThrow();
  for (const endpointHosts of [["*"], ["https://push.example.net"], "push.example.net", [7]])
    expect(() => application({ endpointHosts }), JSON.stringify(endpointHosts)).toThrow("KERYX_HUB_PUSH_ENDPOINT_HOSTS must hold host names or *.suffix entries");
  expect(() => application({ enabled: false, presenceSeconds: 0, endpointHosts: ["push.example.net", "*.relay.example.org"] })).not.toThrow();
  expect(() => application(undefined)).not.toThrow();
  expect(() => application({})).not.toThrow();
});

test("the deployment files list the three variables", () => {
  const root = join(import.meta.dir, "..", "..", "..", "deploy", "team-hub");
  const variables = ["KERYX_HUB_PUSH_ENABLED", "KERYX_HUB_PUSH_PRESENCE_SECONDS", "KERYX_HUB_PUSH_ENDPOINT_HOSTS"];
  for (const file of ["compose.yaml", "selfhost/compose.base.yaml", "selfhost/hub.env.example", ".env.example"]) {
    const text = readFileSync(join(root, file), "utf8");
    for (const variable of variables) expect(text.includes(variable), `${file} ${variable}`).toBe(true);
  }
  // The compose files pass each variable into the Hub container with the default the server itself uses.
  for (const file of ["compose.yaml", "selfhost/compose.base.yaml"]) {
    const text = readFileSync(join(root, file), "utf8");
    expect(text).toContain("KERYX_HUB_PUSH_ENABLED: ${KERYX_HUB_PUSH_ENABLED:-true}");
    expect(text).toContain("KERYX_HUB_PUSH_PRESENCE_SECONDS: ${KERYX_HUB_PUSH_PRESENCE_SECONDS:-60}");
    expect(text).toContain("KERYX_HUB_PUSH_ENDPOINT_HOSTS: ${KERYX_HUB_PUSH_ENDPOINT_HOSTS:-}");
  }
});
