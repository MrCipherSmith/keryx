import type { Principal } from "../contracts";
import { fail, object } from "../domain";
import { hasProjectAccess } from "../session-sync/authorization";
import { HUB_MAX_REQUEST_BYTES } from "../session-sync/contract";
import type { FolioRepository, StoredFolio } from "./storage";
import {
  FOLIO_LINK_PREFIX, FOLIO_MAX_BYTES, FOLIO_NAME_MAX, FOLIO_TITLE_MAX, isFolioAccess, LINK_UNCONFIRMED,
  type DeleteFolioResponse, type FolioAccess, type FolioResponse, type HubFolio, type ListFoliosResponse, type PublishFolioRequest, type PublishFolioResponse,
} from "./wire";

type Identity = { actor: Principal; cookie: boolean };
type Dependencies = {
  folios: FolioRepository;
  project: (id: string) => unknown;
  authenticate: (request: Request) => Promise<Identity>;
  serialized: <T>(action: () => Promise<T>) => Promise<T>;
  readJson: (request: Request, maxBytes: number) => Promise<unknown>;
  respond: (value: unknown, status?: number) => Response;
  publicOrigin: string | undefined;
  now: () => number;
};

/**
 * A folio is a page a model wrote, served from the Hub's own origin. `sandbox` without `allow-same-origin` gives it an
 * origin of its own, so its scripts reach no cookie, storage or API of the Hub, and nothing is loaded or sent.
 * The policy does not stop WebRTC in any browser, nor `preconnect` links in WebKit; only an app that owns the engine can.
 * Keryx Desktop serves folios under the same policy (apps/desktop/src-tauri/src/folio.rs).
 */
const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; sandbox allow-scripts";

function pageResponse(html: string, framedBy: "'self'" | "'none'", status = 200): Response {
  return new Response(html, { status, headers: {
    "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": `${POLICY}; frame-ancestors ${framedBy}`, "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow",
  } });
}

