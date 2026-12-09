import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DEFAULT_SESSION_SYNC_LIMITS, HUB_MAX_REQUEST_BYTES, SESSION_SYNC_LIMIT_ENV, type SessionSyncLimits } from "./contract";

/**
 * The shipped deployments give the Hub service an explicit `environment:` map
 * and no `env_file:`, so a variable the Hub reads reaches it only when the map
 * names it. These tests hold the session-sync limit variables to that: an
 * operator who sets one in the env file of a deployment changes the limit.
 */

const deploy = (path: string): string => readFileSync(new URL(`../../../deploy/team-hub/${path}`, import.meta.url), "utf8");
const limits = Object.entries(SESSION_SYNC_LIMIT_ENV) as [keyof SessionSyncLimits, string][];

/** The lines of the `environment:` map of the `hub` service, without comments. */
function hubEnvironment(compose: string): string[] {
  const lines = compose.split("\n");
  const hub = lines.findIndex((line) => /^ {2}hub:\s*$/.test(line));
  const start = lines.findIndex((line, index) => index > hub && /^ {4}environment:\s*$/.test(line));
  expect([hub >= 0, start > hub]).toEqual([true, true]);
  const end = lines.findIndex((line, index) => index > start && /^ {0,4}\S/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).filter((line) => !line.trim().startsWith("#"));
}

describe.each(["compose.yaml", "selfhost/compose.base.yaml"])("%s", (file) => {
  const environment = hubEnvironment(deploy(file));

  test("gives the Hub an explicit environment map and no env_file, so the map is the only way in", () => {
    expect(environment.some((line) => line.includes("KERYX_HUB_OPERATOR_TOKEN"))).toBe(true);
    expect(deploy(file)).not.toMatch(/^\s*env_file:/m);
  });

  test.each(limits)("passes %s through to the Hub, and only when it is set", (_key, name) => {
    const entries = environment.filter((line) => line.includes(name));
    // A key with no value is taken from the env file when it is set there and left out of the container when
    // it is not. `${NAME:-}` would hand the Hub an empty value, which it refuses at start.
    expect(entries).toEqual([`      ${name}:`]);
  });
});

describe.each([".env.example", "selfhost/hub.env.example"])("%s", (file) => {
  const example = deploy(file);

  test.each(limits)("documents %s without setting it", (key, name) => {
    const lines = example.split("\n").filter((line) => line.includes(`${name}=`));
    expect(lines).toEqual([`# ${name}=${DEFAULT_SESSION_SYNC_LIMITS[key]}`]);
  });

  test("names the ceiling of the request limit", () => {
    expect(example).toContain(String(HUB_MAX_REQUEST_BYTES));
  });
});
