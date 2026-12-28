import { describe, expect, test } from "bun:test";
import { fileLinkHref, fileLinkTitle, projectFileLink } from "./fileLinks";

const ROOT = "/work/my app";
const link = (href: string) => projectFileLink(href, ROOT);

describe("projectFileLink", () => {
  test("a path relative to the project, an absolute path inside it and a file URL name the same file", () => {
    for (const href of ["src/app.ts", "./src/app.ts", "src/lib/../app.ts", "/work/my%20app/src/app.ts", "/work/my app/src/app.ts", "file:///work/my%20app/src/app.ts"]) {
      expect([href, link(href)]).toEqual([href, { path: "src/app.ts" }]);
    }
    expect(link("Makefile")).toEqual({ path: "Makefile" });
    expect(link("src/%5Bid%5D/a%20b.tsx")).toEqual({ path: "src/[id]/a b.tsx" });
  });

  test("a line suffix or a line fragment gives the line", () => {
    for (const href of ["file.ts:42", "file.ts:42:7", "file.ts:42-50", "file.ts#L42", "file.ts#L42-L50", "file.ts#L42C7", "/work/my app/file.ts:42"]) {
      expect([href, link(href)]).toEqual([href, { path: "file.ts", line: 42 }]);
    }
    expect(link("docs/guide.md#usage")).toEqual({ path: "docs/guide.md" });
    expect(link("file.ts:0")).toEqual({ path: "file.ts" });
  });

  test("a path that leaves the project is refused, however it is written", () => {
    for (const href of [
      "../secret.txt", "src/../../secret.txt", "%2e%2e/secret.txt", "..%2Fsecret.txt", "/etc/passwd", "/etc/passwd:3",
      "/work/my app/../other/a.ts", "/work/my app-2/a.ts", "/work/my app", "/work/my app/", "file:///etc/passwd", "~/.ssh/config", "%7E/.ssh/config",
      "//host/share/a.ts", "file://host/a.ts", "file:////host/a.ts", "%2F%2Fhost/a.ts", "..\\secret.txt", "..%5Csecret.txt",
    ]) expect([href, link(href)]).toEqual([href, null]);
  });

  test("schemes, queries, folders, bare fragments and unreadable names are no file links", () => {
    for (const href of [
      "", "#usage", "?a=1", "src/", ".", "https://example.test/a.ts", "javascript:alert(1)", "javascript:42", "java%73cript:alert(1)/a.ts", "data:text/html,x",
      "vscode://file/a.ts:3", "tel:42", "localhost:3000", "a.ts?raw", "a%00.ts", "a%0A.ts", "a%E2%80%AEst.exe", "100%.md",
    ]) {
      const got = link(href);
      // A decoded colon stays part of a name; it can never be read as a scheme again.
      if (href.startsWith("java%73")) expect(got === null || fileLinkHref(got).startsWith("./")).toBe(true);
      else expect([href, got]).toEqual([href, null]);
    }
  });

  test("the href kept in the DOM is relative, has no scheme, and reads back as the same file", () => {
    for (const file of [{ path: "src/a b/[id].ts", line: 3 }, { path: "foo:42" }, { path: "a#b?c%20.ts", line: 9 }, { path: "javascript:x" }]) {
      const href = fileLinkHref(file);
      expect(href.startsWith("./")).toBe(true);
      expect(href.slice(2).split("#")[0]).not.toMatch(/[:?]/);
      expect(link(href)).toEqual(file);
    }
  });
});

test("a link to a folio says it opens in Folios; one to a line of it, in Files", () => {
  expect(fileLinkTitle({ path: ".keryx/folios/plan.html" })).toBe("Open .keryx/folios/plan.html in Folios");
  expect(fileLinkTitle({ path: ".keryx/folios/plan.html", line: 3 })).toBe("Open .keryx/folios/plan.html, line 3 in Files");
});
