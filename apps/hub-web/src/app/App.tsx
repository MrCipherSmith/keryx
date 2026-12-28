import { clearPending } from "../state/pending";
import { clearQuickStartUnresolved } from "../features/managed-work/quick-start-unresolved";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  LayoutDashboard,
  GitBranch,
  BookOpen,
  MessageSquare,
  Code2,
  Send,
  History,
  RefreshCw,
  LogOut,
  FolderKanban,
  Monitor,
  MessagesSquare,
  Play,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  Layers,
  Settings2,
  KeyRound,
  Archive,
  Bell,
  PanelsTopLeft,
} from "lucide-react";
import type { Principal, Project } from "../api/types";
import {
  ApiError,
  deleteJson,
  errorMessage,
  getJson,
  postJson,
  resetClient,
  setAuthLossHandler,
} from "../api/client";
import { useRemoteEvents } from "../api/remote-hooks";
import { useDraftStore } from "../state/drafts";
import { HubContext, isPerPersonSignIn } from "./hub-context";
import { DataAccessStatement } from "./data-access";
import {
  isPersonalTab,
  navigate,
  resetNavigation,
  tabs,
  useLocation,
  type Tab,
} from "./navigation";
import {
  Button,
  EmptyState,
  Field,
  Input,
  Notice,
  Select,
} from "../components/ui";
import { ThemeSelect } from "../theme";
import { ProjectDeletion } from "../features/project-deletion";
import { revokeThisDeviceBeforeSignOut } from "../features/push/api";
import type { HubPreferences } from "../../../../src/hub/contracts";
const ManagedWorkView = lazy(() =>
  import("../features/managed-work/view").then((m) => ({
    default: m.ManagedWorkView,
  })),
);
const ProjectsView = lazy(() =>
  import("../features/workflow").then((module) => ({
    default: module.ProjectsView,
  })),
);
const GlobalFlowsView = lazy(() =>
  import("../features/workflow").then((module) => ({
    default: module.GlobalFlowsView,
  })),
);
const OverviewView = lazy(() =>
  import("../features/workflow").then((module) => ({
    default: module.OverviewView,
  })),
);
const FlowsView = lazy(() =>
  import("../features/workflow").then((module) => ({
    default: module.FlowsView,
  })),
);
const DocumentsView = lazy(() =>
  import("../features/context").then((module) => ({
    default: module.DocumentsView,
  })),
);
const ProposalsView = lazy(() =>
  import("../features/context").then((module) => ({
    default: module.ProposalsView,
  })),
);
const RevisionsView = lazy(() =>
  import("../features/context").then((module) => ({
    default: module.RevisionsView,
  })),
);
const DeliveryView = lazy(() =>
  import("../features/context").then((module) => ({
    default: module.DeliveryView,
  })),
);
const HistoryView = lazy(() =>
  import("../features/context").then((module) => ({
    default: module.HistoryView,
  })),
);
const MachinesView = lazy(() =>
  import("../features/remote").then((module) => ({
    default: module.MachinesView,
  })),
);
const SessionsView = lazy(() =>
  import("../features/remote").then((module) => ({
    default: module.SessionsView,
  })),
);
const RunsView = lazy(() =>
  import("../features/remote").then((module) => ({ default: module.RunsView })),
);
const PersonalTokensView = lazy(() =>
  import("../features/personal-tokens").then((module) => ({
    default: module.PersonalTokensView,
  })),
);
const PushSettingsView = lazy(() =>
  import("../features/push/view").then((module) => ({
    default: module.PushSettingsView,
  })),
);
const SessionLibraryView = lazy(() =>
  import("../features/session-library/view").then((module) => ({
    default: module.SessionLibraryView,
  })),
);
const FoliosView = lazy(() =>
  import("../features/folios/view").then((module) => ({
    default: module.FoliosView,
  })),
);
function RemoteUpdates({ projectIds }: { projectIds: string[] }) {
  const online = useRemoteEvents(projectIds);
  const { t } = useTranslation("remote");
  return (
    <p role="status" className="mb-4 text-xs text-slate-500">
      {t(online ? "connected" : "disconnected")}
    </p>
  );
}
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 15000 },
    mutations: { retry: false },
  },
});
let bootstrapPending:
  | Promise<{ principal: Principal | null; sso: boolean }>
  | undefined;
