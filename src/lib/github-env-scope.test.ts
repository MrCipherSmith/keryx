import { expect, test } from "bun:test";
import { githubEnv, withGithubEnv } from "./github-env-scope";
import { ghRunner } from "../review/session-publish-github";

test("work run inside withGithubEnv sees that environment, across awaits; outside it sees none", async () => {
  expect(githubEnv()).toBeUndefined();
  const env = { GH_TOKEN: "project-token" } as NodeJS.ProcessEnv;
  const seen = await withGithubEnv(env, async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return githubEnv();
  });
  expect(seen).toBe(env);
  expect(githubEnv()).toBeUndefined();
});

test("a gh runner without its own environment uses the enclosing scope's", async () => {
  const run = ghRunner();
  // With no gh on the scope's PATH the spawn fails: the scope's environment, not this process's, was used.
  const failed = await withGithubEnv({ PATH: "/nonexistent-keryx-path" } as NodeJS.ProcessEnv, () =>
    run(["--version"]).then(() => false, () => true));
  expect(failed).toBe(true);
});
