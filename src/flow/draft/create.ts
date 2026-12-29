import path from "node:path";
import { writeFileAtomic } from "../../lib/fs";
import type { FlowInitInput, FlowInitResult, FlowState } from "../types";
import { packageFromDraft } from "./package";
import { consumeDraft } from "./store";

interface DraftFlowService {
  init(input: FlowInitInput): Promise<FlowInitResult>;
  freeze(input: { cwd: string; id: string }): Promise<FlowState>;
}

/** The draft's folio as it was when the flow was made, kept in the package. */
export const DISCUSSION_FILE = "discussion.html";

/**
 * Creates a flow from a ready draft and freezes its criteria. Refuses, creating nothing, while the draft is not ready.
 * The flow is not started: that stays the person's own step.
 */
export async function createFlowFromDraft(
  service: DraftFlowService, slug: string, input: Omit<FlowInitInput, "title" | "slug" | "issue" | "content" | "origin" | "originQuote" | "originSource">,
): Promise<FlowInitResult> {
  const { folioHtml, ...made } = await consumeDraft(input.cwd, slug, async ({ draft, readiness }) => {
    if (!readiness.ready) throw new Error(`draft ${slug} is not ready:\n${readiness.problems.map((problem) => `  - ${problem}`).join("\n")}`);
    const created = await service.init({
      ...input, title: draft.title, slug, content: packageFromDraft(draft, slug),
      origin: "human-request", originQuote: draft.request?.quote, originSource: draft.request?.source,
    });
    // By directory name: an id can be shared by packages of sibling branches.
    try {
      return { ...created, flow: await service.freeze({ cwd: input.cwd, id: path.basename(created.dir) }) };
    } catch (error) {
      // The flow is there and the draft must say so, or the next try would make a second one.
      const why = error instanceof Error ? error.message : String(error);
      return { ...created, contextNotes: [...created.contextNotes, `the criteria were not frozen: ${why}`] };
    }
  });
  await writeFileAtomic(path.join(input.cwd, made.dir, DISCUSSION_FILE), folioHtml);
  return made;
}
