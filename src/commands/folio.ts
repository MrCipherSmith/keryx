// `keryx folio publish | list | access | unpublish`: folios (self-contained HTML pages) on the Team Hub.
//
// The checkout's Hub binding and the person's token are the ones session sync uses (`connectHubLibrary`). Keryx Desktop
// runs these commands with `--json`. A refusal is one line on stderr and, under `--json`, one document on stdout
// (`{ schemaVersion: 1, refusal: { reason, message } }`), with exit code 1. The token is never printed.

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import {
  FOLIO_ACCESS, FOLIO_MAX_BYTES, FOLIO_TITLE_MAX, folioAccessPath, folioPath, foliosPath, isFolioAccess, LINK_UNCONFIRMED,
  type DeleteFolioResponse, type FolioAccess, type FolioResponse, type HubFolio, type ListFoliosResponse, type PublishFolioRequest, type PublishFolioResponse,
} from "../hub/folios/wire";
import { rejectUnknownFlags } from "../lib/args";
import { terminalSafe } from "../lib/terminal-safe";
import { resolveProjectRoot } from "../session";
import { HubSyncClient, HubSyncRequestError, type HubSyncFetch } from "../session/sync/hub-client";
import { connectHubLibrary, describeHubFailure } from "../session/sync/hub-library";
import { hubBindingResolver, type SessionSyncBindingResolver } from "../session/sync/sender";

/** A page is up to 8 MiB, so an upload gets longer than a session-sync request. */
const UPLOAD_TIMEOUT_MS = 120_000;
/** The largest answer read: a page is never in one, and a list holds at most a few hundred folios per person. */
const MAX_LIST_BYTES = 16 * 1024 * 1024;

export interface FolioDeps {
  cwd?: string;
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: HubSyncFetch;
  resolveBinding?: SessionSyncBindingResolver;
  write?: (line: string) => void;
  writeError?: (line: string) => void;
  isTerminal?: boolean;
  confirm?: (question: string) => Promise<boolean>;
}

/** Why a command ended without doing what was asked. */
class Refusal extends Error {
  constructor(readonly reason: string, message: string) { super(message); }
}

class HubFolioClient extends HubSyncClient {
  publishFolio = (body: PublishFolioRequest) => this.request<PublishFolioResponse>("POST", foliosPath(this.projectId), body);
  listFolios = () => this.request<ListFoliosResponse>("GET", foliosPath(this.projectId), undefined, MAX_LIST_BYTES);
  setFolioAccess = (id: string, access: FolioAccess) => this.request<FolioResponse>("POST", folioAccessPath(this.projectId, id), { access });
  deleteFolio = (id: string) => this.request<DeleteFolioResponse>("DELETE", folioPath(this.projectId, id));
}

const USAGE = `keryx folio

Folios are self-contained HTML pages an agent makes in .keryx/folios. These commands
put them on the Team Hub the checkout is connected to ("keryx hub connect"), with your
personal Hub token from the environment variable the connection names.

Usage:
  keryx folio publish <file.html> [--access private|hub|link] [--yes] [--json]
                                   Publish a page, or replace the one you published under this file name
  keryx folio list [--json]        List your folios of this project and those shared with you
  keryx folio access <id> private|hub|link [--yes] [--json]
                                   Change who can open a folio of yours
  keryx folio unpublish <id> [--json]
                                   Remove a folio from the Hub (the local file stays)

Access:
  private  only you (the default for a new folio)
  hub      everyone signed in to the Hub who can open the project
  link     anyone who has the link, without signing in

"link" is confirmed on a terminal, and needs --yes without one. So is new content for
a page that already has "link" access: it is open to anyone at once. Leaving "link" ends the
link for good: giving it again makes a new one. If the Hub has no personal sign-in,
"private" means everyone who holds the same shared token.
`;
export function printFolioHelp(): void { console.log(USAGE); }

const safe = (text: string): string => terminalSafe(text).text;

async function askOnTerminal(question: string): Promise<boolean> {
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  try { return /^y(es)?$/i.test((await lines.question(`${question} [y/N] `)).trim()); } finally { lines.close(); }
}

/** Who can open the folio now, in one sentence. */
function audience(folio: HubFolio): string {
  if (folio.access === "link") return "Anyone who has the link can open it, without signing in.";
  if (folio.access === "hub") return "Everyone signed in to the Hub who can open the project can open it.";
  return folio.sharedOwner ? "Everyone who holds the same shared Hub token can open it: this Hub has no personal sign-in." : "Only you can open it, signed in to the Hub.";
}

