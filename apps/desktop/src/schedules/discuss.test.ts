import { expect, test } from "bun:test";
import { discussionOf } from "./discuss";

test("an idea in plain words becomes a discussion; the forms keryx answers itself do not", () => {
  expect(discussionOf("/schedule look at my PRs every morning")).toMatch(/^look at my PRs every morning\n\n.*scheduled-tasks skill/);
  expect(discussionOf("/schedule edit the nightly task so that it runs hourly")).toContain("edit the nightly task");
  expect(discussionOf("/Schedule каждое утро\nсмотри мои PR ")).toMatch(/^каждое утро\nсмотри мои PR\n\n/);
  for (const line of ["/schedule", "/schedule edit nightly", "/schedule --name a --every hourly -- look", "/schedule new --repeat daily", "/schedule confirmed --name a", "/schedules pause a", "/scheduled x", "please /schedule x"]) {
    expect(discussionOf(line)).toBeUndefined();
  }
});
