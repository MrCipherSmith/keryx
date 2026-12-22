import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_HUB_TOKEN_ENV, HubConnector } from "../hub/connector";
import type { HubDocumentScanner, SessionSyncMode } from "../hub/connector";
import { HISTORY_PRIVATE_TO_AUTHOR, HISTORY_STORED_UNENCRYPTED, SYNCED_HISTORY_STATEMENT } from "../hub/session-history-statement";
import { validateWatchInterval, watchHubContext } from "../hub/context-watch";
export const HUB_HELP = `keryx hub — Team Hub prototype
  serve                                      Start Hub from KERYX_HUB_* environment
  status                                     Show local binding; no network or credentials
  work <command>                             Managed work metadata; use work --help
  mcp --url <http(s)://host/mcp> [--token-env <name>]
                                             Bridge remote Hub MCP over local stdio; no checkout needed
  connect --url <http(s)://host> --project <id> [--token-env <name>]
  import [--token-env <name>]                 Import bounded OpenSpec, wiki, memory, rules, skills and decisions Markdown;
                                             documents with a secret finding are withheld and listed on stderr
  sync [--watch [--interval <seconds>]] [--token-env <name>]
                                             Refresh context; foreground watch defaults to 15 seconds (5..3600)
  submit --message <text> [--token-env <name>] Upload tracked file snapshot/delta
  fetch --delivery <id> [--token-env <name>]   Fetch/verify publication receipt; preview only
  pull [--revision <id>] [--apply] [--token-env <name>]
                                             Preview selected code; apply with recovery checkpoint
  session-sync [off|manual|auto]              Show or set whether this checkout's sessions sync to the Hub; no network or token
Credentials: KERYX_HUB_TOKEN by default; binding never stores tokens.
Run checkout commands from the intended checkout; mcp needs no checkout. Pull leaves Git HEAD/index unchanged; commit or inspect normally.
`;
/** The help of the standalone client: the same text without the commands that need the full installation. */
export const STANDALONE_HUB_HELP = HUB_HELP.replace(/^ {2}serve.*\n/m, "").replace(/^ {2}import.*\n(?: {8,}.*\n)?/m, "");
const SESSION_SYNC_USAGE = "Usage: keryx hub session-sync [off|manual|auto]";
const SESSION_SYNC_MODES: readonly SessionSyncMode[] = ["off", "manual", "auto"];
/**
 * The checkout root session sync is scoped to: the nearest ancestor holding a `.git` entry (directory or file), else the directory
 * itself. Mirrors `resolveProjectRoot` in `src/session/paths.ts`, which the session sender uses; `src/hub` imports nothing from
 * there, because the Team Hub package ships `src/hub` alone. `client-command.test.ts` runs both over the same directories, so a
 * change to one that the other does not follow fails there.
 */
