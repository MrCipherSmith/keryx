import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistantServiceEnabled, readServiceState, removeServiceState, serviceOwnsChat, serviceParentPids, writeServiceState } from "./service-state";

let dir: string | undefined;
afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});
const newDir = (): string => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-service-state-"));
  return dir;
};

test("KERYX_ASSISTANT_SERVICE=1 or 0 decides; anything else leaves it to the setting, which is on by default", () => {
  expect(assistantServiceEnabled({}, newDir())).toBe(true);
  expect(assistantServiceEnabled({ KERYX_ASSISTANT_SERVICE: "0" })).toBe(false);
  expect(assistantServiceEnabled({ KERYX_ASSISTANT_SERVICE: "true" }, newDir())).toBe(true);
  expect(assistantServiceEnabled({ KERYX_ASSISTANT_SERVICE: " 1 " })).toBe(true);
});

test("a chat is refused only while a live service owns it and the asker is not that service's child", () => {
  const d = newDir();
  const alive = (pid: number): boolean => pid === 100;
  // No service file: the flag is off, nothing changes.
  expect(serviceOwnsChat(d, [7], alive)).toBe(false);
  writeServiceState(d, { pid: 100, child: { state: "running", restarts: 0 } });
  expect(serviceOwnsChat(d, [7], alive)).toBe(true);
  // The service's own child, by its parent pid or by the pid the service handed it (a re-exec'd grandchild).
  expect(serviceOwnsChat(d, [100], alive)).toBe(false);
  expect(serviceOwnsChat(d, serviceParentPids({ KERYX_ASSISTANT_SERVICE_PARENT: "100" }, 7), alive)).toBe(false);
  expect(serviceOwnsChat(d, serviceParentPids({ KERYX_ASSISTANT_SERVICE_PARENT: "nope" }, 7), alive)).toBe(true);
  // A service that died left its file: no longer an owner.
  writeServiceState(d, { pid: 200 });
  expect(serviceOwnsChat(d, [7], alive)).toBe(false);
});

test("the service file is removed only by the service it names", () => {
  const d = newDir();
  writeServiceState(d, { pid: 100 });
  removeServiceState(d, 200);
  expect(readServiceState(d)?.pid).toBe(100);
  removeServiceState(d, 100);
  expect(readServiceState(d)).toBeUndefined();
});
