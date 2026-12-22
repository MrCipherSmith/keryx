import { describe, expect, test } from "bun:test";
import type { HubDocumentKind } from "./contracts";
import { HUB_DOCUMENT_KINDS, HUB_IMPORT_ROOTS, importKindForPath, isHubDocumentKind } from "./document-kinds";

describe("Hub document kinds", () => {
    test("the kind list is closed and the guard accepts only its string members", () => {
        expect([...HUB_DOCUMENT_KINDS]).toEqual(["wiki", "spec", "memory", "rule", "skill", "decision"]);
        for (const kind of HUB_DOCUMENT_KINDS) expect(isHubDocumentKind(kind)).toBe(true);
        for (const value of ["code", "", "Wiki", "wiki ", ["wiki"], { kind: "wiki" }, 0, null, undefined, "toString", "__proto__"]) expect(isHubDocumentKind(value)).toBe(false);
    });

    test("every import root yields its kind for a Markdown file below it", () => {
        const expected: [string, HubDocumentKind][] = [
            ["openspec/specs", "spec"], ["openspec/changes", "spec"], [".metaproject/wiki/decisions", "decision"], [".metaproject/wiki", "wiki"],
            [".metaproject/memory", "memory"], [".metaproject/rules", "rule"], [".metaproject/skills/project-rules", "rule"],
            [".metaproject/skills", "skill"], [".metaproject/project-skills", "skill"],
        ];
        expect(HUB_IMPORT_ROOTS.map(({ root, kind }) => [root, kind]).sort()).toEqual([...expected].sort());
        for (const [root, kind] of expected) {
            expect(importKindForPath(`${root}/page.md`)).toEqual({ kind, accepted: true });
            expect(importKindForPath(`${root}/nested/deeper/page.md`)).toEqual({ kind, accepted: true });
        }
    });

    test("the longest matching root decides the kind", () => {
        expect(importKindForPath(".metaproject/wiki/decisions/a.md")).toEqual({ kind: "decision", accepted: true });
        expect(importKindForPath(".metaproject/wiki/architecture/a.md")).toEqual({ kind: "wiki", accepted: true });
        expect(importKindForPath(".metaproject/skills/project-rules/README.md")).toEqual({ kind: "rule", accepted: true });
        expect(importKindForPath(".metaproject/skills/gdskills/review/SKILL.md")).toEqual({ kind: "skill", accepted: true });
        // A sibling that merely shares the prefix text is not below the longer root.
        expect(importKindForPath(".metaproject/wiki/decisions-archive/a.md")).toEqual({ kind: "wiki", accepted: true });
        expect(importKindForPath(".metaproject/skills/project-rules-old/a.mdc")).toEqual({ kind: "skill", accepted: false });
    });

    test(".mdc is accepted only for rules and other extensions for no kind", () => {
        expect(importKindForPath(".metaproject/rules/core/style.mdc")).toEqual({ kind: "rule", accepted: true });
        expect(importKindForPath(".metaproject/skills/project-rules/style.mdc")).toEqual({ kind: "rule", accepted: true });
        for (const path of [".metaproject/wiki/a.mdc", ".metaproject/wiki/decisions/a.mdc", ".metaproject/memory/a.mdc", ".metaproject/skills/a.mdc", ".metaproject/project-skills/a.mdc", "openspec/specs/a.mdc"]) expect(importKindForPath(path)?.accepted).toBe(false);
        for (const path of [".metaproject/rules/a.json", ".metaproject/rules/a", ".metaproject/rules/a.md.bak", ".metaproject/wiki/a.txt", ".metaproject/memory/md"]) expect(importKindForPath(path)?.accepted).toBe(false);
    });

    test("paths outside every root, and the roots themselves, have no kind", () => {
        for (const path of ["README.md", "docs/guide.md", ".metaproject/index.md", ".metaproject/data/cache.md", ".metaproject/flows/1/plan.md", ".metaproject/wikis/a.md", "openspec/project.md", "x/.metaproject/wiki/a.md", ".metaproject/wiki", ".metaproject/rules/", ""]) expect(importKindForPath(path)).toBeUndefined();
    });
});
