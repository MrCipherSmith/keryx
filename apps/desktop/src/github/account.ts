import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errMessage } from "../lib/format";
import {
  browseGitHubLogin, browseGitHubRepository, readSshGitHubPreference, saveSshGitHubPreference, sshGitHubLogin,
  type AccountList, type discoverSshGitHubRepositories, type getProjectGitHubAccount, type listGitHubAccounts, type listSshGitHubAccounts,
  type LocalGitHubRead, type ProjectGitHubAccount, type readGitHubAccounts, type SshGitHubAccounts, type SshGitHubPreference,
} from "../platform/githubAccounts";
import type { projectRegister } from "../platform/projects";
import type { SshGitHubBrowsing } from "../project/GitHubSettings";
import type { GitHubAccountState, GitHubSource } from "./gates";

/** The platform reads the account state makes; injected so the layer's tests need no module mocks. */
export interface GitHubAccountDeps {
  projectRegister: typeof projectRegister;
  getProjectGitHubAccount: typeof getProjectGitHubAccount;
  /** This computer's accounts for an SSH project (shared with other readers of the list, as before the layer). */
  listGitHubAccounts: typeof listGitHubAccounts;
  /** The D7 read: its own request, never joined to another reader's list in flight. */
  readGitHubAccounts: typeof readGitHubAccounts;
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

/** What started a project account read: the window's own refreshes (mount, focus), or a caller's reload or save. */
type AccountRead = "automatic" | "explicit";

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
  const browseRepository = browseGitHubRepository(sshPreference, sshRepositories);
  const localGitHub = useMemo<LocalGitHubRead | undefined>(() => localBrowsing && desktopLogin && browseRepository
    ? { login: desktopLogin, repository: browseRepository } : undefined, [localBrowsing, desktopLogin, browseRepository]);
  const boardViewer = localBrowsing ? desktopLogin : reviewViewer;
  const [githubAccountError, setGitHubAccountError] = useState("");
  const accountRevision = useRef(0);
  const registration = useRef<Promise<void> | null>(null);

  // D7: a local project with no binding decision reads with `gh`'s active account, so the layer asks whether there is one.
  // The answer never delays the project account. A failed read keeps the answer held and reports in `ghError`.
  const [ghActive, setGhActive] = useState<boolean | null>(null);
  // The active account's login from the same read: the panel's Issues and the item modal read with it where there is no
  // binding (`boardViewer` is unset), as the Issues screen read with gh's active account before the GitHub group.
  const [ghLogin, setGhLogin] = useState<string | null>(null);
  const [ghError, setGhError] = useState("");
  const ghRevision = useRef(0);
  const ghHeld = useRef(false);
  const ghReading = useRef(false);
  const ghNeeded = useRef(false);
  const readGhActive = useCallback(() => {
    const revision = ++ghRevision.current;
    ghReading.current = true;
    void deps.readGitHubAccounts().then(list => {
      if (revision !== ghRevision.current) return;
      ghReading.current = false;
      ghHeld.current = true;
      const active = list.accounts.find(account => account.active);
      setGhActive(!!active);
      setGhLogin(active?.login ?? null);
      setGhError("");
    }, (failure: unknown) => {
      if (revision !== ghRevision.current) return;
      ghReading.current = false;
      setGhError(errMessage(failure));
    });
  }, [deps]);
  // Read on the first account read that needs it, when the project enters that case, and on an explicit reload or save.
  // A window focus reads it again only while no answer is held.
  const considerGh = useCallback((account: ProjectGitHubAccount, read: AccountRead) => {
    const needed = !host && account.eligible && !account.configured;
    const entered = needed && !ghNeeded.current;
    ghNeeded.current = needed;
    if (!needed) {
      // D7 no longer applies (the project was bound, or has no repository): its last failure says nothing about the
      // account now, and a read still in flight must not report one. Entering D7 again reads anew (`entered`).
      ghRevision.current += 1;
      ghReading.current = false;
      setGhError("");
      return;
    }
    if (read === "explicit" || entered || (!ghHeld.current && !ghReading.current)) readGhActive();
  }, [host, readGhActive]);

