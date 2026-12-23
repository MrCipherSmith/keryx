import { expect, test } from "bun:test";
import type { FlowCard } from "../platform/commands";
import { reviewFlowId } from "./sessionReview";

const flow = (id: string, status: string): FlowCard => ({
  id, dir: id + "-work", idValid: true, commandRef: null, title: "Work " + id, status, previousStatus: null, blocked: false,
  owner: null, prUrl: null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0, updatedAt: null,
  completionExceptions: false, error: null,
});

test("/review takes the session's Flow unless it is closed; a Flow the user named is taken as asked", () => {
  const flows = [flow("010", "closed"), flow("020", "in-progress")];
  expect(reviewFlowId(flows, "020-work")).toBe("020");
  expect(reviewFlowId(flows, "010-work")).toBeUndefined();
  expect(reviewFlowId(flows, "020-work", "10")).toBe("010");
  expect(reviewFlowId(flows, "010-work", "20")).toBe("020");
});