const GONE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Page not available</title>
<style>:root{color-scheme:light dark}body{font:1rem/1.5 system-ui,sans-serif;max-width:32rem;margin:20vh auto;padding:0 1.5rem}</style>
<h1>This page is not available</h1><p>The link is wrong, or its owner took it back.</p><p lang="ru">Страница недоступна: ссылка неверна или владелец её отозвал.</p></html>`;

const invalid = (message: string): never => fail(400, "invalid-request", message);
/** Text shown to people: one line, no control characters. */
const line = (value: unknown, what: string, max: number): string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max && !/\p{Cc}/u.test(value) ? value.trim() : invalid(`${what} must be one line of 1 to ${max} characters`);

function parsePublish(body: unknown): PublishFolioRequest {
  const { name, title, html, access, linkConfirmed, ...extra } = object(body);
  if (Object.keys(extra).length > 0) invalid("Unsupported fields");
  if (typeof html !== "string" || html.trim().length === 0) return invalid("html must hold the page");
  if (Buffer.byteLength(html, "utf8") > FOLIO_MAX_BYTES) fail(413, "quota-exceeded", `A folio may hold at most ${FOLIO_MAX_BYTES / 1024 / 1024} MiB`);
  if (access !== undefined && !isFolioAccess(access)) return invalid("access must be private, hub or link");
  if (linkConfirmed !== undefined && linkConfirmed !== true) return invalid("linkConfirmed can only be true");
  return { name: line(name, "name", FOLIO_NAME_MAX), title: line(title, "title", FOLIO_TITLE_MAX), html, ...(access === undefined ? {} : { access }), ...(linkConfirmed ? { linkConfirmed } : {}) };
}

/**
 * The folio routes of a project and the public page of a folio shared by link. Only people publish and read here: an
 * agent credential is refused, so a page leaves a machine under a person's token.
 */
export function createFoliosHttp(dependencies: Dependencies) {
  const { folios, authenticate, serialized, readJson, respond, now } = dependencies;

  const person = (actor: Principal): Principal =>
    actor.kind === "human" && actor.readOnly !== true ? actor : fail(403, "human-required", "Folios need the token or sign-in of a person");

  function wire(folio: StoredFolio, actor: Principal, request: Request): HubFolio {
    const { linkToken, ...shown } = folio;
    const origin = dependencies.publicOrigin ?? new URL(request.url).origin;
    const query = new URLSearchParams({ project: folio.projectId, view: "folios", folio: folio.id });
    return { ...shown, mine: folio.ownerId === actor.id, url: linkToken === null ? `${origin}/?${query}` : `${origin}${FOLIO_LINK_PREFIX}${linkToken}` };
  }

  /** A folio the caller may not see is answered as one that is not there. */
  function find(actor: Principal, projectId: string, id: string): StoredFolio {
    const folio = folios.get(projectId, id);
    return folio && (folio.ownerId === actor.id || folio.access !== "private") ? folio : fail(404, "not-found", "Folio not found");
  }

  const owned = (actor: Principal, folio: StoredFolio): StoredFolio =>
    folio.ownerId === actor.id ? folio : fail(403, "not-owner", "Only the owner of a folio may do this");

  /** One change: queued, with the caller and the project looked up again, since either may be gone after the wait. */
  function mutation(request: Request, identity: Identity, projectId: string, action: (actor: Principal) => Response): Promise<Response> {
    return serialized(async () => {
      const { actor } = await authenticate(request);
      if (actor.id !== identity.actor.id) fail(403, "access-denied", "Session changed");
      if (!hasProjectAccess(actor, projectId)) fail(403, "project-scope-denied", "Project access denied");
      if (!dependencies.project(projectId)) fail(404, "not-found", "Project not found");
      return action(person(actor));
    });
  }

  return {
    /** `/f/<token>`: no sign-in is read, and no reason is given for a link that does not work. */
    publicPage(request: Request, pathname: string): Response | undefined {
      if (!pathname.startsWith(FOLIO_LINK_PREFIX)) return undefined;
      if (request.method !== "GET" && request.method !== "HEAD") fail(405, "method-not-allowed", "Unsupported method");
      const html = folios.pageOfLink(pathname.slice(FOLIO_LINK_PREFIX.length));
      return html === undefined ? pageResponse(GONE, "'none'", 404) : pageResponse(html, "'none'");
    },

    /** The caller has checked the sign-in, the origin of a cookie request and the project scope. */
    async handle(request: Request, path: string[], identity: Identity): Promise<Response | undefined> {
      const [root, projectId, collection, id, part] = path;
      if (root !== "projects" || collection !== "folios" || projectId === undefined || path.length > 5) return undefined;
      const actor = person(identity.actor), { method } = request;
      if (!dependencies.project(projectId)) fail(404, "not-found", "Project not found");
      if (id === undefined) {
        if (method === "GET")
          return respond({
            folios: folios.list(projectId, actor.id).map((folio) => wire(folio, actor, request)),
            ...(actor.role === "operator" ? { hidden: folios.hidden(projectId, actor.id) } : {}),
          } satisfies ListFoliosResponse);
        if (method !== "POST") return fail(405, "method-not-allowed", "Unsupported method");
        const input = parsePublish(await readJson(request, HUB_MAX_REQUEST_BYTES));
        return mutation(request, identity, projectId, (owner) => {
          const outcome = folios.publish({ ...input, projectId, ownerId: owner.id, ownerLabel: owner.email ?? owner.id, sharedOwner: !owner.issuer }, new Date(now()).toISOString());
          if (outcome.kind === "limit-reached") return fail(409, "folio-limit-reached", "Delete a folio on the Hub before publishing another");
          if (outcome.kind === "link-unconfirmed") return fail(LINK_UNCONFIRMED, "folio-link-unconfirmed", "Anyone who has the link can open the published folio of this name");
          return respond({ folio: wire(outcome.folio, owner, request), created: outcome.created } satisfies PublishFolioResponse, outcome.created ? 201 : 200);
        });
      }
      if (part === undefined && method === "GET") return respond({ folio: wire(find(actor, projectId, id), actor, request) } satisfies FolioResponse);
      if (part === "page" && method === "GET") return pageResponse(folios.page(find(actor, projectId, id).id)!, "'self'");
      if (part === "access" && method === "POST") {
        const { access, ...extra } = object(await readJson(request, 1024));
        if (!isFolioAccess(access) || Object.keys(extra).length > 0) return invalid("access must be private, hub or link");
        const wanted: FolioAccess = access;
        return mutation(request, identity, projectId, (owner) =>
          respond({ folio: wire(folios.setAccess(owned(owner, find(owner, projectId, id)), wanted), owner, request) } satisfies FolioResponse));
      }
      if (part === undefined && method === "DELETE")
        return mutation(request, identity, projectId, (owner) => {
          // An operator may delete any folio, also a private one they cannot open: its owner may be gone, and it keeps the project from being deleted.
          const folio = owner.role === "operator" ? (folios.get(projectId, id) ?? fail(404, "not-found", "Folio not found")) : owned(owner, find(owner, projectId, id));
          folios.remove(folio.id);
          return respond({ deletedFolioId: folio.id } satisfies DeleteFolioResponse);
        });
      return part === undefined || part === "page" || part === "access" ? fail(405, "method-not-allowed", "Unsupported method") : fail(404, "not-found", "Route not found");
    },
  };
}