export function checkoutRoot(cwd: string): string {
    const start = resolve(cwd);
    for (let dir = start; ; dir = dirname(dir)) {
        if (existsSync(join(dir, ".git")))
            return dir;
        if (dirname(dir) === dir)
            return start;
    }
}
async function sessionSyncCommand(args: string[], options: { cwd: string }): Promise<void> {
    const root = checkoutRoot(options.cwd);
    const connector = new HubConnector({ ...options, cwd: root });
    if (root !== resolve(options.cwd)) {
        // A binding made in a subdirectory is not the one session sync reads; say where to connect instead of reporting a mode nothing uses.
        const here = await new HubConnector(options).status();
        const atRoot = await connector.status();
        if (here.ok && here.connection && atRoot.ok && !atRoot.connection)
            throw Error(`Session sync reads the binding of the checkout root, ${root}, which is not connected to Team Hub; run keryx hub connect there.`);
    }
    if (!args.length) {
        console.log(`Session sync: ${await connector.sessionSyncMode()}`);
        return;
    }
    const mode = SESSION_SYNC_MODES.find(candidate => candidate === args[0]);
    if (args.length > 1 || !mode)
        throw Error(`Unknown session-sync argument. ${SESSION_SYNC_USAGE}`);
    const binding = await connector.setSessionSyncMode(mode);
    console.log(`Session sync: ${mode}`);
    if (mode !== "off")
        console.log(`Synced history is ${HISTORY_PRIVATE_TO_AUTHOR}, is ${HISTORY_STORED_UNENCRYPTED} and can be read by the Hub operator. Syncing needs a personal token in the environment variable ${binding.tokenEnv ?? DEFAULT_HUB_TOKEN_ENV}.`);
}
export function printHubHelp(help = HUB_HELP): void {
    console.log(help);
}
export async function hubCommand(args: string[], machineHandler?: (args: string[]) => Promise<void>, help = HUB_HELP, serveHandler?: () => Promise<void>, importScanner?: (cwd: string) => Promise<HubDocumentScanner>): Promise<void> {
    if (args[0] === "work") {
        const { runWorkCommand } = await import("./work/cli");
        await runWorkCommand(args.slice(1));
        return;
    }
    if (!args.length || args.includes("--help") || args.includes("-h")) {
        printHubHelp(help);
        return;
    }
    const [command, ...rest] = args;
    if (command === "machine") {
        if (!machineHandler) throw new Error("Machine commands require the full Keryx executor installation; this package contains the Hub context client only.");
        await machineHandler(rest);
        return;
    }
    const allowed: Record<string, string[]> = {
        fetch: ["--delivery", "--token-env"], serve: [], status: [], mcp: ["--url", "--token-env"], connect: ["--url", "--project", "--token-env"], import: ["--token-env"], sync: ["--token-env", "--watch", "--interval"], submit: ["--message", "--token-env"], pull: ["--revision", "--apply", "--token-env"], "session-sync": []
    };
    if (!command || !allowed[command])
        throw Error("Unknown hub command; use keryx hub --help");
    if (command === "session-sync") {
        await sessionSyncCommand(rest, { cwd: process.cwd() });
        return;
    }
    const flags = new Map<string, string>();
    for (let i = 0; i < rest.length; i++) {
        const flag = rest[i]!;
        if (!allowed[command]!.includes(flag) || flags.has(flag))
            throw Error(command === "mcp" ? "Invalid hub mcp arguments; use keryx hub --help" : `Unknown or repeated hub argument: ${flag}`);
        if (flag === "--apply" || flag === "--watch") {
            flags.set(flag, "true");
            continue;
        }
        const value = rest[++i];
        if (!value || value.startsWith("--"))
            throw Error(`Missing value for ${flag}`);
        flags.set(flag, value);
    }
    if (flags.has("--interval") && !flags.has("--watch")) throw Error("--interval requires --watch");
    const intervalText = flags.get("--interval");
    const intervalSeconds = intervalText === undefined ? 15 : Number(intervalText);
    if (intervalText !== undefined && !/^\d+$/.test(intervalText)) throw Error("Invalid watch interval; use an integer from 5 through 3600");
    if (flags.has("--watch")) validateWatchInterval(intervalSeconds);
    if (command === "serve") {
        if (!serveHandler) throw new Error('Server commands require the full Keryx installation or the dedicated Team Hub server package.');
        await serveHandler();
        return;
    }
    const required = (flag: string) => {
        const value = flags.get(flag);
        if (!value)
            throw Error(`Required ${flag}`);
        return value;
    };
    if (command === "mcp") {
        const { runHubMcpBridge } = await import("../hub/mcp-bridge");
        await runHubMcpBridge({ endpoint: required("--url"), ...(flags.has("--token-env") ? { tokenEnv: flags.get("--token-env")! } : {}) });
        return;
    }
    const options = { cwd: process.cwd(), ...(flags.has("--token-env") ? { tokenEnv: flags.get("--token-env")! } : {}) };
    if (command === "import") {
        if (!importScanner) throw new Error("Import requires the full Keryx installation: its secret scan checks every document before upload; this package contains the Hub context client only.");
        const imported = await new HubConnector({ ...options, scanDocument: await importScanner(options.cwd) }).importDocuments();
        console.log(JSON.stringify(imported, null, 2));
        for (const document of imported.withheld)
            console.error(`withheld ${document.path}: ${document.reason}${document.policies.length ? ` (${document.policies.join(", ")})` : ""}`);
        return;
    }
    const connector = new HubConnector(options);
    if (command === "status") {
        const status = await connector.status();
        if (!status.ok)
            throw Error(status.error === "unreadable-binding" ? "Cannot read Hub connection binding." : "Invalid Hub connection binding.");
        console.log(status.connection ? JSON.stringify({ ...status.connection, syncedHistory: SYNCED_HISTORY_STATEMENT }, null, 2) : "This checkout is not connected to Team Hub.");
        return;
    }
    let result: unknown;
    switch (command) {
        case "connect":
            result = await connector.connect(required("--url"), required("--project"));
            break;
        case "sync":
            if (flags.has("--watch")) {
                const controller = new AbortController();
                const stop = () => controller.abort();
                process.on("SIGINT", stop);
                process.on("SIGTERM", stop);
                try {
                    await watchHubContext({ connector, intervalSeconds, signal: controller.signal, onEvent: event => console.log(JSON.stringify(event)) });
                } finally {
                    process.off("SIGINT", stop);
                    process.off("SIGTERM", stop);
                }
                return;
            }
            result = await connector.sync();
            break;
        case "submit":
            result = await connector.submit(required("--message"));
            break;
        case "fetch":
            result = await connector.fetchDelivery(required("--delivery"));
            break;
        case "pull":
            result = await connector.pull(flags.get("--revision"), flags.has("--apply"));
            break;
    }
    console.log(JSON.stringify(result, null, 2));
}
