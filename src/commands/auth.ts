import { optionValue, rejectUnknownFlags } from "../lib/args";
import { flagWithoutValue } from "../lib/name-flag";
import { catalogAllows, catalogRefusal, deviceCodeMethodLabel, PROVIDER_AUTH_CATALOG } from "../lib/oauth/catalog";
import type { OAuthFetch } from "../lib/oauth/device-code";
import { applyOAuthAccessToEnv, listOAuthGrantProviders, oauthGrantStatus } from "../lib/oauth/grants";
import { loginDeviceCode, logoutProvider, type DeviceLoginResult } from "../lib/oauth/login";
import { openVerificationUrl } from "../lib/oauth/open-url";
import { positionalArgs } from "../lib/positional-args";
import { formatAccountRow, providerAccountRef, withAccountRef } from "../lib/provider-account-row";
import { isAccountableType, providerAccountName, validateAccountName } from "../lib/provider-accounts";
import { withNewProviderAccount } from "../lib/provider-account-rules";

/** Seams for `keryx auth` tests: production passes none. */
export interface AuthCommandDeps {
  /** Injected fetch for the device login (never a real network call in a test). */
  readonly fetch?: OAuthFetch;
  /** Injected wait between device-code polls. */
  readonly sleep?: (ms: number) => Promise<void>;
  /** Config dir every read and write goes to. Default the real one. */
  readonly dir?: string;
  /** Cancels a login in progress, alongside Ctrl+C. */
  readonly signal?: AbortSignal;
  /** Opens the verification URL. Default: the browser, when a graphical session is present. */
  readonly openUrl?: (url: string) => void;
}

function printAuthHelp(): void {
  console.log(`Usage:
  keryx auth list [--json]
  keryx auth login <provider>
  keryx auth login <type> --new [--name <name>]
  keryx auth logout <provider>
  keryx auth status <provider> [--json]

Providers with a sanctioned subscription login: grok (SuperGrok), openai-codex (ChatGPT Plus/Pro), github-copilot.
Claude Pro/Max, Gemini Google-account login, and DeepSeek OAuth are not offered.

--new signs in another account of that type (id <type>-<n>, named --name or its id);
a failed or cancelled login leaves no account behind. <provider> may be an
account id (openai-codex-2): login signs it in again, logout and status act on
that account only.
`);
}

export async function authCommand(args: string[], deps: AuthCommandDeps = {}): Promise<void> {
  const command = args[0];
  if (!command || command === "--help" || command === "-h") {
    printAuthHelp();
    return;
  }
  if (command === "list") {
    runAuthList(args.slice(1), deps);
    return;
  }
  if (command === "login") {
    await runAuthLogin(args.slice(1), deps);
    return;
  }
  if (command === "logout") {
    runAuthLogout(args.slice(1), deps);
    return;
  }
  if (command === "status") {
    runAuthStatus(args.slice(1), deps);
    return;
  }
  console.error(`Unknown auth command: ${command}`);
  printAuthHelp();
  process.exitCode = 1;
}

function runAuthList(args: string[], deps: AuthCommandDeps): void {
  const dir = deps.dir;
  const authorized = listOAuthGrantProviders(dir)
    .map((provider) => oauthGrantStatus(provider, dir))
    .filter((row) => row !== undefined)
    .map((row) => withAccountRef(row, row.provider, dir));
  const offered = PROVIDER_AUTH_CATALOG.filter((entry) => entry.methods.some((m) => m === "device-code" || m === "oauth-pkce-loopback")).map((entry) => ({
    provider: entry.provider,
    methods: [...entry.methods],
  }));
  if (args.includes("--json")) {
    console.log(JSON.stringify({ authorized, offered }, null, 2));
    return;
  }
  console.log("# authorized providers");
  console.log("");
  if (authorized.length === 0) {
    console.log("none");
  } else {
    for (const row of authorized) {
      console.log(`- ${formatAccountRow(row.provider, dir)}: ${row.method} (${row.state}${row.refreshable ? ", refreshable" : ""})`);
    }
  }
  console.log("");
  console.log("# subscription login offered");
  for (const row of offered) {
    console.log(`- ${row.provider}: ${row.methods.join(", ")}`);
  }
}

