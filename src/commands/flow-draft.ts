// `keryx flow draft`: the drafts a new flow is discussed in. The agent's `flow_draft` tool and this command go through
// the same `src/flow/draft/` functions, so an agent without the tool can do the same from a shell.

import { readFile } from "node:fs/promises";
import { optionValue } from "../lib/args";
import { style, symbols } from "../lib/ui";
import {
  changeDraft, checkProjectDraft, draftFolioPath, draftPath, listDrafts, projectContext, readDraft, renderDraft, renderProjectDraft, type DraftChange, type DraftReadiness,
} from "../flow/draft/service";
import { createMetaprojectAdapter } from "../harness/tool/metaproject-adapter";

export const FLOW_DRAFT_HELP = [
  "keryx flow draft list [--json]",
  "keryx flow draft show <name> [--json]   (--json: its flow and what is missing)",
  "keryx flow draft look \"<words>\"   (what the wiki, code graph, memory and past flows hold about an idea)",
  "keryx flow draft apply <name> --changes '<json list>' | --file <path|->   (the changes the flow_draft tool takes)",
  "keryx flow draft check <name> [--json]   (what is missing before the flow can be created; exit 1 while something is)",
  "keryx flow draft render <name>   (write the page again after the draft was edited by hand)",
];

const usage = (line: number) => new Error(`Usage: ${FLOW_DRAFT_HELP[line]!}`);

export async function runFlowDraft(args: string[]): Promise<void> {
  const cwd = process.cwd();
  const json = args.includes("--json");
  const [command, name] = args;
  const slug = (line: number): string => {
    if (name === undefined || name.startsWith("-")) throw usage(line);
    return name;
  };
  switch (command) {
    case "list": {
      const drafts = await listDrafts(cwd);
      if (json) return void console.log(JSON.stringify(drafts, null, 2));
      if (drafts.length === 0) return void console.log("No drafts.");
      for (const draft of drafts) {
        const state = draft.error ?? (draft.flow !== undefined ? `flow ${draft.flow}` : draft.ready ? "ready" : "in discussion");
        console.log(`${draft.slug}  ${style.dim(state)}  ${draft.title}`);
      }
      return;
    }
    case "show": {
      const draft = await readDraft(cwd, slug(1));
      if (json) console.log(JSON.stringify({ title: draft.title, flow: draft.flow, readiness: await checkProjectDraft(cwd, draft) }, null, 2));
      else process.stdout.write(renderDraft(draft));
      return;
    }
    case "look": {
      if (name === undefined || name.trim() === "") throw usage(2);
      return void console.log(await projectContext(createMetaprojectAdapter(cwd), name));
    }
    case "apply": {
      const draft = slug(3);
      const changes = await changesFrom(args);
      const result = await changeDraft(cwd, draft, changes, () => new Date());
      console.log(`${style.green(symbols.ok)} ${draftPath(draft)}  ${style.dim(result.changed.join(", "))}`);
      console.log(`  page: ${draftFolioPath(draft)}`);
      return printReadiness(draft, result.readiness);
    }
    case "check": {
      const draft = slug(4);
      const readiness = await checkProjectDraft(cwd, await readDraft(cwd, draft));
      if (json) console.log(JSON.stringify(readiness, null, 2));
      else printReadiness(draft, readiness);
      if (!readiness.ready) process.exitCode = 1;
      return;
    }
    case "render": {
      const draft = slug(5);
      const view = await renderProjectDraft(cwd, draft);
      console.log(`${style.green(symbols.ok)} ${view.folio}`);
      return;
    }
    default:
      throw new Error(`Usage:\n${FLOW_DRAFT_HELP.map((line) => `  ${line}`).join("\n")}`);
  }
}

async function changesFrom(args: string[]): Promise<DraftChange[]> {
  const file = optionValue(args, "--file");
  const inline = optionValue(args, "--changes");
  if ((file === undefined) === (inline === undefined)) throw usage(3);
  const text = inline ?? (file === "-" ? await Bun.stdin.text() : await readFile(file!, "utf8"));
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`the changes are not JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  const list = Array.isArray(value) ? value : [value];
  if (list.length === 0 || list.some((entry) => entry === null || typeof entry !== "object" || Array.isArray(entry))) {
    throw new Error("the changes are a JSON list of objects, each with an `op`");
  }
  return list as DraftChange[];
}

function printReadiness(slug: string, readiness: DraftReadiness): void {
  if (readiness.ready) console.log(`  ${style.green("ready")}: keryx flow init --draft ${slug}`);
  else console.log("  still missing:");
  for (const problem of readiness.problems) console.log(`  ${style.red(symbols.cross)} ${problem}`);
  for (const entry of readiness.notes) console.log(`  ${style.dim(`note: ${entry}`)}`);
}
