import { useEffect, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { Dialog, EmptyState, Spinner } from "../components/ui";
import { errMessage } from "../lib/format";
import { invoke } from "../platform/backend";
import { bindProjectGitHubAccount, browseGitHubLogin, listGitHubAccounts, normalizeGitHubRepository, type GitHubAccount, type ProjectGitHubAccount, type SshGitHubAccounts, type SshGitHubPreference } from "../platform/githubAccounts";
import { LinkedProjectsSettings } from "./LinkedProjects";

export function ProjectGitHubAccountButton({ account, host, onOpen }: { account: Pick<ProjectGitHubAccount, "login" | "configured">; host?: string; onOpen?: () => void }) {
  const label = `GitHub · ${account.login ? `@${account.login}` : account.configured ? "Not connected" : "Active account in gh"}${host ? ` on ${host}` : ""}`;
  return <button type="button" className="btn btn-ghost btn-sm project-github-account"
    onClick={onOpen} title={`${label} · Open Project Settings`}>
    <Icon name="user" size={13} />
    <span className="truncate">{label}</span>
  </button>;
}

export function SshGitHubUnavailable({ ssh, account, onSettings }: {
  ssh: SshGitHubAccounts; account: ProjectGitHubAccount | null; onSettings: () => void;
}) {
  if (!ssh.list && !ssh.error) return <div className="loading-row" role="status"><Spinner /> Checking GitHub accounts on {ssh.host}…</div>;
  const title = ssh.error ? `Could not check GitHub on ${ssh.host}`
    : account?.login ? `@${account.login} is unavailable on ${ssh.host}`
    : ssh.list?.accounts.length ? `Choose a GitHub account on ${ssh.host}` : `No GitHub account connected on ${ssh.host}`;
  return <EmptyState title={title} icon="user" actions={<>
    <button className="btn" onClick={onSettings}>Project Settings</button>
    {ssh.error && <button className="btn" onClick={ssh.reload}>Retry</button>}
  </>}>
    {ssh.error || (account?.login ? `Reconnect @${account.login} or choose another saved account.` : undefined)}
  </EmptyState>;
}

export interface SshGitHubBrowsing {
  accounts: GitHubAccount[] | null;
  accountError: string;
  repositories: string[] | null;
  repositoryError: string;
  preference: SshGitHubPreference;
  reload: () => void;
  save: (choice: SshGitHubPreference) => void;
  onLocalIntegrations: () => void;
}

export function SshGitHubBrowsingUnavailable({ browsing, onSettings }: { browsing: SshGitHubBrowsing; onSettings: () => void }) {
  const { accounts, accountError, repositories, repositoryError, preference } = browsing;
  if ((!accounts && !accountError) || (!preference.repository && !repositories && !repositoryError)) {
    return <div className="loading-row" role="status"><Spinner /> Checking GitHub connection…</div>;
  }
  const repositoryMissing = !preference.repository && !repositories?.length;
  return <EmptyState title={repositoryMissing ? "Choose a GitHub repository" : "Choose a GitHub account on this computer"} icon="user"
    actions={<button className="btn" onClick={onSettings}>Project Settings</button>}>
    {repositoryMissing ? repositoryError || "Enter a GitHub repository URL in Project Settings." : accountError}
  </EmptyState>;
}

function SshGitHubBrowsingSettings({ host, browsing }: { host: string; browsing: SshGitHubBrowsing }) {
  const { accounts, repositories, accountError, repositoryError, preference, save, reload, onLocalIntegrations } = browsing;
  const [source, setSource] = useState(preference.source);
  const [login, setLogin] = useState(preference.login ?? "");
  const [repository, setRepository] = useState(preference.repository ?? "");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const detected = repositories?.[0];
  const automaticLogin = browseGitHubLogin(accounts);
  const listed = accounts?.some(account => account.login === login);
  return <section aria-label="Issues and pull requests GitHub connection">
    <h3>Issues and pull requests</h3>
    <label className="field">
      <span className="field-label">Read GitHub from</span>
      <select value={source} onChange={event => { setSource(event.target.value === "remote" ? "remote" : "local"); setSaved(false); }}>
        <option value="local">This computer</option>
        <option value="remote">SSH host · {host}</option>
      </select>
    </label>
    {source === "local" && <>
      <label className="field">
        <span className="field-label">GitHub account on this computer</span>
        <select value={login} onChange={event => { setLogin(event.target.value); setSaved(false); }}>
          <option value="">{automaticLogin ? `Use active account · @${automaticLogin}` : "Use active account"}</option>
          {login && !listed && <option value={login} disabled>@{login} — unavailable</option>}
          {accounts?.map(account => <option key={account.login} value={account.login} disabled={account.state === "error" || account.state === "timeout"}>@{account.login}</option>)}
        </select>
      </label>
      <label className="field">
        <span className="field-label">GitHub repository</span>
        <input value={repository} placeholder={detected ?? "https://github.com/owner/repository"}
          onChange={event => { setRepository(event.target.value); setError(""); setSaved(false); }} />
      </label>
      <p className="settings-row-help">{detected ? `Detected on ${host}: ${detected}. Leave blank to use it.`
        : repositoryError || (repositories ? "Enter the repository URL to link it manually." : `Looking for the repository on ${host}…`)}</p>
      {accountError && <p className="field-error" role="alert">{accountError}</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="settings-actions">
        <button className="btn btn-ghost" onClick={onLocalIntegrations}>Manage accounts on this computer</button>
        <button className="btn btn-ghost" onClick={reload}>Refresh connection</button>
      </div>
    </>}
    <div className="settings-actions">
      <button className="btn" onClick={() => {
        const override = repository.trim() ? normalizeGitHubRepository(repository) : undefined;
        if (source === "local" && repository.trim() && !override) { setError("Enter a GitHub.com repository URL or owner/repository."); return; }
        try {
          save({ source, ...(login && { login }), ...(override && { repository: override }) });
          setSaved(true);
        } catch (failure) { setError(errMessage(failure)); }
      }}>Save GitHub connection</button>
      {saved && <span role="status">Saved</span>}
    </div>
  </section>;
}

function useGitHubAccounts(ssh?: SshGitHubAccounts) {
  const managed = ssh !== undefined;
  const [accounts, setAccounts] = useState<GitHubAccount[] | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const pending = useRef(true);
  useEffect(() => {
    if (managed) return;
    let mounted = true;
    void listGitHubAccounts().then(
      (result) => {
        if (!mounted) return;
        pending.current = false;
        setAccounts(result.accounts);
      },
      (failure: unknown) => {
        if (!mounted) return;
        pending.current = false;
        setError(errMessage(failure));
      },
    );
    return () => { mounted = false; };
  }, [refresh, managed]);
  const reload = () => {
    if (pending.current) return;
    pending.current = true;
    setAccounts(null);
    setError("");
    setRefresh((revision) => revision + 1);
  };
  return ssh ? { accounts: ssh.list?.accounts ?? null, error: ssh.error, reload: ssh.reload, loading: !ssh.list && !ssh.error }
    : { accounts, error, reload, loading: accounts === null && !error };
}

export function GitHubIntegrations({ onRemoteLogin, ssh }: { onRemoteLogin?: () => Promise<void>; ssh?: SshGitHubAccounts } = {}) {
  const { accounts, error, reload, loading } = useGitHubAccounts(ssh);
  const [connecting, setConnecting] = useState(false);
  const [loginError, setLoginError] = useState("");
  const connect = async () => {
    setConnecting(true);
    setLoginError("");
    try {
      if (onRemoteLogin) await onRemoteLogin();
      else {
        await invoke("github_login");
        reload();
      }
    } catch (failure) {
      setLoginError(errMessage(failure));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <section className="settings-group" aria-labelledby="github-integration-title">
      <h2 id="github-integration-title">GitHub</h2>
      <div className="settings-row">
        <div className="settings-row-text">
          <div className="settings-row-title">{ssh ? `GitHub accounts on ${ssh.host}` : "GitHub accounts"}</div>
          <p className="settings-row-help">{ssh
            ? `Sign in on ${ssh.host}, then refresh this list.`
            : "Add accounts here, then choose which account each project uses in Project Settings."}</p>
        </div>
        <button className="btn btn-primary" disabled={connecting || (onRemoteLogin ? loading : accounts === null)} onClick={() => void connect()}>
          {connecting ? <Spinner /> : <Icon name="plus" />}
          Connect account
        </button>
      </div>
      {connecting && !onRemoteLogin ? <p role="status">Paste the one-time code on GitHub to finish signing in.</p> : null}
      {error || loginError ? <p className="field-error" role="alert">{loginError || error}</p> : null}
      {loading ? <div className="loading-row"><Spinner /> Loading accounts…</div> : null}
      {accounts?.length === 0 ? <p className="settings-row-help">{ssh ? `No GitHub accounts connected on ${ssh.host}.` : "No GitHub accounts connected."}</p> : null}
      {ssh?.list?.limited && <p className="settings-row-help">Update gh on {ssh.host} to see all saved accounts.</p>}
      {accounts?.length ? (
        <ul className="settings-account-list" aria-label="Connected GitHub accounts">
          {accounts.map((account) => (
            <li className="settings-row" key={account.login}>
              <Icon name="user" />
              <strong className="settings-row-text truncate">@{account.login}</strong>
              <span className="settings-row-help">{account.state === "error" ? "Sign-in required" : account.active ? "Active in gh" : "Saved in gh"}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="settings-actions">
        <button className="btn" disabled={loading || connecting} onClick={reload}><Icon name="refresh" /> Refresh accounts</button>
      </div>
    </section>
  );
}

interface ProjectSettingsProps {
  cwd: string;
  account: ProjectGitHubAccount | null;
  ssh?: SshGitHubAccounts;
  browsing?: SshGitHubBrowsing;
  effectiveLogin?: string;
  accountError: string;
  onRetryAccount: () => void;
  onboarding: boolean;
  onSaved: (account: ProjectGitHubAccount) => void;
  onClose: () => void;
  onIntegrations: () => void;
}

export function ProjectGitHubSettings({ cwd, account, ssh, browsing, effectiveLogin, accountError, onRetryAccount, onboarding, onSaved, onClose, onIntegrations }: ProjectSettingsProps) {
  const { accounts, error, reload, loading } = useGitHubAccounts(ssh);
  const [selection, setSelection] = useState<string | null>(null);
  const selectedLogin = selection ?? effectiveLogin ?? account?.login ?? "";
  const selectedAccount = accounts?.find(item => item.login.toLowerCase() === selectedLogin.toLowerCase());
  const canUse = selectedAccount && selectedAccount.state !== "error" && selectedAccount.state !== "timeout";
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const canSelect = account?.eligible === true;
  const save = async (login: string | null) => {
    setSaving(true);
    setSaveError("");
    try {
      onSaved(await bindProjectGitHubAccount(ssh?.identity ?? cwd, login));
    } catch (failure) {
      setSaveError(errMessage(failure));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={onboarding ? "Choose a GitHub account" : "Project Settings"}
      icon="settings"
      onClose={saving ? null : onClose}
      footer={
        <>
          <button className="btn" disabled={saving} onClick={onClose}>{onboarding ? "Later" : "Close"}</button>
          {canSelect && (onboarding || account?.login) ? (
            <button className="btn" disabled={saving} onClick={() => void save(null)}>
              {onboarding ? "Continue without GitHub" : "Disconnect from project"}
            </button>
          ) : null}
          {canSelect ? (
            <button className="btn btn-primary" disabled={saving || !canUse} onClick={() => void save(selectedAccount?.login ?? selectedLogin)}>
              {saving ? <Spinner /> : null}
              Use account
            </button>
          ) : null}
        </>
      }
    >
      {ssh && browsing && !onboarding && <SshGitHubBrowsingSettings host={ssh.host} browsing={browsing} />}
      {ssh && !onboarding && <h3>GitHub on {ssh.host}</h3>}
      {canSelect ? (
        <>
          <label className="field">
            <span className="field-label">{ssh ? `GitHub account on ${ssh.host}` : "GitHub account"}</span>
            <select value={selectedAccount?.login ?? selectedLogin} disabled={saving || !accounts?.length} onChange={(event) => setSelection(event.target.value)}>
              <option value="">Select an account</option>
              {selectedLogin && !selectedAccount ? <option value={selectedLogin} disabled>@{selectedLogin}{accounts ? " — unavailable" : ""}</option> : null}
              {accounts?.map(({ login, state }) => <option key={login} value={login} disabled={state === "error" || state === "timeout"}>
                @{login}{state === "error" ? " — sign-in required" : state === "timeout" ? " — verification timed out" : ""}
              </option>)}
            </select>
          </label>
          <p className="settings-row-help">{ssh ? "Reviews and the PR watcher use this account on the SSH host."
            : "Review and the PR watcher use this account across the project’s worktrees."}</p>
          {ssh?.list?.limited && <p className="settings-row-help">Update gh on {ssh.host} to see all saved accounts.</p>}
          {loading ? <div className="loading-row"><Spinner /> Loading accounts…</div> : null}
          {error || saveError ? <p className="field-error" role="alert">{saveError || error}</p> : null}
          <div className="settings-actions">
            {error || ssh ? <button className="btn btn-ghost" disabled={saving || loading} onClick={reload}>{error ? "Retry" : "Refresh accounts"}</button> : null}
            <button className="btn btn-ghost" disabled={saving} onClick={onIntegrations}>Manage GitHub accounts <Icon name="arrowRight" /></button>
          </div>
        </>
      ) : accountError ? (
        <>
          <p className="field-error" role="alert">{accountError}</p>
          <button className="btn" onClick={onRetryAccount}>Retry</button>
        </>
      ) : account === null ? (
        <div className="loading-row"><Spinner /> Loading project settings…</div>
      ) : <p className="settings-row-help">{ssh ? `Keryx on ${ssh.host} could not identify a GitHub repository for server-side actions.` : "This project has no GitHub.com remote."}</p>}
      {onboarding ? null : <LinkedProjectsSettings cwd={cwd} />}
    </Dialog>
  );
}
