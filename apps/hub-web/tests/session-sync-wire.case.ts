import { describe, expect, it } from "vitest";
import {
  ARCHIVE_PAGE_MAX_LIMIT,
  SESSION_LIST_MAX_LIMIT,
} from "../../../src/hub/session-sync/wire";
import { ARCHIVE_PAGE_SIZE, LIST_PAGE_SIZE } from "../src/features/session-library/api";

describe("the session library asks for pages the Hub serves", () => {
  it("asks no more sessions per list page than the wire contract allows", () => {
    expect(LIST_PAGE_SIZE).toBeGreaterThan(0);
    expect(LIST_PAGE_SIZE).toBeLessThanOrEqual(SESSION_LIST_MAX_LIMIT);
  });

  it("asks no more lines per archive page than the wire contract allows", () => {
    expect(ARCHIVE_PAGE_SIZE).toBeGreaterThan(0);
    expect(ARCHIVE_PAGE_SIZE).toBeLessThanOrEqual(ARCHIVE_PAGE_MAX_LIMIT);
  });
});
