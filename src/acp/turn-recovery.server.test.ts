// A Desktop turn retries a transient provider failure inside the same turn, as `keryx shell` does. Without it a review
// session stopped on each overloaded 403 or 504 and waited for the operator to type "continue" (2026-12-22).

import { afterEach, expect, test } from "bun:test";
import { driveTurn, recordingProvider, removeFixtureFiles, shellHarness, textRound, type Round } from "./shell-profile.test-helpers";

afterEach(removeFixtureFiles);

const gatewayTimeout: Round = [{ kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "OpenAI API returned HTTP 504" } }];
const tokenExpired: Round = [{ kind: "provider_error", error: { kind: "authentication", retryable: false, message: "403 token expired" } }];

test("a retryable provider error is retried in the same turn, and the turn answers", async () => {
  const { provider, requests } = recordingProvider([gatewayTimeout, textRound("reviewed")]);
  const h = shellHarness({ serverOptions: { provider } });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "review the pull request");
    // One operator line, two model requests: the second is the recovery attempt of the same round.
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(h.frames)).toContain("reviewed");
  } finally {
    await h.end();
  }
}, 20_000);

test("a non-retryable provider error still ends the turn without a retry", async () => {
  const { provider, requests } = recordingProvider([tokenExpired, textRound("never sent")]);
  const h = shellHarness({ serverOptions: { provider } });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "review the pull request");
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(h.frames)).not.toContain("never sent");
  } finally {
    await h.end();
  }
});
