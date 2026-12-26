// The second, small bundle the shipped `bin` loads for hook commands and routed `ctx` calls (see `./bin/cli.ts`): the same command
// handlers `CLI_ROUTES` dispatches to, without the other ~60 command modules. No policy lives here.
//
// `main()`'s own setup is deliberately absent: none of these three reaches the model turn port or the board and
// open-intent readers, and `applyProjectGithubAccount` returns at once for them. `cli-fast-entry.test.ts` pins the
// module list so a handler that starts to need one is noticed.
import { ctxCommand } from "./commands/ctx";
import { orientCommand } from "./commands/orient";
import { securityCommand } from "./commands/security";
import { printError } from "./lib/terminal-print";

const HANDLERS: Record<string, (rest: string[]) => Promise<void>> = {
  ctx: ctxCommand,
  orient: orientCommand,
  security: securityCommand,
};

export async function runHookCommand(args: readonly string[]): Promise<void> {
  const [command = "", ...rest] = args;
  try {
    const handler = HANDLERS[command];
    if (!handler) throw new Error(`not a hook command: ${command}`);
    await handler(rest);
  } catch (error) {
    printError(error);
    process.exitCode = 1;
  }
}
