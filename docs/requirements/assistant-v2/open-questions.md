# Open questions

Each question names the phase it blocks. Recommendations are proposals, not decisions. The owner decided Q1–Q5 on
2026-12-20; the decision under each question replaces its recommendation. Q1's pick (B′) followed the spikes the same day.

## Q1. Shape of the assistant service (blocks P3) — decided 2026-12-20

Should the assistant work without Desktop, and if so, how?

- **A. Merge the chat agent into the daemon.** The daemon hosts the ACP agent loop; Desktop attaches.
- **B. Host an ordinary keryx shell session with the `assistant` profile in the daemon.** Brings rewind, Hub sync,
  model switching and `/remote-control` from the shell; the assistant stops being a separate session kind.
- **C. Keep v1.** The assistant runs only while its Desktop screen is open.

Recommendation: decide between A and B after a one-day spike each, measured against AV-3.1–3.6. C contradicts U1.

**Decision (2026-12-20):** run a one-day spike of each — A is the agent loop inside the daemon, B is a keryx session
with the `assistant` profile inside the daemon. Compare them on AV-3.1–3.6, then the owner picks. The spikes are
running now; their results will land as `spike-a-daemon-agent.md` and `spike-b-daemon-session.md`.

**Pick (2026-12-20, after the spikes):** **B′** — the daemon hosts the unchanged ACP server in the `assistant` profile
as a supervised child process and is its client; Desktop attaches to the daemon (Unix socket), and the queue is kept on
disk next to the session id. Both spikes converged on the same mechanism ([spike A](spike-a-daemon-agent.md),
[spike B](spike-b-daemon-session.md)); B covered more of AV-3.x and both recommended a supervised child so a chat crash
cannot take Telegram polling down. Still open for P3, from the spikes: drop or re-run a turn a restart interrupted;
with Desktop closed, run project work in project sessions the daemon opens or through the Hub; keep the
Desktop-spawned chat as a fallback (never concurrent with the daemon's); an unanswered card in a daemon-started turn
must not hold the queue forever; open chat questions expire on restart (AV-2.5).

## Q2. Unconfined `shell_exec` in trust/auto (affects P4) — decided 2026-12-20

v1 keeps it (R21 as amended, twice confirmed). P4 adds an audit journal either way. Keep it, or limit trust/auto shell
to the assistant workspace and move project changes to typed tools only?

Recommendation: keep it with audit; revisit after the P4 inventory shows how much of daily use the typed tools cover.

**Decision (2026-12-20):** keep unconfined `shell_exec` in trust/auto and add an audit journal. Revisit after the P4
typed-tool inventory.

## Q3. Competitive comparison (affects P5, P6 priorities) — decided 2026-12-20

The program's comparison with other agent operators is from general knowledge, not a fresh review. Run a dated
feature-by-feature comparison before P5?

Recommendation: yes, as a short research task during P1; it may reorder P5 and P6.

**Decision (2026-12-20):** yes — a short, dated, feature-by-feature comparison, run in parallel with the other work.
It may reorder P5 and P6. See [competitor-comparison.md](competitor-comparison.md).

## Q4. How the program is run — decided 2026-12-20

One program with a flow per phase and small PRs into `main` (recommended), or an umbrella branch with phase PRs into it
as in the hub-session-sync program?

Recommendation: small PRs into `main` behind flags — the umbrella branch is what made #1636 too large to review.

**Decision (2026-12-20):** small PRs into `main` behind flags, one keryx flow per phase. No umbrella branch.

## Q5. Daily digest and spend limits defaults (blocks P5, P6) — decided 2026-12-20

Digest time and channel, and the default daily limit (or none until the owner sets one).

**Decision (2026-12-20):** the digest goes out at 09:00 local time to the general assistant topic, and the time is
configurable. No default spend limit: spend is only tracked.
