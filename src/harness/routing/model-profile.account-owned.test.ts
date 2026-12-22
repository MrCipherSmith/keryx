// TST-R4-W6-F-002: an account with a stored profile of its own gets no aliases of its
// type's models — its catalogue is exactly its refresh.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addProviderAccount } from "../../lib/provider-accounts";
import { loadModelProfiles, refreshModelProfiles } from "./model-profile";

const roots: string[] = [];
let savedXdg: string | undefined;
const tempDir = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-model-profile-owned-"));
  roots.push(root);
  return root;
};
beforeEach(() => {
  savedXdg = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = tempDir();
});
afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = savedXdg;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const ownRows = (dir: string, account: string) =>
  Object.values(loadModelProfiles(dir)).filter((profile) => profile.providerId === account);

describe("withAccountAliases: the read rule for an account that owns a profile", () => {
  test("a refreshed account lists only its refresh, while an unrefreshed one is aliased to its type's models", async () => {
    const dir = tempDir();
    const account = addProviderAccount("anthropic", {}, dir);
    // No profile of its own yet: it sees every curated model of its type.
    const aliased = ownRows(dir, account);
    expect(aliased.length).toBeGreaterThan(1);
    const only = aliased[0]!.modelId;
    await refreshModelProfiles(account, [only], {}, { dir });
    expect(ownRows(dir, account).map((profile) => profile.modelId)).toEqual([only]);
  });

  // TST-R6-W5-F-001: the alias filter is the account's TYPE, so a further account never picks up
  // another provider's profiles.
  test("a further account is aliased only to its own type's profiles, never another provider's", () => {
    const dir = tempDir();
    const account = addProviderAccount("anthropic", {}, dir);
    const all = Object.values(loadModelProfiles(dir));
    const typeModels = all.filter((profile) => profile.providerId === "anthropic").map((profile) => profile.modelId);
    expect(all.some((profile) => profile.providerId !== "anthropic" && profile.providerId !== account)).toBe(true);
    expect(typeModels.length).toBeGreaterThan(0);
    expect(
      ownRows(dir, account)
        .map((profile) => profile.modelId)
        .sort(),
    ).toEqual([...typeModels].sort());
  });
});