  const refreshGitHubAccount = useCallback(async (read: AccountRead) => {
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
      // §7.2: a failed re-read keeps the last good host list and reports only the error, so a connected group stays
      // (the window reads again on every focus). A host list that answers is taken as it is, unusable account included.
      if (list) setSshAccountList(list);
      setSshAccountError(accountListError);
      considerGh(account, read);
    } catch (failure) {
      // The binding and the host list read before stay, as they do for a local project; only the error is new.
      if (revision !== accountRevision.current) return;
      setGitHubAccountError(errMessage(failure));
    }
  }, [cwd, host, identity, deps, considerGh]);
  const localGitHubRevision = useRef(0);
  const refreshSshBrowsing = useCallback(() => {
    if (!host) return;
    const revision = ++localGitHubRevision.current;
    const register = registration.current ??= deps.projectRegister(identity).catch((failure: unknown) => {
      registration.current = null;
      throw failure;
    });
    // A failed read keeps the last good accounts and repositories (§7.2: a re-read failure does not disconnect) and
    // reports only the error; before any good read they stay null.
    void deps.listGitHubAccounts().then(result => {
      if (localGitHubRevision.current !== revision) return;
      setDesktopAccounts(result);
      setDesktopAccountError("");
    }, error => {
      if (localGitHubRevision.current !== revision) return;
      setDesktopAccountError(errMessage(error));
    });
    void register.then(() => deps.discoverSshGitHubRepositories(identity)).then(result => {
      if (localGitHubRevision.current !== revision) return;
      setSshRepositories(result);
      setSshRepositoryError("");
    }, error => {
      if (localGitHubRevision.current !== revision) return;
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
  const reload = useCallback(() => void refreshGitHubAccount("explicit"), [refreshGitHubAccount]);
  const sshError = githubAccountError || sshAccountError;
  const sshGitHub = useMemo<SshGitHubAccounts | undefined>(() => host ? {
    host, identity, list: sshAccountList, error: sshError, reload,
  } : undefined, [host, identity, sshAccountList, sshError, reload]);

  useEffect(() => {
    const refresh = () => void refreshGitHubAccount("automatic");
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      accountRevision.current += 1;
      window.removeEventListener("focus", refresh);
    };
  }, [refreshGitHubAccount]);

  const savePreference = useCallback((choice: SshGitHubPreference) => {
    saveSshGitHubPreference(identity, choice);
    setSshPreference(choice);
  }, [identity]);
  const browsing = useMemo<SshGitHubBrowsing | undefined>(() => host ? {
    accounts: desktopAccounts?.accounts ?? null, accountError: desktopAccountError, repositories: sshRepositories,
    repositoryError: sshRepositoryError, preference: sshPreference, reload: refreshSshBrowsing, save: savePreference,
    onLocalIntegrations,
  } : undefined, [host, desktopAccounts, desktopAccountError, sshRepositories, sshRepositoryError, sshPreference, refreshSshBrowsing,
    savePreference, onLocalIntegrations]);

  /** Project Settings saved a binding: it replaces any read in flight (an SSH project reads its host list again). */
  const applySaved = useCallback((account: ProjectGitHubAccount) => {
    accountRevision.current += 1;
    setGitHubAccount(account);
    setGitHubAccountError("");
    considerGh(account, "explicit");
    if (host) void refreshGitHubAccount("explicit");
  }, [host, refreshGitHubAccount, considerGh]);

  const source: GitHubSource = host ? localBrowsing ? "this-computer" : "ssh-host" : "project";
  // D7 is needed and no answer is held, so the local gate cannot be computed yet.
  const ghMissing = githubAccount !== null && !host && githubAccount.eligible && !githubAccount.configured && ghActive === null;
  // §7.2: ready once the project account was read and, the first time, every read its gate needs has settled.
  const gateReadsSettled = githubAccount !== null && (host
    ? !localBrowsing || ((!!desktopAccounts || !!desktopAccountError) && (!!sshRepositories || !!sshRepositoryError))
    : !ghMissing);
  const [settledOnce, setSettledOnce] = useState(false);
  if (gateReadsSettled && !settledOnce) setSettledOnce(true);
  // A failed D7 read with no answer held is `error`: both gates closed, no reasons. Our reading of §7.2, pending the
  // owner's confirmation. A failed re-read keeps the held answer and only sets `ghError`, never `error`.
  const state: GitHubAccountState = ghMissing ? ghError ? "error" : "loading"
    : settledOnce || gateReadsSettled ? "ready"
    : githubAccount === null && githubAccountError ? "error" : "loading";

  return {
    state, source, project: githubAccount, error: githubAccountError, ssh: sshGitHub, browsing, reload, applySaved,
    reviewViewer, boardViewer, localBrowsing, localGitHub, desktopLogin, ghActive: ghActive === true, ghLogin, ghError,
  };
}
