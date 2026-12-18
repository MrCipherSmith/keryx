import { describe, expect, test } from "bun:test";
import { IssueGithub, missingScopeError } from "./issues-github";

const message =
  "The 'projectV2' field requires one of the following scopes: ['read:project'], but your token has only been granted the: ['gist', 'read:org', 'repo'] scopes.";

function client(status: number, body: unknown, login = "octo") {
  return new IssueGithub("ghp_SECRET123", async () => new Response(JSON.stringify(body), { status }), login);
}

describe("insufficient token scopes", () => {
  test("GraphQL INSUFFICIENT_SCOPES names the scope and the refresh command", async () => {
    const api = client(200, { data: null, errors: [{ type: "INSUFFICIENT_SCOPES", message }] });
    const error = (await api.graphql("query {}", {}).catch((e: Error) => e)) as Error;
    expect(error.message).toStartWith("access: ");
    expect(error.message).toContain("'project' scope");
    expect(error.message).toContain("read:project");
    expect(error.message).toContain("env -u GH_TOKEN gh auth refresh -h github.com -u octo -s project");
    expect(error.message).toContain("browser");
    expect(error.message).toContain("must not read stored tokens");
    expect(error.message).not.toContain("ghp_SECRET123");
  });

  test("a 403 naming required scopes maps the same way", async () => {
    const error = (await client(403, { message })
      .rest(new URL("https://api.github.com/user"))
      .catch((e: Error) => e)) as Error;
    expect(error.message).toContain("gh auth refresh -h github.com -u octo -s project");
  });

  test("a plain 403 stays a generic access error", async () => {
    const error = (await client(403, { message: "Forbidden" })
      .rest(new URL("https://api.github.com/user"))
      .catch((e: Error) => e)) as Error;
    expect(error.message).toStartWith("access: The issue or project is unavailable");
  });

  test("an unusable login falls back to a placeholder; other diagnostics do not map", () => {
    const error = missingScopeError('[{"type":"INSUFFICIENT_SCOPES"}]', "bad login!");
    expect(error?.message).toContain("-u <login> -s project");
    expect(missingScopeError("NOT_FOUND")).toBeNull();
  });
});
