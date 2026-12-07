/**
 * Closed set of Team Hub document kinds and the checkout roots an import reads each from.
 * Imports nothing: the Hub ships as an allowlisted source archive of `src/hub`.
 */
export const HUB_DOCUMENT_KINDS = ["wiki", "spec", "memory", "rule", "skill", "decision"] as const;
type Kind = typeof HUB_DOCUMENT_KINDS[number];
export function isHubDocumentKind(value: unknown): value is Kind { return typeof value === "string" && HUB_DOCUMENT_KINDS.some(kind => kind === value); }

export type HubImportRoot = { root: string; kind: Kind; extensions: readonly string[] };
const MARKDOWN = [".md"] as const, RULE_FILES = [".md", ".mdc"] as const;
/** Checkout-relative roots, POSIX separators. A root nested in another overrides it for the paths below it. */
export const HUB_IMPORT_ROOTS: readonly HubImportRoot[] = [
    { root: "openspec/specs", kind: "spec", extensions: MARKDOWN },
    { root: "openspec/changes", kind: "spec", extensions: MARKDOWN },
    { root: ".metaproject/wiki/decisions", kind: "decision", extensions: MARKDOWN },
    { root: ".metaproject/wiki", kind: "wiki", extensions: MARKDOWN },
    { root: ".metaproject/memory", kind: "memory", extensions: MARKDOWN },
    { root: ".metaproject/rules", kind: "rule", extensions: RULE_FILES },
    { root: ".metaproject/skills/project-rules", kind: "rule", extensions: RULE_FILES },
    { root: ".metaproject/skills", kind: "skill", extensions: MARKDOWN },
    { root: ".metaproject/project-skills", kind: "skill", extensions: MARKDOWN },
];
/** Kind of the longest root a checkout-relative file path lies below, and whether that kind takes the file's extension. */
export function importKindForPath(path: string): { kind: Kind; accepted: boolean } | undefined {
    let match: HubImportRoot | undefined;
    for (const candidate of HUB_IMPORT_ROOTS) if (path.startsWith(`${candidate.root}/`) && path.length > candidate.root.length + 1 && (!match || candidate.root.length > match.root.length)) match = candidate;
    return match && { kind: match.kind, accepted: match.extensions.some(extension => path.endsWith(extension)) };
}
