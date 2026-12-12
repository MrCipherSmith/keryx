import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errMessage } from "../lib/format";
import {
  browseGitHubLogin, readSshGitHubPreference, saveSshGitHubPreference, sshGitHubLogin,
  type AccountList, type discoverSshGitHubRepositories, type getProjectGitHubAccount, type listGitHubAccounts, type listSshGitHubAccounts,
  type LocalGitHubRead, type ProjectGitHubAccount, type SshGitHubAccounts,
} from "../platform/githubAccounts";
import type { projectRegister } from "../platform/projects";
import type { SshGitHubBrowsing } from "../project/GitHubSettings";
import type { GitHubAccountState, GitHubSource } from "./gates";

/** The platform reads the account state makes; injected so the layer's tests need no module mocks. */
export interface GitHubAccountDeps {
  projectRegister: typeof projectRegister;
  getProjectGitHubAccount: typeof getProjectGitHubAccount;
  listGitHubAccounts: typeof listGitHubAccounts;
  listSshGitHubAccounts: typeof listSshGitHubAccounts;
  discoverSshGitHubRepositories: typeof discoverSshGitHubRepositories;
}

export interface GitHubAccountOptions {
  identity: string;
  cwd: string;
  host?: string | undefined;
  deps: GitHubAccountDeps;
  /** Project Settings' link to this computer's accounts in Settings → Integrations (the window's navigation). */
  onLocalIntegrations: () => void;
}

/**
 * The project's GitHub account, as `ProjectWindow` held it before the GitHub layer (App.tsx at 925cff9fa): the
 * project binding, the SSH host's and this computer's account lists, the SSH reading preference, and the two
 * logins. Added for spec §7.2: the D7 read of `gh`'s active account and the account read state.
 */
