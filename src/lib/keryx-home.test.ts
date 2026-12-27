import { describe, it, expect } from "bun:test";
import os from "node:os";
import {
  resolveKeryxHomeDir,
  userStorePaths,
} from "./keryx-home";

describe("keryx-home", () => {
  describe("resolveKeryxHomeDir", () => {
    it("explicit homeDir wins over KERYX_HOME", () => {
      const env: NodeJS.ProcessEnv = { KERYX_HOME: "/env/home" };
      const result = resolveKeryxHomeDir(env, "/explicit/home");
      expect(result).toBe("/explicit/home");
    });

    it("KERYX_HOME used when set and no explicit homeDir", () => {
      const env: NodeJS.ProcessEnv = { KERYX_HOME: "/env/home" };
      const result = resolveKeryxHomeDir(env);
      expect(result).toBe("/env/home");
    });

    it("empty KERYX_HOME falls back to os.homedir()", () => {
      const env: NodeJS.ProcessEnv = { KERYX_HOME: "" };
      const result = resolveKeryxHomeDir(env);
      expect(result).toBe(os.homedir());
    });

    it("no KERYX_HOME falls back to os.homedir()", () => {
      const env: NodeJS.ProcessEnv = {};
      const result = resolveKeryxHomeDir(env);
      expect(result).toBe(os.homedir());
    });
  });

  describe("userStorePaths", () => {
    it("returns all expected paths with correct structure", () => {
      const env: NodeJS.ProcessEnv = { KERYX_HOME: "/test/home" };
      const paths = userStorePaths(env);

      expect(paths.root).toBe("/test/home/.keryx");
      expect(paths.skills).toBe("/test/home/.keryx/skills");
      expect(paths.agents).toBe("/test/home/.keryx/agents");
      expect(paths.memory).toBe("/test/home/.keryx/memory");
      expect(paths.learning).toBe("/test/home/.keryx/learning");
      expect(paths.learningPatterns).toBe("/test/home/.keryx/learning/patterns");
      expect(paths.bundles).toBe("/test/home/.keryx/bundles");
      expect(paths.appliedState).toBe(
        "/test/home/.keryx/bundles/applied-state.json",
      );
      expect(paths.hooksJson).toBe("/test/home/.keryx/hooks.json");
      expect(paths.externalSkillImports).toBe(
        "/test/home/.keryx/skills/external-imports.json",
      );
      expect(paths.state).toBe("/test/home/.keryx/state");
      expect(paths.externalImportsKey).toBe(
        "/test/home/.keryx/state/external-imports.key",
      );
    });

    it("respects explicit homeDir", () => {
      const env: NodeJS.ProcessEnv = { KERYX_HOME: "/env/home" };
      const paths = userStorePaths(env, "/explicit/home");

      expect(paths.root).toBe("/explicit/home/.keryx");
      expect(paths.skills).toBe("/explicit/home/.keryx/skills");
    });
  });
});
