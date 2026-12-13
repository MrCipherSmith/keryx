import { describe, expect, test } from "bun:test";
import { parsePrefs } from "../lib/prefs";
import { sideSubFor } from "./sideGroups";

describe("sideGroups", () => {
  test("sideSubFor returns the remembered or default sub-tab", () => {
    expect(sideSubFor("session", {})).toBe("overview");
    expect(sideSubFor("code", { code: "files" })).toBe("files");
    expect(sideSubFor("github", {})).toBe("pulls");
  });

  test("legacy tabs migrate onto groups and sub-tabs", () => {
    const activity = parsePrefs(JSON.stringify({ sidePanel: "activity" }));
    expect(activity.sidePanel).toBe("session");
    expect(activity.sidePanelSub.session).toBe("agents");
    const changes = parsePrefs(JSON.stringify({ sidePanel: "changes" }));
    expect(changes.sidePanel).toBe("code");
    expect(changes.sidePanelSub.code).toBe("changes");
  });
});
