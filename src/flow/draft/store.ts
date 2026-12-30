// Draft files of a project: `.keryx/flow-drafts/<slug>.md`, and the folio made from each,
// `.keryx/folios/flow-<slug>.html`. The draft is the source; the folio is written again after every change.

import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { writeContained } from "../../lib/contained-write";
import { pathExists, withFileLock } from "../../lib/fs";
import { renderDraftFolio } from "./folio";
import { applyChanges, checkDraft, newDraft, parseDraft, renderDraft, type DraftChange, type DraftReadiness, type FlowDraft } from "./model";

export const DRAFT_FOLDER = ".keryx/flow-drafts";

export function assertDraftSlug(slug: unknown): string {
  if (typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) {
    throw new Error("a draft's name is 1 to 40 of a-z, 0-9 and -, for example scheduled-runs");
  }
  return slug;
}

export const draftPath = (slug: string) => `${DRAFT_FOLDER}/${assertDraftSlug(slug)}.md`;
export const draftFolioPath = (slug: string) => `.keryx/folios/flow-${assertDraftSlug(slug)}.html`;

export const draftExists = (cwd: string, slug: string) => pathExists(path.join(cwd, draftPath(slug)));

export async function readDraft(cwd: string, slug: string): Promise<FlowDraft> {
  const file = draftPath(slug);
  let text: string;
  try {
    text = await readFile(path.join(cwd, file), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`there is no draft ${slug} (${file})`, { cause: error });
    throw error;
  }
  return parseDraft(text);
}

/** `checkDraft`, and every project file a fact names must exist: a made-up path is the cheapest mistake to catch. */
export async function checkProjectDraft(cwd: string, draft: FlowDraft): Promise<DraftReadiness> {
  const readiness = checkDraft(draft);
  const missing: string[] = [];
  for (const fact of draft.facts) {
    const file = projectFileOf(fact.ref);
    if (file !== undefined && !(await pathExists(path.join(cwd, file))) && !(await pathExists(path.join(cwd, ".metaproject/wiki", file)))) missing.push(`${fact.id} names ${file}, which is not in the project`);
  }
  return missing.length === 0 ? readiness : { ...readiness, ready: false, problems: [...readiness.problems, ...missing] };
}

/** The path, from the project or from its wiki, of `src/a.ts`, `src/a.ts:12` or `src/a.ts:12-40`; undefined for a link, a flow or any other words. */
function projectFileOf(ref: string | undefined): string | undefined {
  const file = /^(?:\.\/)?([\w@.][^\s:]*\/[^\s:]*|[\w-]+\.[a-z]{1,5})(?::\d+(?:-\d+)?)?$/i.exec(ref ?? "")?.[1];
  return file === undefined || file.split("/").includes("..") ? undefined : file;
}

export interface DraftView {
  slug: string;
  draft: FlowDraft;
  readiness: DraftReadiness;
  /** Project-relative. */
  folio: string;
}

async function publish(cwd: string, slug: string, draft: FlowDraft, changed: readonly string[]): Promise<DraftView> {
  const readiness = await checkProjectDraft(cwd, draft);
  await writeContained(cwd, draftPath(slug), renderDraft(draft));
  const folio = draftFolioPath(slug);
  await writeContained(cwd, folio, renderDraftFolio(draft, readiness, changed));
  return { slug, draft, readiness, folio };
}

const locked = <T>(cwd: string, slug: string, work: () => Promise<T>) =>
  withFileLock(path.join(cwd, DRAFT_FOLDER, `.${assertDraftSlug(slug)}.lock`), work);

/**
 * Applies `changes` to the draft and writes it and its folio. A draft that is not there yet is created, and then
 * needs a `title` change among them.
 */
export async function changeDraft(cwd: string, slug: string, changes: readonly DraftChange[], now: () => Date): Promise<DraftView & { changed: string[] }> {
  return locked(cwd, slug, async () => {
    const at = now().toISOString();
    const exists = await draftExists(cwd, slug);
    const title = changes.find((change) => change.op === "title")?.text;
    if (!exists && title === undefined) throw new Error(`there is no draft ${slug}; start it with a title change`);
    const before = exists ? await readDraft(cwd, slug) : newDraft(title as string, at);
    const { draft, changed } = applyChanges(before, changes, at);
    return { ...(await publish(cwd, slug, draft, exists ? changed : [])), changed };
  });
}

/** Writes the folio again, after the draft was edited by hand. */
export async function renderProjectDraft(cwd: string, slug: string): Promise<DraftView> {
  return locked(cwd, slug, async () => publish(cwd, slug, await readDraft(cwd, slug), []));
}

/** Runs `create` with the draft held, then records the flow it made. Two callers cannot make two flows from one draft. */
export async function consumeDraft<T extends { dir: string }>(
  cwd: string, slug: string, create: (view: { draft: FlowDraft; readiness: DraftReadiness }) => Promise<T>,
): Promise<T & { folioHtml: string }> {
  return locked(cwd, slug, async () => {
    const draft = await readDraft(cwd, slug);
    const made = await create({ draft, readiness: await checkProjectDraft(cwd, draft) });
    const done = { ...draft, flow: path.basename(made.dir) };
    const view = await publish(cwd, slug, done, []);
    return { ...made, folioHtml: await readFile(path.join(cwd, view.folio), "utf8") };
  });
}

export interface DraftListing { slug: string; title: string; flow?: string; ready: boolean; error?: string }

export async function listDrafts(cwd: string): Promise<DraftListing[]> {
  const names = await readdir(path.join(cwd, DRAFT_FOLDER)).catch(() => [] as string[]);
  const slugs = names.filter((name) => /^[a-z0-9][a-z0-9-]{0,39}\.md$/.test(name)).map((name) => name.slice(0, -3)).sort();
  return Promise.all(slugs.map(async (slug) => {
    try {
      const draft = await readDraft(cwd, slug);
      return { slug, title: draft.title, ...(draft.flow === undefined ? {} : { flow: draft.flow }), ready: (await checkProjectDraft(cwd, draft)).ready };
    } catch (error) {
      return { slug, title: slug, ready: false, error: error instanceof Error ? error.message : String(error) };
    }
  }));
}
