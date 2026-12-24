// Test preload, runner-only half: hooks that need `bun:test`, kept apart from `test-preload.ts` because
// that file is also imported by a plain `bun -e` child (test-preload.test.ts), where `beforeEach` throws.
//
// The operator-refusal memory is process-wide. Production clears it on `/clear`, `/new`, a resumed session and a
// mode change; a test has no such event, so without this a refusal in one test would reach the next test in the
// same `bun test` process (a permission-style `ask_user` menu routed to the human). Tests that need the leak to be
// visible, or the memory kept across turns, call the review-system functions themselves.

import { afterAll, beforeEach } from "bun:test";
import { rmSync } from "node:fs";
import { resetOperatorDenials } from "../review/review-system";

beforeEach(() => resetOperatorDenials());

// Registered in a preload, `afterAll` runs once, after the last test file (measured on Bun 1.4.2; not under `--bail`).
// It removes the run's temp directory that `test-preload.ts` created, but only in the process that created it.
// `KERYX_TEST_KEEP_TMP=1` keeps the directory, to look at a failed test's fixtures.
//
// A run of thousands of test files leaves a tree that takes about ten seconds to remove, twice the default hook
// timeout, and a hook that times out fails the run. Hence the limit of its own.
const REMOVAL_TIMEOUT_MS = 5 * 60 * 1_000;
afterAll(() => {
  const runRoot = process.env.KERYX_TEST_TMP_ROOT;
  if (runRoot === undefined || process.env.KERYX_TEST_TMP_OWNER !== String(process.pid)) return;
  if (process.env.KERYX_TEST_KEEP_TMP === "1") {
    console.error(`test temp directory kept: ${runRoot}`);
    return;
  }
  try {
    rmSync(runRoot, { recursive: true, force: true });
  } catch {
    // A fixture without write permission or an open handle: the next run's sweep retries it.
  }
}, REMOVAL_TIMEOUT_MS);
