import { expect, test } from "bun:test";
import { renderDraftFolio } from "./folio";
import { applyChanges, checkDraft, newDraft, type DraftChange } from "./model";

const page = (title: string, changes: DraftChange[], changed: string[] = [], flow?: string) => {
  const draft = { ...applyChanges(newDraft(title, "t"), changes, "t").draft, ...(flow === undefined ? {} : { flow }) };
  return renderDraftFolio(draft, checkDraft(draft), changed);
};

test("nothing the draft holds becomes markup", () => {
  const evil = `<img src=x onerror=alert(1)></script><b>"'`;
  const html = page(evil, [
    { op: "request", text: evil, source: evil }, { op: "text", section: "problem", text: `${evil}\n- ${evil}` },
    { op: "decide", text: evil, why: evil, rejected: [evil] }, { op: "ask", text: evil, recommend: evil },
    { op: "criterion", text: evil, verify: `exec \`echo ${evil}\`` }, { op: "criterion", text: evil, verify: `none — ${evil}` },
    { op: "fact", text: evil, ref: evil }, { op: "task", text: evil, after: [evil] }, { op: "risk", text: evil }, { op: "exclude", text: evil },
  ]);
  expect(html).not.toContain("<img");
  expect(html).not.toContain("<b>");
  expect(html.match(/<\/script>/g)).toHaveLength(1);
});

test("marks what the last change touched and nothing else", () => {
  const changes: DraftChange[] = [{ op: "decide", text: "One", why: "a", by: "user" }, { op: "decide", text: "Two", why: "b", by: "assumption" }];
  const html = page("Runs", changes, ["D2"]);
  expect(html).toContain('id="D2" data-new');
  expect(html.match(/ data-new[ >]/g)).toHaveLength(1);
});

test("its words follow the draft's language", () => {
  expect(page("Scheduled runs", [])).toContain('<html lang="en">');
  const russian = page("Расписания", [{ op: "ask", text: "Когда?" }]);
  expect(russian).toContain('<html lang="ru">');
  expect(russian).toContain("Открытых вопросов: 1");
});

test("says which flow came from it", () => {
  expect(page("Runs", [], [], "012-2026-12-29-runs")).toContain("Flow 012");
});