/**
 * The one provider word of `auth login|logout|status`, with the legacy `openai`
 * spelling mapped (and announced); `undefined` when there is none or more than
 * one. A second word is refused rather than dropped: `login openai-codex new`
 * would otherwise sign in the FIRST account (review finding LOG-W3-F-010).
 */
function providerArgument(args: string[], valueFlags: readonly string[] = []): string | undefined {
  const [word, extra] = positionalArgs(args, valueFlags);
  if (extra !== undefined) return undefined;
  if (word === "openai") console.error("The OpenAI subscription login is now openai-codex; openai is API-key only.");
  return word === "openai" ? "openai-codex" : word;
}

const LOGIN_USAGE = "Usage: keryx auth login <provider> | keryx auth login <type> --new [--name <name>]";

async function runAuthLogin(args: string[], deps: AuthCommandDeps): Promise<void> {
  // `--new` picks a new account over the type's first one, so a spelling this
  // does not read (`-new`, `--New`, `--new=1`) is refused, never dropped.
  rejectUnknownFlags(args, ["--new", "--name"], "auth login", { shortFlags: true, valueFlags: ["--name"] });
  if (flagWithoutValue(args, "--name")) {
    console.error(`--name needs a value. ${LOGIN_USAGE}`);
    process.exitCode = 1;
    return;
  }
  const name = optionValue(args, "--name");
  if (args.includes("--new")) {
    // `--new` names a provider TYPE, and `openai` is a type of its own (the
    // OpenAI API key): the legacy `openai` → `openai-codex` mapping is for the
    // one subscription login only, so it is not applied here (review finding
    // LOG-R2-W7-F-001). `authLoginNewAccount` points `openai` at `providers add`.
    const [type, extra] = positionalArgs(args, ["--name"]);
    if (type === undefined || type.length === 0 || extra !== undefined) {
      console.error(LOGIN_USAGE);
      process.exitCode = 1;
      return;
    }
    await authLoginNewAccount(type, name, deps);
    return;
  }
  const provider = providerArgument(args, ["--name"]);
  if (provider === undefined || provider.length === 0) {
    console.error(LOGIN_USAGE);
    process.exitCode = 1;
    return;
  }
  if (name !== undefined) {
    console.error("--name names a new account: use it with --new. Rename an account with `keryx providers rename <id> <name>`.");
    process.exitCode = 1;
    return;
  }
  const dir = deps.dir;
  if (!catalogAllows(provider, "device-code", dir) && !catalogAllows(provider, "oauth-pkce-loopback", dir)) {
    const refusal = catalogRefusal(provider, dir);
    console.error(refusal ?? `${provider} has no subscription login. Use an API key.`);
    process.exitCode = 1;
    return;
  }
  const result = await runDeviceLogin(provider, deps);
  if (!result.ok) {
    console.error(result.error);
    process.exitCode = 1;
    return;
  }
  applyOAuthAccessToEnv(dir);
  console.log(`Authorized ${provider} via ${deviceCodeMethodLabel(provider, dir)}.`);
}

/**
 * `keryx auth login <type> --new [--name <name>]` (flow 542): create another
 * account of `type` and run its device login. A failed or cancelled login
 * removes the account again — record, grant and endpoint — so nothing is left
 * behind (AC9). A type without a device-code login is pointed at
 * `keryx providers add`; refusals of the account layer are printed as worded.
 */
