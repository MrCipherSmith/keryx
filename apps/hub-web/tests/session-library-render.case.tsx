import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import { resetClient } from "../src/api/client";
import type { SessionLine } from "../../../src/hub/session-sync/contract";
import { fakeHub, mountLibrary, owner, session } from "./session-library-support";

/** How often each assistant text went through the Markdown component, which parses its text on every render. */
const renders = vi.hoisted(() => new Map<string, number>());
vi.mock("../src/components/Markdown", () => ({
  Markdown: ({ content }: { content: string }) => {
    renders.set(content, (renders.get(content) ?? 0) + 1);
    return <p>{content}</p>;
  },
}));

const answers = (count: number): SessionLine[] =>
  Array.from({ length: count }, (_, index) => ({ role: "assistant", content: "answer " + index }));

beforeEach(async () => {
  resetClient();
  renders.clear();
  await act(() => i18n.changeLanguage("en"));
});

test("showing more lines renders the new lines only: a line already on the page is not rendered again", async () => {
  fakeHub({ sessions: [session("s-long", { title: "Long session" })], lines: { "s-long": answers(220) } });
  mountLibrary(owner, { syncedSessionId: "s-long" });
  await screen.findByText("answer 199", undefined, { timeout: 20_000 });
  const before = new Map(renders);
  expect(before.get("answer 0")).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: "Show more lines" }));
  await screen.findByText("answer 219", undefined, { timeout: 20_000 });
  for (const text of ["answer 0", "answer 100", "answer 199"]) expect(renders.get(text), text).toBe(before.get(text));
  expect(renders.get("answer 219")).toBeGreaterThan(0);
}, 60_000);
