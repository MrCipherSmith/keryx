// The environment `gh` runs with inside one piece of work, when that work belongs to a project with its own GitHub
// account. A `keryx review …` command takes the project's account for its whole process (`applyProjectGithubAccount`),
// but an agent session's process serves the session, and an operator card it runs (review_publish, review_comments_reply)
// called `gh` with whichever account `gh` had active globally: a review of a private repository was refused with HTTP 404.
// A card runs its work inside `withGithubEnv`, and every `gh` spawn that reads `githubEnv()` uses that account.

import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage<NodeJS.ProcessEnv>();

/** Run `work` with `env` as the environment of every `gh` call that reads {@link githubEnv}. */
export function withGithubEnv<T>(env: NodeJS.ProcessEnv, work: () => Promise<T>): Promise<T> {
  return scope.run(env, work);
}

/** The environment a `gh` spawn should use: the enclosing work's, else undefined (the process's own). */
export function githubEnv(): NodeJS.ProcessEnv | undefined {
  return scope.getStore();
}