async function bootstrap() {
  if (!bootstrapPending)
    bootstrapPending = (async () => {
      try {
        return {
          principal: (await getJson<{ principal: Principal }>("/session"))
            .principal,
          sso: false,
        };
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        const config = await getJson<{ cloudflareAccessEnabled: boolean }>(
          "/auth/config",
        );
        if (!config.cloudflareAccessEnabled)
          return { principal: null, sso: false };
        return {
          principal: (
            await postJson<{ principal: Principal }>("/session/cloudflare", {})
          ).principal,
          sso: true,
        };
      }
    })().finally(() => {
      bootstrapPending = undefined;
    });
  return bootstrapPending;
}
const icons: Record<Tab, typeof LayoutDashboard> = {
  overview: LayoutDashboard,
  flows: GitBranch,
  work: Layers,
  documents: BookOpen,
  proposals: MessageSquare,
  code: Code2,
  delivery: Send,
  history: History,
  machines: Monitor,
  sessions: MessagesSquare,
  library: Archive,
  folios: PanelsTopLeft,
  runs: Play,
  tokens: KeyRound,
  notifications: Bell,
};
function PersonalSettings({ principal, closeMenu }: { principal: Principal; closeMenu: () => void }) {
  const { i18n, t } = useTranslation();
  const client = useQueryClient();
  const personal = isPerPersonSignIn(principal);
  const key = ["personal-settings", principal.id];
  const preferences = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getJson<HubPreferences>("/preferences", signal),
    enabled: personal,
  });
  const save = useMutation({
    mutationFn: (patch: Partial<HubPreferences>) => postJson<HubPreferences>("/preferences", patch),
    onSuccess: (value) => client.setQueryData(key, value),
  });
  const language = preferences.data?.language;
  useEffect(() => {
    if (language) void i18n.changeLanguage(language);
  }, [i18n, language]);
  const remote = personal && preferences.isSuccess;
  const busy = save.isPending || (personal && preferences.isPending);
  return (
    <>
      <ThemeSelect preferred={preferences.data?.theme} disabled={busy} onSelect={remote ? (theme) => save.mutate({ theme }) : undefined} />
      <Locale disabled={busy} onSelect={remote ? (language) => save.mutate({ language }) : undefined} />
      {save.error ? <span role="alert">{errorMessage(save.error)}</span> : null}
      <Button
        variant="secondary"
        onClick={() => {
          navigate({ tab: "tokens" });
          closeMenu();
          document.getElementById("main-content")?.focus();
        }}
      >
        <KeyRound size={14} aria-hidden="true" />
        {t("menu", { ns: "tokens" })}
      </Button>
      <Button
        variant="secondary"
        onClick={() => {
          navigate({ tab: "notifications" });
          closeMenu();
          document.getElementById("main-content")?.focus();
        }}
      >
        <Bell size={14} aria-hidden="true" />
        {t("menu", { ns: "push" })}
      </Button>
    </>
  );
}
function Locale({ onSelect, disabled }: { onSelect?: (language: "ru" | "en") => void; disabled?: boolean } = {}) {
  const { i18n, t } = useTranslation("common");
  return (
    <div
      className="inline-flex rounded-lg border border-slate-200 bg-white p-1"
      role="group"
      aria-label={t("language")}
    >
      {(["ru", "en"] as const).map((lang) => (
        <button
          key={lang}
          type="button"
          aria-pressed={i18n.language === lang}
          disabled={disabled}
          onClick={() => onSelect ? onSelect(lang) : void i18n.changeLanguage(lang)}
          className={
            "rounded-md px-2 py-1 text-xs font-bold focus-visible:outline-2 focus-visible:outline-emerald-700 " +
            (i18n.language === lang
              ? "bg-emerald-800 text-white"
              : "text-slate-500 hover:bg-slate-100")
          }
        >
          {lang.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
function InterfacePreferences({ children }: { children: React.ReactNode | ((close: () => void) => React.ReactNode) }) {
  const { t } = useTranslation("common");
  const disclosure = useRef<HTMLDetailsElement>(null);
  const close = () => {
    if (disclosure.current) disclosure.current.open = false;
  };
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const element = disclosure.current;
      if (element?.open && event.target instanceof Node && !element.contains(event.target))
        element.open = false;
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, []);
  return <details ref={disclosure} className="workspace-preferences" onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
      event.currentTarget.open = false;
  }} onKeyDown={event => {
    if (event.key === "Escape" && event.currentTarget.open) {
      event.preventDefault();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }
  }}>
    <summary className="hub-button hub-button-secondary" aria-label={t("interfaceSettings")}>
      <Settings2 size={16} aria-hidden="true" />
    </summary>
    <div className="workspace-preferences-panel">{typeof children === "function" ? children(close) : children}</div>
  </details>;
}
function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark">K</span>
      <span>
        Keryx <small>Team Hub</small>
      </span>
    </div>
  );
}
const railPreferenceKey = "keryx.hub.rail";
function savedRailPreference(): boolean | null {
  try {
    const value = localStorage.getItem(railPreferenceKey);
    if (value === "collapsed" || value === "expanded") return value === "collapsed";
  } catch {
    /* Navigation still works without storage. */
  }
  return null;
}
function Shell({
  principal,
  scopeKey,
  onRefresh,
  onLogout,
}: {
  principal: Principal;
  scopeKey: number;
  onRefresh: () => Promise<void>;
  onLogout: () => Promise<void>;
}) {
  const [railOverride, setRailOverride] = useState(savedRailPreference);
  const { t, i18n } = useTranslation("common");
  const ru = i18n.language.startsWith("ru");
  const location = useLocation();
  const railCollapsed = railOverride ?? (location.tab === "sessions" && !!location.sessionId);
  const railLabel = railCollapsed
    ? (ru ? "Развернуть меню" : "Expand menu")
    : (ru ? "Свернуть меню" : "Collapse menu");
  const RailIcon = railCollapsed ? PanelLeftOpen : PanelLeftClose;
  const toggleRail = () => {
    const collapsed = !railCollapsed;
    setRailOverride(collapsed);
    try {
      localStorage.setItem(railPreferenceKey, collapsed ? "collapsed" : "expanded");
    } catch {
      /* Keep the choice for the current page. */
    }
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [menu, setMenu] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const projects = useQuery({
    queryKey: [scopeKey, "projects"],
    queryFn: ({ signal }) =>
      getJson<{ projects: Project[] }>("/projects", signal),
  });
  const projectId = location.projectId;
  const active = projects.data?.projects.find((p) => p.id === projectId);
  const views: Record<Tab, React.ReactNode> = {
    overview: <OverviewView />,
    work: <ManagedWorkView />,
    flows: projectId ? <FlowsView /> : <GlobalFlowsView />,
    documents: <DocumentsView />,
    proposals: <ProposalsView />,
    code: <RevisionsView />,
    delivery: <DeliveryView />,
    history: <HistoryView />,
    machines: <MachinesView />,
    sessions: <SessionsView />,
    library: <SessionLibraryView />,
    folios: <FoliosView />,
    runs: <RunsView />,
    tokens: <PersonalTokensView />,
    notifications: <PushSettingsView />,
  };
  const action = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const closeMenu = () => {
    setMenu(false);
    menuTrigger.current?.focus();
  };
  useEffect(() => {
    if (menu)
      navRef.current?.querySelector("button")?.focus();
  }, [menu]);
  const personalPage = isPersonalTab(location.tab);
  const switchProject = (nextProjectId: string | null) => {
    navigate({
      projectId: nextProjectId,
      tab: location.tab === "machines" || location.tab === "flows" || personalPage ? location.tab : "overview",
      flowId: undefined,
      machineId: undefined,
    });
  };
  const navTabs = projectId
    ? tabs
    : (["overview", "flows", "machines"] as Tab[]);
  const label = (tab: Tab) =>
    tab === "work"
      ? ru
        ? "Работа над проектом"
        : "Managed work"
      : ["machines", "sessions", "runs"].includes(tab)
        ? t(tab, { ns: "remote" })
        : tab === "library" || tab === "folios"
          ? t("nav", { ns: tab })
          : t("nav." + tab);
  return (
    <HubContext.Provider
      value={{
        projectId,
        principal,
        scopeKey,
        location,
        navigate,
        refresh: onRefresh,
      }}
    >
      <div className={"app-shell" + (railCollapsed ? " rail-collapsed" : "")}>
        <a className="skip-link" href="#main-content">
          {ru ? "К содержимому" : "Skip to content"}
        </a>
        <aside
          id="hub-sidebar"
          className={"sidebar " + (menu ? "sidebar-open" : "")}
          onKeyDown={(event) => {
            if (menu && event.key === "Escape") {
              event.preventDefault();
              closeMenu();
            }
          }}
        >
          <div className="sidebar-brand">
            <Brand />
            <button
              type="button"
              className="desktop-rail-toggle"
              aria-label={railLabel}
              title={railLabel}
              aria-controls="hub-sidebar"
              aria-expanded={!railCollapsed}
              onClick={toggleRail}
            >
              <RailIcon size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="mobile-menu"
              aria-label={ru ? "Закрыть навигацию" : "Close navigation"}
              onClick={closeMenu}
            >
              <X size={18} />
            </button>
          </div>
          <nav ref={navRef} className="nav-list" aria-label={t("appName")}>
            {navTabs.map((tab) => {
              const Icon = icons[tab];
              return (
                <button
                  type="button"
                  key={tab}
                  onClick={() => {
                    navigate({
                      tab,
                      documentId: undefined,
                      flowId: undefined,
                      revisionId: undefined,
                      sessionId: undefined,
                      syncedSessionId: undefined,
                      folioId: undefined,
                      liveShellId: undefined,
                      runId: undefined,
                      machineId: undefined,
                    });
                    setMenu(false);
                    document.getElementById("main-content")?.focus();
                  }}
                  aria-label={label(tab)}
                  title={label(tab)}
                  aria-current={location.tab === tab ? "page" : undefined}
                  className={
                    "nav-item " + (location.tab === tab ? "nav-active" : "")
                  }
                >
                  <Icon size={17} aria-hidden="true" />
                  <span className="nav-label">{label(tab)}</span>
                </button>
              );
            })}
          </nav>
          <div className="sidebar-projects">
            <span>{t("projects")}</span>
            {projects.data?.projects.map((p) => (
              <button
                type="button"
                key={p.id}
                aria-label={p.name}
                title={p.name}
                aria-current={projectId === p.id ? "true" : undefined}
                className={
                  "nav-item " + (projectId === p.id ? "project-active" : "")
                }
                onClick={() => {
                  switchProject(p.id);
                  setMenu(false);
                  if (menu) document.getElementById("main-content")?.focus();
                }}
              >
                <span className="project-initial">{p.name.slice(0, 1)}</span>
                <span className="truncate">{p.name}</span>
              </button>
            ))}
          </div>
          <div className="identity">
            <p className="identity-kind">
              {t(
                principal.issuer && principal.subject && principal.email
                  ? "verifiedIdentity"
                  : "tokenIdentity",
              )}
            </p>
            <p className="identity-name">{principal.email ?? principal.id}</p>
            <p>
              {t(principal.kind)} · {t(principal.role)}
            </p>
            <Button
              variant="ghost"
              disabled={busy}
              aria-label={t("signOut")}
              title={t("signOut")}
              onClick={() => void action(onLogout)}
            >
              <LogOut size={14} />
              <span className="nav-label">{t("signOut")}</span>
            </Button>
          </div>
        </aside>
        <div className="workspace">
          <header className="workspace-header">
            <button
              ref={menuTrigger}
              type="button"
              className="mobile-menu"
              aria-label={ru ? "Открыть навигацию" : "Open navigation"}
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              <Menu size={18} />
            </button>
            <div className="workspace-breadcrumb">
              <FolderKanban className="workspace-breadcrumb-lead" size={16} aria-hidden="true" />
              {/* Below 400 px a selected project needs the room: the label gives way to the icon, the control stays. */}
              <button
                type="button"
                className={"shrink-0 whitespace-nowrap" + (active ? " workspace-breadcrumb-root" : "")}
                aria-label={t("projects")}
                onClick={() => navigate({ projectId: null, tab: "overview" })}
              >
                {active && <FolderKanban className="workspace-breadcrumb-root-icon" size={16} aria-hidden="true" />}
                <span className="workspace-breadcrumb-root-label">{t("projects")}</span>
              </button>
              {active && (
                <>
                  <span className="workspace-breadcrumb-separator">/</span>
                  <span className="min-w-0 truncate" title={active.name}>
                    {active.name}
                  </span>
                </>
              )}
            </div>
            <div className="workspace-tools">
              <label className="sr-only" htmlFor="hub-project-selector">
                {t("project")}
              </label>
              <Select
                id="hub-project-selector"
                value={projectId ?? ""}
                onChange={e => switchProject(e.target.value || null)}
              >
                <option value="">
                  {ru ? "Hub · все проекты" : "Hub · all projects"}
                </option>
                {projects.data?.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
              <DataAccessStatement />
              <InterfacePreferences>{close => <PersonalSettings key={principal.id} principal={principal} closeMenu={close} />}</InterfacePreferences>
              <Button
                variant="secondary"
                aria-label={t("refresh")}
                disabled={busy}
                onClick={() => void action(onRefresh)}
              >
                <RefreshCw size={15} className={busy ? "animate-spin" : ""} />
              </Button>
            </div>
          </header>
          <main id="main-content" tabIndex={-1} className="workspace-main">
            <Suspense fallback={<EmptyState>{t("loading")}</EmptyState>}>
              {error != null && (
                <Notice tone="error">{errorMessage(error, t)}</Notice>
              )}
              {personalPage ? (
                // Personal tokens and notifications are not project-scoped and need nothing from the project list.
                // Nothing below may replace the tokens page while the tab is open: it holds a value shown once.
                <>
                  {projects.error ? (
                    <Notice tone="error">
                      {errorMessage(projects.error, t)}{" "}
                      <Button
                        variant="secondary"
                        onClick={() => void projects.refetch()}
                      >
                        {t("retry")}
                      </Button>
                    </Notice>
                  ) : null}
                  <div key={scopeKey + ":" + location.tab}>{views[location.tab]}</div>
                </>
              ) : projects.isPending ? (
                <EmptyState>{t("loading")}</EmptyState>
              ) : projects.error ? (
                <Notice tone="error">
                  {errorMessage(projects.error, t)}{" "}
                  <Button
                    variant="secondary"
                    onClick={() => void projects.refetch()}
                  >
                    {t("retry")}
                  </Button>
                </Notice>
              ) : projectId && !active ? (
                <EmptyState>
                  {t("errors.not-found")}{" "}
                  <Button
                    onClick={() =>
                      navigate({ projectId: null, tab: "overview" })
                    }
                  >
                    {t("projects")}
                  </Button>
                </EmptyState>
              ) : !projectId &&
                !["flows", "machines"].includes(location.tab) ? (
                <ProjectsView />
              ) : (
                <div key={scopeKey + ":" + (projectId ?? "hub") + ":" + location.tab}>
                  <RemoteUpdates
                    projectIds={
                      projects.data?.projects.map((project) => project.id) ?? []
                    }
                  />
                  {views[location.tab]}
                  {location.tab === "overview" && active && principal.kind === "human" && principal.role === "operator" && !principal.readOnly ? (
                    <ProjectDeletion project={active} onDeleted={() => {
                      navigate({ projectId: null, tab: "overview" });
                      void projects.refetch();
                    }} />
                  ) : null}
                </div>
              )}
            </Suspense>
          </main>
        </div>
      </div>
    </HubContext.Provider>
  );
}
export function App() {
  const { t } = useTranslation("common");
  const [principal, setPrincipal] = useState<Principal | null>(null);
  const [scopeKey, setScope] = useState(0);
  const [mode, setMode] = useState<"loading" | "sso" | "token">("loading");
  const [error, setError] = useState<unknown>(null);
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(false);
  const principalRef = useRef(principal);
  principalRef.current = principal;
  const clear = () => {
    resetClient();
    void queryClient.cancelQueries();
    queryClient.clear();
    useDraftStore.getState().clearAll();
    clearPending();
    clearQuickStartUnresolved();
    resetNavigation();
    setPrincipal(null);
    setToken("");
    setScope((s) => s + 1);
  };
  const begin = async () => {
    setMode("loading");
    setError(null);
    try {
      const result = await bootstrap();
      setPrincipal(result.principal);
      setMode(result.sso ? "sso" : "token");
    } catch (e) {
      setError(e);
      setMode("sso");
    }
  };
  useEffect(() => {
    setAuthLossHandler((e) => {
      if (principalRef.current) {
        clear();
        setError(e);
        setMode("sso");
      }
    });
    void begin();
    return () => setAuthLossHandler(() => undefined);
  }, []);
  const refresh = async () => {
    const next = (await getJson<{ principal: Principal }>("/session"))
      .principal;
    if (next.id !== principalRef.current?.id) {
      clear();
      setPrincipal(next);
    } else setPrincipal(next);
    await queryClient.invalidateQueries();
  };
  const logout = async () => {
    // An explicit sign-out stops notifying this device first; an expired sign-in never comes here.
    if (principalRef.current && isPerPersonSignIn(principalRef.current))
      await revokeThisDeviceBeforeSignOut();
    const result = await deleteJson<{ ok: true; logoutUrl?: string }>(
      "/session",
    );
    clear();
    setMode("sso");
    if (result.logoutUrl) {
      const target = new URL(result.logoutUrl, window.location.origin);
      if (
        target.origin !== window.location.origin ||
        target.pathname !== "/cdn-cgi/access/logout" ||
        target.search ||
        target.hash
      )
        throw new ApiError(400, "invalid-logout", t("auth.safeLogout"));
      window.location.assign(target.href);
    }
  };
  const tokenLogin = async () => {
    setPending(true);
    setError(null);
    try {
      setPrincipal(
        (await postJson<{ principal: Principal }>("/session", { token }))
          .principal,
      );
      setToken("");
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
    }
  };
  return (
    <QueryClientProvider client={queryClient}>
      {principal ? (
        <Shell
          principal={principal}
          scopeKey={scopeKey}
          onRefresh={refresh}
          onLogout={logout}
        />
      ) : (
        <div className="min-h-screen bg-stone-50 p-5 sm:p-10">
          <div className="mx-auto flex max-w-6xl justify-between gap-4">
            <Brand />
            <InterfacePreferences><ThemeSelect /><Locale /></InterfacePreferences>
          </div>
          <main className="mx-auto mt-16 max-w-xl rounded-3xl border border-slate-200 bg-white p-7 shadow-sm sm:mt-24 sm:p-12">
            <h1 className="mb-5 text-2xl font-semibold text-slate-950">{t("auth.title")}</h1>
            {error != null && (
              <div className="mb-5">
                <Notice tone="error">{errorMessage(error, t)}</Notice>
              </div>
            )}
            {mode === "loading" ? (
              <p role="status" className="text-sm text-slate-500">
                {t("auth.checking")}
              </p>
            ) : mode === "token" ? (
              <form
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  if (token.trim()) void tokenLogin();
                }}
                className="space-y-4"
              >
                <Field label={t("auth.token")} hint={t("auth.tokenHelp")}>
                  <Input
                    type="password"
                    autoComplete="off"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                  />
                </Field>
                <Button type="submit" disabled={pending || !token.trim()}>
                  {t("auth.signIn")}
                </Button>
              </form>
            ) : (
              <div className="space-y-4">
                <Button onClick={() => void begin()}>{t("retry")}</Button>
                <Button
                  variant="secondary"
                  onClick={() => window.location.assign(window.location.href)}
                >
                  {t("auth.reload")}
                </Button>
                <p className="text-xs leading-relaxed text-slate-500">
                  {t("auth.recovery")}
                </p>
              </div>
            )}
          </main>
        </div>
      )}
    </QueryClientProvider>
  );
}
