import type { Interface } from "node:readline";
import { publishMenuDecision, type MenuDecision } from "../lib/menu-decisions";

const openQuestions = new WeakSet<Interface>();

/** Cancel the terminal question when Desktop answers. The REPL's existing line iterator
 * then receives the next line normally, even if the model pauses before its next turn. */
export function readMenuApproval(rl: Interface, request: MenuDecision, config: {
  current: () => boolean;
  dir?: string;
  signal?: AbortSignal;
  privateDetails?: boolean;
}): Promise<string | undefined> {
  if (config.signal?.aborted || openQuestions.has(rl)) return Promise.resolve(undefined);
  openQuestions.add(rl);
  return new Promise(resolve => {
    const reading = new AbortController();
    let done = false;
    let stop: (() => void) | undefined;
    const cancel = (): void => { finish(undefined); };
    const finish = (line: string | undefined): boolean => {
      if (done) return false;
      done = true;
      stop?.();
      rl.off("close", cancel);
      config.signal?.removeEventListener("abort", cancel);
      reading.abort();
      openQuestions.delete(rl);
      resolve(line);
      return true;
    };
    rl.once("close", cancel);
    config.signal?.addEventListener("abort", cancel, { once: true });
    try {
      rl.question("", { signal: reading.signal }, line => { finish(line); });
      stop = publishMenuDecision(request, {
        ...config, onAnswer: answer => {
          if (!config.current() || answer.kind !== "option" || !["allow", "deny"].includes(answer.choice)) return false;
          return finish(answer.choice === "allow" ? "y" : "n");
        },
      });
    } catch { finish(undefined); }
  });
}
