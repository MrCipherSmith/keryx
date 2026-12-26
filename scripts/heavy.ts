#!/usr/bin/env bun
/**
 * Runs a memory-hungry command in one of a few machine-wide slots, so that sessions and worktrees that share one
 * computer do not all start `tsc` or a wide test run at once.
 *
 *   bun scripts/heavy.ts <command> [args...]
 *
 * One `tsc` over this repository holds about 3 GB; three at once put a 16 GB Mac into swap and took more than ten
 * minutes each. A slot is a loopback port this process keeps open: the kernel frees it when the process ends, however it
 * ends, so no lock file can go stale. The command is never refused: after the wait limit, or when ports cannot be
 * opened (a sandbox), it runs anyway.
 *
 *   KERYX_HEAVY_SLOTS      how many run at once (default: one per 8 GB of memory, at least 1); 0 turns the queue off
 *   KERYX_HEAVY_WAIT_MS    the longest wait for a slot (default 10 minutes)
 *
 * CI runners are not shared, so with `CI` set the command starts at once.
 */
import { createServer, type Server } from "node:net";
import { totalmem } from "node:os";

const FIRST_PORT = 47_610;
const MAX_SLOTS = 16;
const POLL_MS = 500;
const DEFAULT_WAIT_MS = 600_000;
/** Set for the child: a heavy command that starts another one already holds a slot. */
const HELD = "KERYX_HEAVY_HELD";

type Env = Readonly<Record<string, string | undefined>>;

/** How many heavy commands may run at once; 0 means no queue. */
export function slotCount(env: Env, memoryBytes: number): number {
  if (env.CI || env[HELD]) return 0;
  const wanted = env.KERYX_HEAVY_SLOTS;
  if (wanted !== undefined && /^\d+$/.test(wanted)) return Math.min(Number(wanted), MAX_SLOTS);
  return Math.min(Math.max(1, Math.floor(memoryBytes / 8 / 1024 ** 3)), MAX_SLOTS);
}

/** Opens the port; "busy" when another process holds it, "unavailable" when this one may not open ports at all. */
function hold(port: number): Promise<Server | "busy" | "unavailable"> {
  return new Promise((resolve) => {
    const server = createServer((socket) => socket.destroy());
    server.once("error", (error: NodeJS.ErrnoException) => resolve(error.code === "EADDRINUSE" ? "busy" : "unavailable"));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => resolve(server));
  });
}

/** Waits for a free slot. Resolves with its release, which does nothing when the command runs without one. */
export async function acquireSlot(options: { slots: number; waitMs: number; firstPort?: number; pollMs?: number; note?: (line: string) => void }): Promise<() => void> {
  const { slots, waitMs, firstPort = FIRST_PORT, pollMs = POLL_MS, note = () => {} } = options;
  const deadline = Date.now() + waitMs;
  for (let announced = false; slots > 0; announced = true) {
    for (let slot = 0; slot < slots; slot += 1) {
      const held = await hold(firstPort + slot);
      if (held === "unavailable") return () => {};
      if (held !== "busy") return () => void held.close();
    }
    if (Date.now() >= deadline) {
      note("no slot became free in time; running anyway");
      break;
    }
    if (!announced) note(`${slots} heavy command(s) already run on this machine; waiting for a slot (KERYX_HEAVY_SLOTS=0 skips the queue)`);
    await Bun.sleep(pollMs);
  }
  return () => {};
}

if (import.meta.main) {
  const command = process.argv.slice(2);
  if (command.length === 0) {
    console.error("Usage: bun scripts/heavy.ts <command> [args...]");
    process.exit(2);
  }
  const wait = Number(process.env.KERYX_HEAVY_WAIT_MS ?? DEFAULT_WAIT_MS);
  await acquireSlot({
    slots: slotCount(process.env, totalmem()),
    waitMs: Number.isFinite(wait) ? wait : DEFAULT_WAIT_MS,
    note: (line) => console.error(`heavy: ${line}`),
  });
  const child = Bun.spawn(command, { stdio: ["inherit", "inherit", "inherit"], env: { ...process.env, [HELD]: "1" } });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  await child.exited;
  // The slot's port closes with this process.
  process.exit(child.exitCode ?? 1);
}