export function useGitHubAccountState({ identity, cwd, host, deps, onLocalIntegrations }: GitHubAccountOptions) {
  const [githubAccount, setGitHubAccount] = useState<ProjectGitHubAccount | null>(null);
  const [sshAccountList, setSshAccountList] = useState<AccountList | null>(null);
  const [sshAccountError, setSshAccountError] = useState("");
  const reviewViewer = host ? sshGitHubLogin(githubAccount, sshAccountList) : githubAccount?.login ?? undefined;
  const [sshPreference, setSshPreference] = useState(() => readSshGitHubPreference(identity));
  const [desktopAccounts, setDesktopAccounts] = useState<AccountList | null>(null);
  const [desktopAccountError, setDesktopAccountError] = useState("");
  const [sshRepositories, setSshRepositories] = useState<string[] | null>(null);
  const [sshRepositoryError, setSshRepositoryError] = useState("");
  const localBrowsing = !!host && sshPreference.source === "local";
  const desktopLogin = browseGitHubLogin(desktopAccounts?.accounts ?? null, sshPreference.login);
  const browseRepository = sshPreference.repository ?? sshRepositories?.[0];
  const localGitHub = useMemo<LocalGitHubRead | undefined>(() => localBrowsing && desktopLogin && browseRepository
    ? { login: desktopLogin, repository: browseRepository } : undefined, [localBrowsing, desktopLogin, browseRepository]);
  const boardViewer = localBrowsing ? desktopLogin : reviewViewer;
  const [githubAccountError, setGitHubAccountError] = useState("");
  const accountRevision = useRef(0);
  const registration = useRef<Promise<void> | null>(null);

  // D7: a local project with no binding decision reads with `gh`'s active account, so the layer asks whether there is one.
  // The answer never delays the project account; a failed list read counts as no active account.
  const [ghActive, setGhActive] = useState<boolean | null>(null);
  const ghRevision = useRef(0);
  const readGhActive = useCallback(() => {
    const revision = ++ghRevision.current;
    void deps.listGitHubAccounts()
      .then(list => list.accounts.some(account => account.active), () => false)
      .then(active => { if (revision === ghRevision.current) setGhActive(active); });
  }, [deps]);

  const refreshGitHubAccount = useCallback(async () => {
    const revision = ++accountRevision.current;
    try {
      registration.current ??= deps.projectRegister(identity).catch((failure: unknown) => {
        registration.current = null;
        throw failure;
      });
      await registration.current;
      const account = await deps.getProjectGitHubAccount(host ? identity : cwd);
      let list: AccountList | null = null;
      let accountListError = "";
      if (host) {
        try { list = await deps.listSshGitHubAccounts(identity, account.login); }
        catch (failure) { accountListError = errMessage(failure); }
      }
      if (revision !== accountRevision.current) return;
      setGitHubAccount(account);
      setGitHubAccountError("");
      setSshAccountList(list);
      setSshAccountError(accountListError);
      if (!host && account.eligible && !account.configured) readGhActive();
    } catch (failure) {
      if (revision !== accountRevision.current) return;
      setGitHubAccountError(errMessage(failure));
      if (host) setSshAccountList(null);
    }
  }, [cwd, host, identity, deps, readGhActive]);
  const localGitHubRevision = useRef(0);
  const refreshSshBrowsing = useCallback(() => {
    if (!host) return;
    const revision = ++localGitHubRevision.current;
    const register = registration.current ??= deps.projectRegister(identity).catch((failure: unknown) => {
      registration.current = null;
      throw failure;
    });
    void deps.listGitHubAccounts().then(result => {
      if (localGitHubRevision.current !== revision) return;
      setDesktopAccounts(result);
      setDesktopAccountError("");
    }, error => {
      if (localGitHubRevision.current !== revision) return;
      setDesktopAccounts(null);
      setDesktopAccountError(errMessage(error));
    });
    void register.then(() => deps.discoverSshGitHubRepositories(identity)).then(result => {
      if (localGitHubRevision.current !== revision) return;
      setSshRepositories(result);
      setSshRepositoryError("");
    }, error => {
      if (localGitHubRevision.current !== revision) return;
      setSshRepositories(null);
      setSshRepositoryError(errMessage(error));
    });
  }, [host, identity, deps]);
  useEffect(() => {
    refreshSshBrowsing();
    window.addEventListener("focus", refreshSshBrowsing);
    return () => {
      localGitHubRevision.current++;
      window.removeEventListener("focus", refreshSshBrowsing);
    };
  }, [refreshSshBrowsing]);
  useEffect(() => {
    if (!host) return;
    const reloadPreference = (event: StorageEvent) => {
      if (event.key === null || event.key === `keryx.desktop.sshGitHub.${identity}`) setSshPreference(readSshGitHubPreference(identity));
    };
    window.addEventListener("storage", reloadPreference);
    return () => window.removeEventListener("storage", reloadPreference);
  }, [host, identity]);
  const reload = useCallback(() => void refreshGitHubAccount(), [refreshGitHubAccount]);
  const sshGitHub: SshGitHubAccounts | undefined = host ? {
    host, identity, list: sshAccountList, error: githubAccountError || sshAccountError, reload,
  } : undefined;

  useEffect(() => {
    const refresh = () => void refreshGitHubAccount();
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      accountRevision.current += 1;
      window.removeEventListener("focus", refresh);
    };
  }, [refreshGitHubAccount]);

  const browsing: SshGitHubBrowsing | undefined = host ? {
    accounts: desktopAccounts?.accounts ?? null, accountError: desktopAccountError, repositories: sshRepositories,
    repositoryError: sshRepositoryError, preference: sshPreference, reload: refreshSshBrowsing,
    save: choice => { saveSshGitHubPreference(identity, choice); setSshPreference(choice); },
    onLocalIntegrations,
  } : undefined;

  /** Project Settings saved a binding: it replaces any read in flight (an SSH project reads its host list again). */
  const applySaved = useCallback((account: ProjectGitHubAccount) => {
    accountRevision.current += 1;
    setGitHubAccount(account);
    setGitHubAccountError("");
    if (host) void refreshGitHubAccount();
  }, [host, refreshGitHubAccount]);

  const source: GitHubSource = host ? localBrowsing ? "this-computer" : "ssh-host" : "project";
  // §7.2: ready once the project account was read and, the first time, every read its gate needs has settled.
  const gateReadsSettled = githubAccount !== null && (host
    ? !localBrowsing || ((!!desktopAccounts || !!desktopAccountError) && (!!sshRepositories || !!sshRepositoryError))
    : !(githubAccount.eligible && !githubAccount.configured) || ghActive !== null);
  const [settledOnce, setSettledOnce] = useState(false);
  if (gateReadsSettled && !settledOnce) setSettledOnce(true);
  const state: GitHubAccountState = settledOnce || gateReadsSettled ? "ready"
    : githubAccount === null && githubAccountError ? "error" : "loading";

  return {
    state, source, project: githubAccount, error: githubAccountError, ssh: sshGitHub, browsing, reload, applySaved,
    reviewViewer, boardViewer, localBrowsing, localGitHub, desktopLogin, ghActive: ghActive === true,
  };
}
