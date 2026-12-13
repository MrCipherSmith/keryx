import { invoke } from "./backend";
import { errMessage } from "../lib/format";

const unsupported = "The selected Keryx CLI does not support GitHub accounts. In Settings → Desktop, choose Bundled keryx or select a compatible CLI.";

export interface GitHubAccount {
  login: string;
  active: boolean;
  state?: "success" | "error" | "timeout" | "unknown";
}

export interface ProjectGitHubAccount {
  eligible: boolean;
  configured: boolean;
  login: string | null;
}

export type AccountList = { accounts: GitHubAccount[]; limited?: boolean };
export interface LocalGitHubRead { login: string; repository: string }
export interface SshGitHubPreference { source: "local" | "remote"; login?: string; repository?: string }

export function normalizeGitHubRepository(input: string): string | undefined {
  const name = input.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/i, "");
  return name.length <= 256 && /^[a-z\d-]+\/[\w.-]+$/i.test(name) && !/^\.+$/.test(name.split("/")[1]!) ? name : undefined;
}

const sshPreferenceKey = (identity: string) => `keryx.desktop.sshGitHub.${identity}`;

export function readSshGitHubPreference(identity: string): SshGitHubPreference {
  try {
    const value = JSON.parse(localStorage.getItem(sshPreferenceKey(identity)) ?? "null");
    if (value && (value.source === "local" || value.source === "remote")) return {
      source: value.source,
      ...(typeof value.login === "string" && /^[a-z\d][a-z\d_-]{0,99}$/i.test(value.login) && { login: value.login }),
      ...(typeof value.repository === "string" && normalizeGitHubRepository(value.repository) && { repository: value.repository }),
    };
  } catch { /* Use defaults when storage is unavailable. */ }
  return { source: "local" };
}

export function saveSshGitHubPreference(identity: string, value: SshGitHubPreference): void {
  localStorage.setItem(sshPreferenceKey(identity), JSON.stringify(value));
}

/** The account this computer reads GitHub with: the preferred login when one is saved, else gh's active account. */
export function chooseGitHubAccount(accounts: GitHubAccount[] | null, preferred?: string): GitHubAccount | undefined {
  return accounts?.find(account => preferred ? account.login.toLowerCase() === preferred.toLowerCase() : account.active);
}

/** The chosen account's login (`chooseGitHubAccount`), unless GitHub reports that account in error or timed out. */
export function browseGitHubLogin(accounts: GitHubAccount[] | null, preferred?: string): string | undefined {
  const chosen = chooseGitHubAccount(accounts, preferred);
  return chosen?.state === "error" || chosen?.state === "timeout" ? undefined : chosen?.login;
}

/** The repository this computer reads GitHub from: the saved one, else the first one found on the SSH host. */
export function browseGitHubRepository(preference: Pick<SshGitHubPreference, "repository">, repositories: string[] | null): string | undefined {
  return preference.repository ?? repositories?.[0];
}

export async function discoverSshGitHubRepositories(cwd: string): Promise<string[]> {
  const result = await invoke<string[]>("ssh_github_repositories", { cwd });
  if (!Array.isArray(result) || result.some(name => typeof name !== "string" || !normalizeGitHubRepository(name))) {
    throw new Error("Could not read the project's GitHub repositories.");
  }
  return result;
}
export interface SshGitHubAccounts {
  host: string;
  identity: string;
  list: AccountList | null;
  error: string;
  reload: () => void;
}
let pendingList: Promise<AccountList> | undefined;

async function requestAccounts<T>(args: Record<string, unknown>, isResponse: (value: unknown) => value is T, incompatible = unsupported): Promise<T> {
  let response: unknown;
  try {
    response = await invoke("github_accounts", args);
  } catch (failure) {
    const message = errMessage(failure);
    if (/^unknown command:\s*(?:review|accounts)\b/i.test(message) ||
        message.startsWith("unavailable: The selected Keryx CLI did not return a valid Review response.")) {
      throw new Error(incompatible);
    }
    throw failure;
  }
  if (!isResponse(response)) throw new Error(incompatible);
  return response;
}

function isAccountList(value: unknown): value is AccountList {
  return value !== null && typeof value === "object" && "accounts" in value && Array.isArray(value.accounts)
    && value.accounts.every((account) => account && typeof account.login === "string" && typeof account.active === "boolean");
}

function isProjectAccount(value: unknown): value is ProjectGitHubAccount {
  return value !== null && typeof value === "object"
    && "eligible" in value && typeof value.eligible === "boolean"
    && "configured" in value && typeof value.configured === "boolean"
    && "login" in value && (value.login === null || typeof value.login === "string");
}

export function listGitHubAccounts(): Promise<AccountList> {
  pendingList ??= requestAccounts({ action: "list" }, isAccountList).finally(() => { pendingList = undefined; });
  return pendingList;
}

/**
 * The same list as `listGitHubAccounts`, read on its own: it never joins a read already in flight, and no later caller
 * joins it. For a reader that runs unprompted (the GitHub layer's D7 check), so a list started before `gh auth login`
 * cannot answer a refresh made after it.
 */
export function readGitHubAccounts(): Promise<AccountList> {
  return requestAccounts({ action: "list" }, isAccountList);
}

export function listSshGitHubAccounts(identity: string, boundLogin: string | null): Promise<AccountList> {
  return requestAccounts({ action: "list", cwd: identity, boundLogin }, isAccountList, "Update Keryx on the SSH host to use GitHub accounts.");
}

export function sshGitHubLogin(binding: ProjectGitHubAccount | null, list: AccountList | null): string | undefined {
  if (!binding || !list) return undefined;
  const selected = list.accounts.find(account => binding.configured
    ? account.login.toLowerCase() === binding.login?.toLowerCase()
    : account.active);
  return selected?.state === "error" || selected?.state === "timeout" ? undefined : selected?.login;
}

export function getProjectGitHubAccount(cwd: string): Promise<ProjectGitHubAccount> {
  return requestAccounts({ cwd, action: "project" }, isProjectAccount);
}

export function bindProjectGitHubAccount(cwd: string, login: string | null): Promise<ProjectGitHubAccount> {
  return requestAccounts({ cwd, action: "bind", ...(login ? { login } : { skip: true }) }, isProjectAccount);
}