/** The page's `<title>` on one line, or the file name without its extension. */
function titleOf(html: string, name: string): string {
  const raw = /<title[^>]*>([\s\S]*?)<\/title/i.exec(html)?.[1] ?? "";
  const plain: Record<string, string> = { lt: "<", gt: ">", quot: "\"", "#39": "'", nbsp: " ", mdash: "—", ndash: "–", amp: "&" };
  const text = raw.replace(/&(lt|gt|quot|#39|nbsp|mdash|ndash|amp);/g, (_, entity: string) => plain[entity]!).replace(/[\s\p{Cc}]+/gu, " ").trim();
  return [...(text || name.replace(/\.html$/i, ""))].slice(0, FOLIO_TITLE_MAX / 2).join("");
}

function readPage(cwd: string, file: string): { name: string; html: string } {
  const full = path.resolve(cwd, file), name = path.basename(full);
  if (!/.\.html$/i.test(name)) throw new Refusal("not-a-folio", "A folio is an .html file.");
  let bytes: Buffer;
  try {
    const stat = statSync(full);
    if (!stat.isFile()) throw new Error("not a file");
    if (stat.size > FOLIO_MAX_BYTES) throw new Refusal("too-large", `A folio may hold at most ${FOLIO_MAX_BYTES / 1024 / 1024} MiB.`);
    bytes = readFileSync(full);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal("unreadable-file", `Cannot read ${file}.`);
  }
  try { return { name, html: new TextDecoder("utf-8", { fatal: true }).decode(bytes) }; } catch { throw new Refusal("not-text", `${file} is not a UTF-8 text file.`); }
}

/** The Hub's refusals in words about folios; the rest reads as it does for the other Hub commands. */
function failureOf(error: unknown, tokenEnv: string): Refusal | undefined {
  if (error instanceof HubSyncRequestError) {
    if (error.status === 404) return new Refusal("not-found", "The Hub has no such folio or project for you. A Hub older than keryx's folio support answers this too: update it.");
    if (error.code === "not-owner") return new Refusal("not-owner", "Only the owner of a folio can do that.");
    if (error.status === 403 && error.hubMessage?.startsWith("Folios need")) return new Refusal("human-required", `The token in ${tokenEnv} belongs to an agent. Folios need your personal Hub token.`);
  }
  const known = describeHubFailure(error, { tokenEnv });
  return known && new Refusal(known.reason, known.message);
}

async function run(args: readonly string[], deps: FolioDeps, write: (line: string) => void): Promise<void> {
  const [verb, ...rest] = args;
  const flags: Record<string, string[]> = { publish: ["--access", "--yes", "--json"], list: ["--json"], access: ["--yes", "--json"], unpublish: ["--json"] };
  const allowed = verb === undefined ? undefined : flags[verb];
  if (allowed === undefined) throw new Refusal("usage", "Usage: keryx folio publish|list|access|unpublish (see keryx folio --help)");
  rejectUnknownFlags(rest, allowed, `folio ${verb}`, { shortFlags: true, valueFlags: verb === "publish" ? ["--access"] : [] });
  const json = rest.includes("--json"), positionals: string[] = [];
  let access: string | undefined;
  for (let i = 0; i < rest.length; i += 1) {
    const word = rest[i]!;
    if (word === "--access") access = rest[(i += 1)] ?? "";
    else if (word.startsWith("--access=")) access = word.slice("--access=".length);
    else if (!word.startsWith("-")) positionals.push(word);
  }
  const wanted = verb === "access" ? 2 : verb === "list" ? 0 : 1;
  if (verb === "access") access = positionals[1] ?? "";
  if (positionals.length !== wanted) throw new Refusal("usage", `keryx folio ${verb} takes ${wanted === 0 ? "no arguments" : verb === "access" ? "a folio id and an access level" : verb === "publish" ? "one .html file" : "one folio id"} (see keryx folio --help)`);
  if (access !== undefined && !isFolioAccess(access)) throw new Refusal("usage", `Access is one of: ${FOLIO_ACCESS.join(", ")}.`);

  const cwd = deps.cwd ?? process.cwd(), env = deps.env ?? process.env;
  const page = verb === "publish" ? readPage(cwd, positionals[0]!) : undefined;
  const connection = await connectHubLibrary({ project: resolveProjectRoot(cwd), env, resolveBinding: deps.resolveBinding ?? hubBindingResolver() });
  if ("reason" in connection) throw new Refusal(connection.reason, connection.message);
  const { url, projectId, tokenEnv } = connection.binding;

  const yes = rest.includes("--yes");
  const confirmLink = async (why: string, question: string): Promise<void> => {
    if (yes) return;
    if (!(deps.isTerminal ?? (process.stdin.isTTY === true && process.stdout.isTTY === true)))
      throw new Refusal("confirmation-required", `${why} Without a terminal this is not asked: pass \`--yes\` to confirm it. Nothing was changed.`);
    if (!(await (deps.confirm ?? askOnTerminal)(question))) throw new Refusal("declined", "Nothing was changed.");
  };
  if (access === "link") await confirmLink("A link opens the page for anyone who has it.", "Anyone who has the link will be able to open this page, without signing in. Continue?");
  const client = new HubFolioClient({ hubUrl: url, projectId, token: () => env[tokenEnv], timeoutSignal: () => AbortSignal.timeout(UPLOAD_TIMEOUT_MS), ...(deps.fetch ? { fetch: deps.fetch } : {}) });
  const document = (value: object): void => write(JSON.stringify({ schemaVersion: 1, ...value }, null, 2));
  const show = (lead: string, folio: HubFolio): void => { for (const line of [lead, `  id:    ${safe(folio.id)}`, `  link:  ${safe(folio.url)}`, audience(folio)]) write(line); };

  try {
    if (page) {
      const body: PublishFolioRequest = { ...page, title: titleOf(page.html, page.name), ...(access === undefined ? {} : { access }), ...(yes ? { linkConfirmed: true } : {}) };
      const answer = await client.publishFolio(body).catch(async (error: unknown) => {
        if (!(error instanceof HubSyncRequestError) || error.status !== LINK_UNCONFIRMED) throw error;
        await confirmLink(`The published “${safe(page.name)}” is open to anyone who has its link, and so would the new page be.`, `“${safe(page.name)}” is already published, and anyone who has its link can open it. Put the new page there?`);
        return client.publishFolio({ ...body, linkConfirmed: true });
      });
      if (json) return document(answer);
      return show(`${answer.created ? "Published" : "Updated"} “${safe(answer.folio.title)}”.`, answer.folio);
    }
    if (verb === "list") {
      const { folios, hidden = [] } = await client.listFolios();
      if (json) return document({ hub: { url, projectId }, folios, hidden });
      if (folios.length === 0 && hidden.length === 0) return write("No folio of this project is on the Hub for you. Publish one with: keryx folio publish <file.html>");
      for (const folio of folios) write(`${safe(folio.id)}  ${folio.access.padEnd(8)}${folio.mine ? "yours" : safe(folio.ownerLabel)}  ${safe(folio.title)}\n  ${safe(folio.url)}`);
      if (hidden.length > 0) write("Private folios of other people. As an operator you cannot open them, but you can remove them:");
      for (const folio of hidden) write(`${safe(folio.id)}  ${safe(folio.ownerLabel)}  ${safe(folio.updatedAt.slice(0, 10))}`);
      return;
    }
    if (verb === "access") {
      const { folio } = await client.setFolioAccess(positionals[0]!, access as FolioAccess);
      if (json) return document({ folio });
      return show(`“${safe(folio.title)}” now has ${folio.access} access.`, folio);
    }
    const answer = await client.deleteFolio(positionals[0]!);
    if (json) return document(answer);
    write("Removed from the Hub. Its link no longer works; the local file stays.");
  } catch (error) {
    throw failureOf(error, tokenEnv) ?? error;
  }
}

export async function folioRun(args: readonly string[], deps: FolioDeps = {}): Promise<number> {
  const write = deps.write ?? ((line: string) => { console.log(line); });
  try {
    await run(args, deps, write);
    return 0;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    (deps.writeError ?? ((line: string) => { console.error(line); }))(safe(error.message));
    if (args.includes("--json")) write(JSON.stringify({ schemaVersion: 1, refusal: { reason: error.reason, message: safe(error.message) } }, null, 2));
    return 1;
  }
}

export async function folioCommand(args: string[]): Promise<void> {
  if (args[0] === undefined || ["--help", "-h", "help"].includes(args[0])) return printFolioHelp();
  const code = await folioRun(args);
  if (code !== 0) process.exitCode = code;
}