export async function authLoginNewAccount(type: string, name: string | undefined, deps: AuthCommandDeps = {}): Promise<void> {
  const dir = deps.dir;
  if (isAccountableType(type, dir) && !catalogAllows(type, "device-code", dir)) {
    console.error(`${type} has no device-code login. Add another ${type} account with \`keryx providers add ${type}\`.`);
    process.exitCode = 1;
    return;
  }
  if (name !== undefined) {
    const check = validateAccountName(name, dir);
    if (!check.ok) {
      console.error(check.reason);
      process.exitCode = 1;
      return;
    }
  }
  // The account layer refuses a type that cannot have accounts before writing
  // anything; a login that fails, is cancelled or throws removes the account.
  const run = await withNewProviderAccount(
    type,
    name !== undefined ? { name } : {},
    async (id) => {
      const result = await runDeviceLogin(id, deps);
      return { ok: result.ok, value: result };
    },
    dir,
  );
  switch (run.kind) {
    case "refused":
      console.error(run.reason);
      process.exitCode = 1;
      return;
    case "threw":
      reportLeftover(run.id, run.leftover);
      throw run.error;
    case "removed":
      reportLeftover(run.id, run.leftover);
      if (!run.value.ok) console.error(run.value.error);
      process.exitCode = 1;
      return;
    case "kept":
      applyOAuthAccessToEnv(dir);
      console.log(`Signed in as ${run.id} (${providerAccountName(run.id, dir)}).`);
  }
}

/** An account whose login did not complete and could not be removed: said, never swallowed. */
function reportLeftover(id: string, leftover: string | undefined): void {
  if (leftover === undefined) return;
  console.error(`${id} could not be removed (${leftover}). Remove it with \`keryx providers remove ${id} --yes\`.`);
  process.exitCode = 1;
}

/**
 * Signals that cancel a device login instead of ending the process mid-poll:
 * Ctrl+C, a kill, and a closed terminal or dropped SSH session. A `--new` login
 * runs under an account record created first, which only a cancelled — not a
 * killed — login can remove again (AC9, review finding LOG-R2-W4-F-002).
 */
const LOGIN_CANCEL_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** Run the device login of `provider` (a type or an account id), cancellable by {@link LOGIN_CANCEL_SIGNALS} or `deps.signal`. */
async function runDeviceLogin(provider: string, deps: AuthCommandDeps): Promise<DeviceLoginResult> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  for (const name of LOGIN_CANCEL_SIGNALS) process.on(name, cancel);
  const signal = deps.signal === undefined ? controller.signal : AbortSignal.any([controller.signal, deps.signal]);
  const openUrl = deps.openUrl ?? openVerificationUrl;
  return loginDeviceCode({
    provider,
    signal,
    fetch: deps.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    ...(deps.sleep !== undefined ? { sleep: deps.sleep } : {}),
    ...(deps.dir !== undefined ? { dir: deps.dir } : {}),
    onChallenge: (challenge) => {
      console.log(challenge.instructions);
      openUrl(challenge.verificationUriComplete ?? challenge.verificationUri);
    },
  }).finally(() => {
    for (const name of LOGIN_CANCEL_SIGNALS) process.removeListener(name, cancel);
  });
}

function runAuthLogout(args: string[], deps: AuthCommandDeps): void {
  rejectUnknownFlags(args, [], "auth logout", { shortFlags: true });
  const provider = providerArgument(args);
  if (provider === undefined || provider.length === 0) {
    console.error("Usage: keryx auth logout <provider>");
    process.exitCode = 1;
    return;
  }
  logoutProvider(provider, deps.dir);
  console.log(`Logged out ${provider}.`);
}

function runAuthStatus(args: string[], deps: AuthCommandDeps): void {
  rejectUnknownFlags(args, ["--json"], "auth status", { shortFlags: true });
  const provider = providerArgument(args);
  if (provider === undefined || provider.length === 0) {
    console.error("Usage: keryx auth status <provider>");
    process.exitCode = 1;
    return;
  }
  const dir = deps.dir;
  const status = oauthGrantStatus(provider, dir);
  if (args.includes("--json")) {
    const account = providerAccountRef(provider, dir);
    console.log(JSON.stringify({ status: status ?? null, ...(account !== undefined ? { account } : {}) }, null, 2));
    return;
  }
  const subject = formatAccountRow(provider, dir);
  if (status === undefined) {
    console.log(`${subject}: not authorized`);
    return;
  }
  console.log(`${subject}: ${status.method} ${status.state}${status.expiresAt !== undefined ? ` (expires ${status.expiresAt})` : ""}${status.refreshable ? ", refreshable" : ""}`);
}
