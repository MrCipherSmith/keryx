import { createDeliveryService } from "./delivery-service";
import { createWorkExecution } from "./work/execution";
import { createMutationQueue, type MutationQueueLimits } from "./mutation-queue";
import { createWorkHttp, validateWorkRepositories, type WorkRepositoryConfig } from "./work/http";
import {remoteBudgets,remoteBudgetsFromEnv} from './remote-v2/budgets';
import { createRemoteControl, type RemoteSocketData } from "./remote-v2";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import type { HubApplication, HubConfig, HubFlow, Principal } from "./contracts";
import { createAccessVerifier, readAccessRoles, validateAccessConfig, type AccessDependencies, type CloudflareAccessConfig, type VerifiedAccessIdentity } from "./cloudflare-access";
import { legacyReviewFingerprint, parseLegacyHistoryQuery } from "./legacy-review-contract";
import { fail, HubFailure, hubMutate, hubRead, object, returnLegacyFlow, sha256, text } from "./domain";
import { deliverRevision, inspectGitPublication } from "./git-delivery";
import { openHubStore } from "./store";
import { webAssets } from "./web";
import { hasProjectAccess } from "./session-sync/authorization";
import { DEFAULT_SESSION_SYNC_LIMITS, HUB_MAX_REQUEST_BYTES, PERSONAL_TOKEN_PREFIX, SESSION_SYNC_LIMIT_ENV, type SessionSyncLimits } from "./session-sync/contract";
import { createPersonalTokensHttp } from "./session-sync/personal-tokens-http";
import { createHubPush, isPresenceSeconds, PUSH_PRESENCE_SECONDS_RULE, resolvePushConfig, validatePushConfig, type PushConfig, type PushDependencies } from "./push";
import { parseEndpointHosts } from "./push/endpoint-policy";
import { createFoliosHttp } from "./folios/http";
import { createSessionSyncHttp } from "./session-sync/http";
import { authorizeAgentRequest, resolveNamedAgent, validateAgentCredentialsConfiguration } from "./agent-credentials";
export type HubServerConfig = HubConfig & { accessSessionSeconds?: number; mutationQueue?: Partial<MutationQueueLimits>; workManagement?: { enabled: boolean; repositories?:WorkRepositoryConfig[]; observerFetch?:(request:Request)=>Promise<Response> }; publicOrigin?: string; cloudflareAccess?: CloudflareAccessConfig; accessDependencies?: AccessDependencies; observeRemoteTransport?:(observation:import("./remote-v2").RemoteTransportObservation)=>void; remoteBudgets?:Partial<import('./remote-v2/budgets').RemoteBudgets>; sessionSync?: Partial<SessionSyncLimits>; push?: Partial<PushConfig>; pushDependencies?: PushDependencies };
const MAX_BODY = HUB_MAX_REQUEST_BYTES;
function json(value: unknown, status = 200, headers?: HeadersInit): Response {
  const h = new Headers(headers); h.set("Content-Type", "application/json; charset=utf-8"); h.set("Cache-Control", "no-store");
  h.set("X-Content-Type-Options", "nosniff"); return new Response(JSON.stringify(value), { status, headers: h });
}
function sameToken(a: string, b: string) { return timingSafeEqual(Buffer.from(sha256(a), "hex"), Buffer.from(sha256(b), "hex")); }
function principalForToken(token: string, config: HubConfig): Principal | undefined {
  if (sameToken(token, config.operatorToken)) return { id: "human:operator", kind: "human", role: "operator" };
  if (config.reviewerToken && sameToken(token, config.reviewerToken)) return { id: "human:reviewer", kind: "human", role: "reviewer" };
  const named = resolveNamedAgent(token, config);
  if (named) return named;
  if (sameToken(token, config.agentToken)) return { id: "agent:connector", kind: "agent", role: "agent" };
}
function credentialFor(actor: Principal, config: HubConfig): string { return actor.role === "operator" ? config.operatorToken : actor.role === "reviewer" ? config.reviewerToken ?? "" : config.agentToken; }
async function readJson(request: Request, maxBytes = MAX_BODY): Promise<unknown> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) fail(400, "json-required", "Expected application/json");
  if (Number(request.headers.get("content-length") ?? "0") > maxBytes) fail(413, "quota-exceeded", "Request exceeds quota");
  if (!request.body) fail(400, "invalid-json", "JSON body required");
  const reader = request.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); fail(413, "quota-exceeded", "Request exceeds quota"); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown; } catch { fail(400, "invalid-json", "Invalid JSON body"); }
}
/** A principal confined to a project list (a narrowed personal token) cannot write the project collection itself: a new project is outside every list. */
function denyConfinedProjectWrite(actor: Principal, path: string[], method: string): void {
  if (actor.projectIds !== undefined && path.length === 1 && path[0] === "projects" && method !== "GET") fail(403, "project-scope-denied", "A project-scoped principal cannot create projects");
}
function sessionSyncLimits(config: HubServerConfig): SessionSyncLimits {
  const limits = { ...DEFAULT_SESSION_SYNC_LIMITS, ...config.sessionSync };
  for (const key of Object.keys(DEFAULT_SESSION_SYNC_LIMITS) as (keyof SessionSyncLimits)[])
    if (!Number.isSafeInteger(limits[key]) || limits[key] < 1) throw new Error(`${SESSION_SYNC_LIMIT_ENV[key]} must be a positive integer`);
  if (limits.maxRequestBytes > HUB_MAX_REQUEST_BYTES) throw new Error(`${SESSION_SYNC_LIMIT_ENV.maxRequestBytes} must not exceed ${HUB_MAX_REQUEST_BYTES}`);
  return limits;
}
function validateConfig(config: HubServerConfig) {
  sessionSyncLimits(config);
  validatePushConfig(config.push);
  remoteBudgets(config.remoteBudgets);
  if(config.workManagement?.repositories!==undefined)validateWorkRepositories(config.workManagement.repositories);
  const tokens = [config.operatorToken, config.agentToken, ...(config.reviewerToken ? [config.reviewerToken] : [])];
  if (tokens.some((t) => typeof t !== "string" || t.length < 32) || new Set(tokens).size !== tokens.length) throw new Error("Hub requires distinct bootstrap tokens of at least 32 characters");
  if (!config.dataDir) throw new Error("Hub dataDir is required");
  validateAgentCredentialsConfiguration(config);
  if (config.publicOrigin && !/^https?:\/\//.test(config.publicOrigin)) throw new Error("Hub public origin must be an HTTP(S) origin");
  if (config.publicOrigin && new URL(config.publicOrigin).origin !== config.publicOrigin) throw new Error("Hub public origin must not include path or trailing slash");
  if (config.accessSessionSeconds !== undefined && (!Number.isSafeInteger(config.accessSessionSeconds) || config.accessSessionSeconds < 60 || config.accessSessionSeconds > 604800))
    throw new Error("KERYX_HUB_ACCESS_SESSION_SECONDS must be an integer between 60 and 604800");
  if (config.cloudflareAccess) {
    validateAccessConfig(config.cloudflareAccess);
    if (!config.publicOrigin?.startsWith("https://")) throw new Error("Cloudflare Access requires an HTTPS public origin");
    readAccessRoles(config.cloudflareAccess.rolesFile);
  }
}
export function createHubApplication(config: HubServerConfig): HubApplication {
  validateConfig(config); const store = openHubStore(config.dataDir,config.remoteBudgets); let closed = false;
  store.deliveries.markInterrupted();
  const access = config.cloudflareAccess ? createAccessVerifier(config.cloudflareAccess, config.accessDependencies) : undefined;
  const now = config.accessDependencies?.now ?? Date.now;
  const mutationQueue = createMutationQueue(config.mutationQueue);
  const serialized = mutationQueue.serialized;
  const cookieName = "keryx_hub_session";
  function sessionKey(request: Request): string | undefined {
    return request.headers.get("cookie")?.split(";").map((p) => p.trim()).find((p) => p.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  }
  function bearerIdentity(request: Request): Principal {
    const authorization = request.headers.get("authorization");
    const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
    const actor = token && (principalForToken(token, config) ?? personalTokenPrincipal(token)); if (!actor) fail(401, "unauthorized", "Invalid credentials");
    return actor;
  }
  /** A `kxp_` token acts as its owner: the principal is rebuilt like a browser sign-in, so the role is read live. */
  function personalTokenPrincipal(value: string): Principal | undefined {
    if (!value.startsWith(PERSONAL_TOKEN_PREFIX)) return undefined;
    const stored = store.personalTokens.resolve(value);
    if (!stored || stored.revokedAt !== undefined) return undefined;
    const person = accessPrincipal({ issuer: stored.issuer, subject: stored.subject, email: stored.email, expiresAt: Number.MAX_SAFE_INTEGER });
    store.personalTokens.recordUse(stored, now());
    return stored.projectIds ? { ...person, projectIds: [...stored.projectIds] } : person;
  }
  /** One reading of the roles file. */
  function accessRoles(): ReturnType<typeof readAccessRoles> {
    if (!config.cloudflareAccess) fail(401, "unauthorized", "Authentication required");
    try { return readAccessRoles(config.cloudflareAccess.rolesFile); }
    catch { fail(503, "access-unavailable", "Cloudflare Access role mapping is unavailable"); }
  }
  function accessPrincipal(identity: VerifiedAccessIdentity, roles = accessRoles()): Principal {
    const role = roles.get(identity.email);
    if (!role) fail(403, "access-denied", "Your Cloudflare identity is not authorized for Hub");
    return { id: `cloudflare:${sha256(JSON.stringify([identity.issuer, identity.subject]))}`, kind: "human", role, email: identity.email, issuer: identity.issuer, subject: identity.subject };
  }
  async function authenticate(request: Request): Promise<{ actor: Principal; cookie: boolean }> {
    if (request.headers.has("authorization")) return { actor: bearerIdentity(request), cookie: false };
    const key = sessionKey(request); const session = key ? store.session(sha256(key)) : undefined;
    if (!session || session.expiresAt <= now()) fail(401, "unauthorized", "Authentication required");
    if (session.accessIdentity) {
      if (!access) fail(401, "unauthorized", "Authentication required");
      const current = await access.verify(request.headers.get("cf-access-jwt-assertion"));
      if (current.issuer !== session.accessIdentity.issuer || current.subject !== session.accessIdentity.subject || current.email !== session.accessIdentity.email) fail(401, "unauthorized", "Session identity does not match");
      return { actor: accessPrincipal(current), cookie: true };
    }
    if (access && request.headers.has("cf-access-jwt-assertion")) fail(401, "sso-required", "Use Cloudflare Access to establish a Hub session");
    if (session.credentialDigest !== sha256(credentialFor(session.principal, config))) fail(401, "unauthorized", "Authentication required");
    return { actor: session.principal, cookie: true };
  }
  function checkOrigin(request: Request) {
    if (request.headers.get("origin") !== (config.publicOrigin ?? new URL(request.url).origin)) fail(403, "origin-denied", "Mutation origin does not match Hub origin");
  }
  function cookie(value: string, request: Request, maxAge = 43200) {
    const secure = new URL(config.publicOrigin ?? request.url).protocol === "https:" ? "; Secure" : "";
    return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
  }
  const workEnabled = config.workManagement?.enabled === true;
  const workRepositories = config.workManagement?.repositories ?? [];
  const protectedValues = (request: Request) => [
    config.operatorToken, config.agentToken, config.reviewerToken ?? '',
    ...workRepositories.map(repository => repository.github?.token ?? ''),
    request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '', sessionKey(request) ?? '',
  ];
  const push = createHubPush({ keys: store.push.keys, subscriptions: store.push.subscriptions, config: resolvePushConfig(config.push), publicOrigin: config.publicOrigin, dependencies: config.pushDependencies, authenticate, serialized, readJson, respond: json, now,
    // A push goes to whoever may control the session now: the roles file is read again for every trigger, as for a personal
    // token, and once per trigger, not once per person. A file that cannot be read fails every lookup of that trigger.
    principals: () => {
      let roles: ReturnType<typeof readAccessRoles> | undefined, failure: unknown;
      try { roles = accessRoles(); } catch (error) { failure = error; }
      return (owner) => {
        if (!roles) throw failure;
        return accessPrincipal({ issuer: owner.issuer, subject: owner.subject, email: owner.email, expiresAt: Number.MAX_SAFE_INTEGER }, roles);
      };
    },
    canOpenProject: (actor, projectId) => store.project(projectId) !== undefined && hasProjectAccess(actor, projectId) });
  const remote = createRemoteControl({ store, managedExecution:createWorkExecution(store), serialized, checkOrigin,
    observers: { now,
      liveShells: { transition: (event) => push.trigger({ type: event.type, kind: "shell", projectId: event.projectId, id: event.shellId }, event.onlyFor), localActivity: (event) => push.locallyActive(event.shellId), throttled: () => push.throttled() },
      sessionTransition: (event) => { push.trigger({ type: event.type, kind: "session", projectId: event.projectId, id: event.sessionId }); }, sessionThrottled: () => push.throttled() },
    workManagementEnabled:workEnabled,...(config.observeRemoteTransport?{observeTransport:config.observeRemoteTransport}:{}),
    transportAllowed(request) { const origin = new URL(config.publicOrigin ?? request.url); return origin.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]", "::1"].includes(origin.hostname); },
    async human(request) { const identity = await authenticate(request); if (!identity.cookie || identity.actor.kind !== "human") fail(403, "human-session-required", "Current human browser session required"); const key = sessionKey(request); if (!key) fail(401, "unauthorized", "Session required"); return { actor: identity.actor, sessionDigest: sha256(key) }; },
    authorityValid(auth, projectId, readOnly = false) {
      const stored = store.session(auth.sessionDigest);
      if (!stored || stored.expiresAt <= now() || stored.principal.id !== auth.actor.id) return false;
      const inScope = (principal: Principal) => projectId === undefined || !principal.projectIds || principal.projectIds.includes(projectId);
      if (stored.accessIdentity) {
        try { const current = accessPrincipal(stored.accessIdentity); return (current.role === "operator" || (readOnly && current.role === "reviewer")) && inScope(current); }
        catch { return false; }
      }
      return stored.principal.kind === "human" && (stored.principal.role === "operator" || (readOnly && stored.principal.role === "reviewer")) && inScope(stored.principal)
        && stored.credentialDigest === sha256(credentialFor(stored.principal, config));
    },
  });
  const work = createWorkHttp({ store, enabled: workEnabled, repositories: workRepositories,
    ...(config.workManagement?.observerFetch ? {observerFetch:config.workManagement.observerFetch} : {}),
    protectedValues, authenticate, checkOrigin, serialized, now });
  const syncedSessions = createSessionSyncHttp({ store, authenticate, checkOrigin, serialized, now, respond: json, limits: sessionSyncLimits(config), stopped: () => closed });
  syncedSessions.sweepRetentionAtStart();
  /** The retention sweeps that are running; `settle` waits for them. */
  const sweeps = new Set<Promise<void>>();
  /** One retention sweep without waiting for it; it also deletes the session lines that wait to be purged. */
  const sweepSyncedSessions = (): void => {
    if (closed) return;
    const sweep: Promise<void> = syncedSessions.sweepRetention()
      .then(() => undefined, (error: unknown) => console.error("Hub retention sweep failed", error instanceof Error ? error.name : "UnknownError"))
      .finally(() => sweeps.delete(sweep));
    sweeps.add(sweep);
  };
  const retentionTimer = setInterval(sweepSyncedSessions, 60 * 60 * 1000);
  retentionTimer.unref();
  const personalTokens = createPersonalTokensHttp({ tokens: store.personalTokens, authenticate, serialized, readJson, respond: json, now });
  const folios = createFoliosHttp({ folios: store.folios, project: (id) => store.project(id), authenticate, serialized, readJson, respond: json, publicOrigin: config.publicOrigin, now });
  const deliveries = createDeliveryService({store,dataDir:config.dataDir,serialized,deliver:config.gitDelivery ?? deliverRevision,inspect:inspectGitPublication});
  async function externalDelivery(request: Request, path: string[], body: unknown, key: string, digest: string): Promise<Response> {
    const actor = (await authenticate(request)).actor;
    const result = await deliveries.run({actor,projectId:path[1]!,body,key,digest,reauthorize:async () => (await authenticate(request)).actor});
    return json(result.body,result.status,result.headers);
  }
  // Match the decoded route segments used by the dispatchers. A client cannot
  // select this class with headers, including through a nested MCP request.
  function publicBodyRoute(request: Request): boolean {
    if (request.method !== "POST") return false;
    const pathname = new URL(request.url).pathname;
    try {
      if (pathname.startsWith("/hub/v1/")) {
        const path = pathname.slice("/hub/v1/".length).split("/").map(decodeURIComponent);
        return path.length === 1 && path[0] === "session";
      }
      if (pathname.startsWith("/hub/v2/")) {
        const path = pathname.slice("/hub/v2/".length).split("/").map(decodeURIComponent);
        return path.length === 2 && path[0] === "machines" && path[1] === "enroll";
      }
    } catch { return false; }
    return false;
  }
  async function handle(request: Request): Promise<Response> {
    if (closed) fail(503, "closed", "Hub is closed");
    const url = new URL(request.url);
    const workResponse = await work.handle(request); if (workResponse) return workResponse;
    const remoteResponse = await remote.handle(request); if (remoteResponse) return remoteResponse;
    if (url.pathname === "/mcp") {
      const actor = bearerIdentity(request);
      if (actor.kind !== "agent") fail(403, "agent-required", "MCP requires agent credentials");
      if (request.headers.has("origin")) checkOrigin(request);
      const { handleHubMcp } = await import("./mcp");
      return handleHubMcp(request, { actor, apiFetch: application.fetch });
    }
    if (url.pathname === "/healthz" && request.method === "GET") return json({ ok: true });
    const folioPage = folios.publicPage(request, url.pathname); if (folioPage) return folioPage;
    if (!url.pathname.startsWith("/hub/v1/")) {
      if (request.method !== "GET") fail(404, "not-found", "Route not found");
      const asset = webAssets[url.pathname]; if (!asset) fail(404, "not-found", "Route not found");
      return new Response(asset.encoding === "base64" ? Buffer.from(asset.body, "base64") : asset.body, { headers: { "Content-Type": asset.contentType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'", "Referrer-Policy": "no-referrer" } });
    }
    let path: string[];
    try { path = url.pathname.slice("/hub/v1/".length).split("/").map(decodeURIComponent); } catch { fail(400, "invalid-path", "Malformed URL path"); }
    const opaqueReviewOperation = request.method==='GET' && path.length===6 && path[0]==='projects' && path[2]==='flows' && path[4]==='review-operations';
    if (path.some((value,index) => !value || (!(opaqueReviewOperation && index===5) && (value.includes('/') || value.includes('\\'))))) fail(404,'not-found','Route not found');
    if (path.length === 2 && path[0] === "auth" && path[1] === "config" && request.method === "GET") return json({ cloudflareAccessEnabled: !!access });
    if (path.length === 2 && path[0] === "session" && path[1] === "cloudflare" && request.method === "POST") {
      if (request.headers.has("authorization")) { bearerIdentity(request); fail(403, "browser-required", "Bearer authentication cannot establish a Cloudflare browser session"); }
      if (!access) fail(404, "not-found", "Cloudflare Access sign-in is disabled");
      checkOrigin(request);
      const accessIdentity = await access.verify(request.headers.get("cf-access-jwt-assertion"));
      return serialized(async () => {
        const actor = accessPrincipal(accessIdentity);
        const expiresAt = Math.min(accessIdentity.expiresAt, now() + (config.accessSessionSeconds ?? 43200) * 1000);
        if (expiresAt <= now()) fail(401, "access-invalid", "Cloudflare Access identity expired");
        const state = store.load(); const key = randomBytes(32).toString("base64url");
        for (const [key, session] of Object.entries(state.sessions)) if (session.expiresAt <= now()) delete state.sessions[key];
        state.sessions[sha256(key)] = { principal: actor, accessIdentity, expiresAt }; store.save(state);
        return json({ principal: actor }, 200, { "Set-Cookie": cookie(key, request, Math.max(0, Math.floor((expiresAt - now()) / 1000))) });
      });
    }
    if (path.length === 1 && path[0] === "session" && request.method === "POST") {
      const bearer = request.headers.has("authorization") ? bearerIdentity(request) : undefined;
      if (bearer?.kind === "agent") fail(403, "human-required", "Browser sessions require human credentials");
      if (access && request.headers.has("cf-access-jwt-assertion")) fail(403, "local-recovery-only", "Token recovery is available only through the local SSH access path");
      const origin = request.headers.get("origin"); if (origin) checkOrigin(request);
      const body = object(await readJson(request,64*1024)); const token = text(body.token, "token"); const actor = principalForToken(token, config);
      if (!actor) fail(401, "unauthorized", "Invalid credentials");
      if (bearer && bearer.id !== actor.id) fail(403, "identity-conflict", "Browser credentials do not match the authenticated principal");
      if (actor.kind !== "human") fail(403, "human-required", "Browser sessions require a human token");
      return serialized(async () => {
        const state = store.load(); const key = randomBytes(32).toString("base64url");
        for (const [key, session] of Object.entries(state.sessions)) if (session.expiresAt <= now()) delete state.sessions[key];
        state.sessions[sha256(key)] = { principal: actor, credentialDigest: sha256(token), expiresAt: now() + 43200 * 1000 }; store.save(state);
        return json({ principal: actor }, 200, { "Set-Cookie": cookie(key, request) });
      });
    }
    // Logout is a same-origin revocation, including when its session has expired
    // or its role was removed. It never grants access or recreates a session.
    if (path.length === 1 && path[0] === "session" && request.method === "DELETE" && !request.headers.has("authorization")) {
      checkOrigin(request);
      return serialized(async () => {
        const state = store.load(); const key = sessionKey(request);
        const session = key ? state.sessions[sha256(key)] : undefined;
        if (key) delete state.sessions[sha256(key)]; store.save(state);
        const logoutUrl = session?.accessIdentity && access ? `${config.publicOrigin}/cdn-cgi/access/logout` : undefined;
        return json({ ok: true, ...(logoutUrl ? { logoutUrl } : {}) }, 200, { "Set-Cookie": cookie("", request, 0) });
      });
    }
    const machineResponse = remote.machineRead(request, path, url); if (machineResponse) return machineResponse;
    const identity = await authenticate(request);
    if (request.method !== "GET" && identity.cookie) checkOrigin(request);
    if (path.length === 1 && path[0] === "session") {
      if (request.method === "GET") return json({ principal: identity.actor });
      if (request.method === "DELETE") return serialized(async () => {
        // Bearer authentication does not confer ownership of an unrelated
        // browser cookie that happens to accompany the API request.
        return json({ ok: true });
      });
      fail(405, "method-not-allowed", "Unsupported method");
    }
    const personalTokensResponse = await personalTokens.handle(request, path, identity); if (personalTokensResponse) return personalTokensResponse;
    const pushResponse = await push.handle(request, path, identity); if (pushResponse) return pushResponse;
    if (path.length === 1 && path[0] === "preferences") {
      if (!identity.cookie || identity.actor.kind !== "human" || !identity.actor.issuer || !identity.actor.subject)
        fail(403, "individual-account-required", "Personal settings require an individual sign-in");
      if (request.method === "GET") return json(store.preferences.read(identity.actor.id));
      if (request.method !== "POST") fail(405, "method-not-allowed", "Unsupported method");
      const { theme, language, ...other } = object(await readJson(request, 1024));
      if (Object.keys(other).length || (theme === undefined && language === undefined) ||
        (theme !== undefined && theme !== "system" && theme !== "light" && theme !== "dark") ||
        (language !== undefined && language !== "ru" && language !== "en"))
        fail(400, "invalid-preferences", "Choose a supported theme or language");
      const current = await authenticate(request);
      if (current.actor.id !== identity.actor.id) fail(403, "access-denied", "Session changed");
      return json(store.preferences.update(current.actor.id, {
        ...(theme === undefined ? {} : { theme }),
        ...(language === undefined ? {} : { language }),
      }));
    }
    if (path[0] === 'projects' && path[2] === 'delivery-jobs') deliveries.authorize(identity.actor,path[1]!);
    // Synced-session routes answer a project outside the principal's scope with project-scope-denied, agents included.
    if (syncedSessions.owns(path) && path[0]==='projects' && path[1] && identity.actor.projectIds && !identity.actor.projectIds.includes(path[1])) fail(403,'project-scope-denied','Project access denied');
    authorizeAgentRequest(identity.actor, path, request.method);
    denyConfinedProjectWrite(identity.actor, path, request.method);
    if (path[0]==='projects' && path[1] && identity.actor.projectIds && !identity.actor.projectIds.includes(path[1])) fail(403,'project-scope-denied','Project access denied');
    const syncedSessionsResponse = await syncedSessions.handle(request, path, identity); if (syncedSessionsResponse) return syncedSessionsResponse;
    const foliosResponse = await folios.handle(request, path, identity); if (foliosResponse) return foliosResponse;
    const isProjectDeletion = path.length === 3 && path[0] === "projects" && path[2] === "deletion";
    if (isProjectDeletion) {
      if (identity.actor.kind !== "human" || identity.actor.role !== "operator" || identity.actor.readOnly)
        fail(403, "operator-required", "Project deletion requires an operator");
      if (request.method === "GET") {
        const state = store.load();
        const project = hubRead(state, path.slice(0, 2), url);
        return json({ project, blockers: store.projectDeletionBlockers(state, path[1]!) });
      }
    }
    const isReviewReturn = path.length===5 && path[0]==='projects' && path[2]==='flows' && path[4]==='request-changes';
    const reviewReplayKey = (actor: Principal, operationId: string) => sha256(JSON.stringify([actor.id,'POST',`/hub/v1/projects/${encodeURIComponent(path[1]!)}/flows/${encodeURIComponent(path[3]!)}/request-changes`,operationId]));
    if (request.method === "GET") {
      if (path.length===5 && path[0]==='projects' && path[2]==='flows' && path[4]==='review-decisions') {
        const {after,limit}=parseLegacyHistoryQuery(url.searchParams);
        return json(store.legacyReview.history(path[1]!,path[3]!,after,limit));
      }
      if ((path.length===5 || path.length===6) && path[0]==='projects' && path[2]==='flows' && path[4]==='review-operations') {
        if (identity.actor.kind!=='human' || !['operator','reviewer'].includes(identity.actor.role)) fail(403,'human-required','Review operations require an authorized human');
        const queryIds=url.searchParams.getAll('operationId');
        if (path.length===5 ? queryIds.length!==1 || [...url.searchParams.keys()].some(key=>key!=='operationId') : !!url.search) fail(400,'invalid-request','Expected one operation identifier');
        const operationId=path.length===6 ? path[5] : queryIds[0];
        if (!operationId || operationId.length>200 || [...operationId].some(char => char.charCodeAt(0)<32 || char.charCodeAt(0)===127)) fail(400,'invalid-request','Invalid operation identifier');
        const state = store.load();
        hubRead(state,['projects',path[1]!,'flows',path[3]!],url);
        const operation = state.replays[reviewReplayKey(identity.actor,operationId)];
        if (!operation) fail(404,'operation-not-found','Review operation not found');
        return json(operation.body,operation.status);
      }
      if (path[0] === 'projects' && path[2] === 'delivery-jobs' && path.length <= 4) return json(path[3] ? deliveries.read(identity.actor,path[1]!,path[3]) : {jobs:deliveries.list(identity.actor,path[1]!)});
      const state = store.load();
      const projectIds = identity.actor.projectIds;
      if (projectIds !== undefined && path.length === 1 && path[0] === "projects") return json({ projects: state.projects.filter((p) => projectIds.includes(p.id)) });
      const result = hubRead(state,path,url);
      if (path[0]==='projects' && path[2]==='flows' && path.length<=4) {
        if (path[3]) return json(store.legacyReview.projectFlows([result as HubFlow])[0]);
        return json({flows:store.legacyReview.projectFlows((result as {flows:HubFlow[]}).flows)});
      }
      return json(result);
    }
    if (request.method !== "POST") fail(405, "method-not-allowed", "Unsupported method");
    const key = request.headers.get("idempotency-key");
    if (!key || key.length > 200 || [...key].some((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))) fail(400, "idempotency-key-required", "A bounded Idempotency-Key is required");
    if (isReviewReturn && (identity.actor.kind!=='human' || !['operator','reviewer'].includes(identity.actor.role))) fail(403,'human-required','This review action requires an authorized human');
    let body: unknown;
    try { body = await readJson(request,isReviewReturn ? 64*1024 : MAX_BODY); }
    catch (error) { if (isReviewReturn && error instanceof HubFailure && error.status===413) fail(413,'request-too-large','Review request exceeds quota'); throw error; }
    // Replay identity is the original payload, not its credential-redacted projection.
    // Only the digest and sanitized body/receipt are persisted.
    const bodyDigest = sha256(isReviewReturn ? legacyReviewFingerprint(body) : JSON.stringify(body));
    const incomingToken = request.headers.get("authorization")?.slice(7);
    if (incomingToken && path[2] === "flows" && path[4] === "evidence" && typeof body === "object" && body !== null && !Array.isArray(body)) {
      const evidenceBody = object(body);
      for (const field of ["command", "output"] as const) {
        const value = evidenceBody[field];
        if (typeof value === "string") evidenceBody[field] = value.replaceAll(incomingToken, "[REDACTED]");
      }
    }
    if (path.length === 5 && path[0] === 'projects' && path[2] === 'delivery-jobs' && path[4] === 'archive') return json(await deliveries.archive({actor:identity.actor,projectId:path[1]!,jobId:path[3]!,body,key,digest:bodyDigest,reauthorize:async () => (await authenticate(request)).actor}));
    if (path.length === 5 && path[0] === 'projects' && path[2] === 'delivery-jobs' && path[4] === 'reconcile') return json(await deliveries.reconcile({actor:identity.actor,projectId:path[1]!,jobId:path[3]!,body,key,digest:bodyDigest,reauthorize:async () => (await authenticate(request)).actor}));
    if (path.length === 3 && path[2] === 'deliveries') return externalDelivery(request,path,body,key,bodyDigest);
    return serialized(async () => {
      const currentIdentity = await authenticate(request);
      authorizeAgentRequest(currentIdentity.actor, path, request.method);
      denyConfinedProjectWrite(currentIdentity.actor, path, request.method);
      if (currentIdentity.actor.projectIds && path[1] && !currentIdentity.actor.projectIds.includes(path[1])) fail(403,'project-scope-denied','Project access denied');
      if (isReviewReturn) {
        if (currentIdentity.actor.kind!=='human' || !['operator','reviewer'].includes(currentIdentity.actor.role)) fail(403,'human-required','This review action requires an authorized human');
        return store.writeTransaction(state => {
          const replayKey = reviewReplayKey(currentIdentity.actor,key);
          const replay = state.replays[replayKey];
          if (replay) { if (replay.digest!==bodyDigest) fail(409,'idempotency-conflict','Operation key was already used for another payload'); return json(replay.body,replay.status); }
          const result = returnLegacyFlow(state,currentIdentity.actor,path[1]!,path[3]!,body,key);
          store.legacyReview.append(path[1]!,result);
          state.replays[replayKey]={digest:bodyDigest,body:result,status:200};
          return json(result);
        });
      }
      const replayKey = sha256(JSON.stringify([currentIdentity.actor.id, request.method, url.pathname, key]));
      if (isProjectDeletion) {
        if (currentIdentity.actor.kind !== "human" || currentIdentity.actor.role !== "operator" || currentIdentity.actor.readOnly)
          fail(403, "operator-required", "Project deletion requires an operator");
        const deleted = store.writeTransaction(state => {
          const replay = state.replays[replayKey];
          if (replay) {
            if (replay.digest !== bodyDigest) fail(409, "idempotency-conflict", "Idempotency key was already used for another payload");
            return json(replay.body, replay.status);
          }
          const project = state.projects.find(item => item.id === path[1]);
          if (!project) fail(404, "not-found", "Project not found");
          const confirmation = object(body);
          if (confirmation.name !== project.name || confirmation.expectedVersion !== project.version)
            fail(409, "project-confirmation-stale", "Confirm the current project name and version");
          const blockers = store.projectDeletionBlockers(state, project.id);
          if (blockers.length) fail(409, "project-deletion-blocked", blockers.join(", "));
          store.removeEmptyProject(state, project.id);
          state.events.push({
            sequence: (state.events.at(-1)?.sequence ?? 0) + 1,
            projectId: project.id, entityId: project.id, type: "project.deleted",
            actorId: currentIdentity.actor.id, actorRole: currentIdentity.actor.role,
            createdAt: new Date(now()).toISOString(),
          });
          const result = { deletedProjectId: project.id };
          state.replays[replayKey] = { digest: bodyDigest, body: result, status: 200 };
          return json(result);
        });
        // The delete removes a bounded number of session lines in its transaction; the rest must not wait for the hourly sweep.
        if (store.sessionSync.hasPendingPurge()) sweepSyncedSessions();
        return deleted;
      }
      const state = store.load(); const replay = state.replays[replayKey];
      if (replay) { if (replay.digest !== bodyDigest) fail(409, "idempotency-conflict", "Idempotency key was already used for another payload"); return json(replay.body, replay.status); }
      const result = await hubMutate(state, currentIdentity.actor, path, body, config, config.gitDelivery ?? deliverRevision, `delivery-${replayKey.slice(0, 32)}`);
      const response = path[2]==='flows' && (path.length===3 || path.length===5 && path[4]!=='evidence') ? store.legacyReview.projectFlows([result as HubFlow])[0] : result;
      state.replays[replayKey] = { digest: bodyDigest, body: response, status: 200 }; store.save(state);
      return json(response);
    });
  }
  const application: HubApplication = {
    async fetch(request: Request) {
      try { return await mutationQueue.request(request, admittedRequest => handle(admittedRequest), publicBodyRoute(request) ? "public" : "protected"); } catch (error) {
        if (error instanceof HubFailure) return json({ error: { code: error.code, message: error.message } }, error.status, error.status === 503 ? {"Retry-After":"1"} : undefined);
        console.error("Hub request failed", error instanceof Error ? error.name : "UnknownError");
        return json({ error: { code: "internal-error", message: "Hub request failed" } }, 500);
      }
    },
    async upgrade(request, server) { try { return await remote.upgrade(request, server); } catch (error) { if (error instanceof HubFailure) return json({ error: { code: error.code, message: error.message } }, error.status, error.status === 503 ? {"Retry-After":"1"} : undefined); return json({ error: { code: "internal-error", message: "Hub upgrade failed" } }, 500); } },
    websocket: remote.websocket,
    closeTransports() { remote.close(); },
    transportsClosed() { return remote.transportsClosed(); },
    async settle() { await mutationQueue.settle(); await deliveries.settle(); await push.settle(); await Promise.all(sweeps); await mutationQueue.settle(); },
    close() { if (!closed) { closed = true; clearInterval(retentionTimer); push.stop(); mutationQueue.close(); work.close(); remote.close(); store.close(); } },
    push,
  };
  return application;
}
export function loadHubConfig(env: Record<string, string | undefined> = process.env): HubServerConfig {
  const port = Number(env.KERYX_HUB_PORT ?? "8787"); if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid KERYX_HUB_PORT");
  const config: HubServerConfig = { dataDir: resolve(env.KERYX_HUB_DATA_DIR ?? ".keryx-hub"), operatorToken: env.KERYX_HUB_OPERATOR_TOKEN ?? "", agentToken: env.KERYX_HUB_AGENT_TOKEN ?? "", host: env.KERYX_HUB_HOST ?? "127.0.0.1", port, ...(env.KERYX_HUB_REVIEWER_TOKEN ? { reviewerToken: env.KERYX_HUB_REVIEWER_TOKEN } : {}), ...(env.KERYX_HUB_AGENT_CREDENTIALS_FILE !== undefined ? { agentCredentialsFile: env.KERYX_HUB_AGENT_CREDENTIALS_FILE ? resolve(env.KERYX_HUB_AGENT_CREDENTIALS_FILE) : "" } : {}), ...(env.KERYX_HUB_PUBLIC_ORIGIN ? { publicOrigin: env.KERYX_HUB_PUBLIC_ORIGIN } : {}) };
  if (env.KERYX_HUB_WORK_ENABLED !== undefined && !["true", "false"].includes(env.KERYX_HUB_WORK_ENABLED)) throw new Error("Invalid KERYX_HUB_WORK_ENABLED; expected true or false");
  config.workManagement = { enabled: env.KERYX_HUB_WORK_ENABLED === "true" };
  if(env.KERYX_HUB_WORK_REPOSITORIES!==undefined){
    if(Buffer.byteLength(env.KERYX_HUB_WORK_REPOSITORIES)>64*1024)throw new TypeError('Work repository registry exceeds quota');
    let repositories:unknown;try{repositories=JSON.parse(env.KERYX_HUB_WORK_REPOSITORIES);}catch{throw new TypeError('Invalid work repository registry JSON');}
    config.workManagement.repositories=validateWorkRepositories(repositories);
  }
  const budgets=remoteBudgetsFromEnv(env);if(budgets)config.remoteBudgets=budgets;
  if (env.KERYX_HUB_ACCESS_ENABLED !== undefined && env.KERYX_HUB_ACCESS_ENABLED !== "true" && env.KERYX_HUB_ACCESS_ENABLED !== "false") throw new Error("Invalid KERYX_HUB_ACCESS_ENABLED; expected true or false");
  if (env.KERYX_HUB_ACCESS_ENABLED === "true") config.cloudflareAccess = { issuer: env.KERYX_HUB_ACCESS_ISSUER ?? "", audience: env.KERYX_HUB_ACCESS_AUDIENCE ?? "", rolesFile: env.KERYX_HUB_ACCESS_ROLES_FILE ?? "" };
  if (env.KERYX_HUB_ACCESS_SESSION_SECONDS !== undefined) config.accessSessionSeconds = Number(env.KERYX_HUB_ACCESS_SESSION_SECONDS);
  if (env.KERYX_HUB_PUSH_ENABLED !== undefined && env.KERYX_HUB_PUSH_ENABLED !== "true" && env.KERYX_HUB_PUSH_ENABLED !== "false") throw new Error("Invalid KERYX_HUB_PUSH_ENABLED; expected true or false");
  const presenceRaw = env.KERYX_HUB_PUSH_PRESENCE_SECONDS; const presenceSeconds = Number(presenceRaw);
  if (presenceRaw !== undefined && (presenceRaw.trim() === "" || !isPresenceSeconds(presenceSeconds))) throw new Error(`Invalid KERYX_HUB_PUSH_PRESENCE_SECONDS; expected ${PUSH_PRESENCE_SECONDS_RULE}`);
  let endpointHosts: string[];
  try { endpointHosts = parseEndpointHosts(env.KERYX_HUB_PUSH_ENDPOINT_HOSTS ?? ""); } catch (error) { throw new Error("Invalid KERYX_HUB_PUSH_ENDPOINT_HOSTS; expected comma-separated host names or *.suffix entries", { cause: error }); }
  config.push = resolvePushConfig({ enabled: env.KERYX_HUB_PUSH_ENABLED !== "false", ...(presenceRaw === undefined ? {} : { presenceSeconds }), endpointHosts });
  const sessionSyncOverrides: Partial<SessionSyncLimits> = {};
  for (const key of Object.keys(SESSION_SYNC_LIMIT_ENV) as (keyof SessionSyncLimits)[]) {
    const raw = env[SESSION_SYNC_LIMIT_ENV[key]];
    if (raw === undefined) continue;
    const value = Number(raw);
    if (raw.trim() === "" || !Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${SESSION_SYNC_LIMIT_ENV[key]}; expected a positive integer`);
    sessionSyncOverrides[key] = value;
  }
  if (Object.keys(sessionSyncOverrides).length > 0) config.sessionSync = sessionSyncOverrides;
  validateConfig(config); return config;
}
/**
 * Serves an application and makes the server's `stop` the Hub's stop: the
 * transports are closed, the pushes dropped, the Hub's own work settled and
 * the store closed. A failure to start is the caller's to clean up.
 */
export function serveHub(app: HubApplication, config: Pick<HubServerConfig, "host" | "port">) {
  const server = Bun.serve<RemoteSocketData>({ websocket: app.websocket!, hostname: config.host ?? "127.0.0.1", port: config.port ?? 8787, maxRequestBodySize: MAX_BODY, fetch: (request, server) => new URL(request.url).pathname.endsWith("/socket") && app.upgrade ? app.upgrade(request, server) : app.fetch(request) });
  const stop = server.stop.bind(server);
  let stopCompletion: Promise<void> | undefined;
  server.stop = (...args: Parameters<typeof stop>) => stopCompletion ??= (async () => {
    app.closeTransports?.();
    // A push is a hint and is never retried: what waits for a push service is dropped here, so a stop never waits for one.
    app.push?.stop();
    const nativeStop = stop(...args);
    if (Bun.version === "1.3.14" && args[0] === true) {
      // Bun 1.3.14 can retain a phantom pendingWebSockets counter after its close callback.
      // Complete only after the actual tracked transports are CLOSED and all authority work is drained.
      const quiescent = async () => {
        const deadline = Date.now() + 1500;
        while (Date.now() < deadline) {
          if (server.pendingRequests === 0 && app.transportsClosed?.()) { await app.settle?.(); return; }
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
        }
        throw new Error("Hub shutdown could not establish transport and authority quiescence");
      };
      void nativeStop.catch((error: unknown) => console.error("Hub native shutdown failed", error instanceof Error ? error.name : "UnknownError"));
      await Promise.race([nativeStop, quiescent()]);
    } else await nativeStop;
    await app.settle?.(); app.close();
  })();
  return server;
}
export function startHub(config: HubServerConfig = loadHubConfig()) {
  const app = createHubApplication(config);
  try { return serveHub(app, config); } catch (error) { app.close(); throw error; }
}
