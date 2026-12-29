import { invoke } from "./backend";

/** What this project agreed to in its browser panel; kept in the app's settings, not in the project. */
export interface BrowserProject {
  /** The agent checks a page in the panel after a turn that changed the UI. */
  selfCheck: boolean;
}
export const browserProject = () => invoke<BrowserProject>("browser_project");
export const browserSetSelfCheck = (on: boolean) => invoke<BrowserProject>("browser_set_self_check", { on });

/** Do a browser test's steps again, without the agent; resolves with the answer the agent would get. */
export const browserRunAgain = (steps: readonly unknown[], record: boolean, sessionId: string | null) =>
  invoke<string>("browser_run_again", { steps, record, sessionId });

export interface SavedTest {
  /** In the project. */
  path: string;
  /** The project has Playwright's test runner. */
  playwright: boolean;
}
/** Write `code` as a new test file of the project, called after `name`. */
export const browserSaveTest = (name: string, code: string) => invoke<SavedTest>("browser_save_test", { name, code });
