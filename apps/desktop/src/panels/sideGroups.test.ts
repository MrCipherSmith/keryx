import { describe, expect, test } from "bun:test";
import { parsePrefs } from "../lib/prefs";
import { sessionSubsFor, shownSide, sideSubFor } from "./sideGroups";

describe("sideGroups", () => {
  test("sideSubFor returns the remembered or default sub-tab", () => {
    expect(sideSubFor("session", {})).toBe("overview");
    expect(sideSubFor("code", { code: "files" })).toBe("files");
    expect(sideSubFor("github", {})).toBe("pulls");
  });

  test("a Session sub-tab the shown session does not offer shows as Overview; the preference is not touched", () => {
    expect(sessionSubsFor({ supportsTasks: false, supportsSchedules: true })).toEqual(["overview", "agents", "schedules"]);
    const prefs = { sidePanel: "session" as const, sidePanelSub: { session: "tasks" as const, code: "files" as const } };
    expect(shownSide(prefs, { supportsTasks: false, supportsSchedules: false })).toEqual({ group: "session", session: "overview", code: "files", github: "pulls" });
    expect(shownSide({ sidePanel: "github", sidePanelSub: { github: "issues" } }, { supportsTasks: false, supportsSchedules: false }).github).toBe("issues");
    expect(shownSide(prefs, { supportsTasks: true, supportsSchedules: false }).session).toBe("tasks");
    expect(prefs.sidePanelSub.session).toBe("tasks");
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
