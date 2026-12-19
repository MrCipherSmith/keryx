# Open questions

Each question names the phase it blocks. Recommendations are proposals, not decisions.

## Q1. Shape of the assistant service (blocks P3)

Should the assistant work without Desktop, and if so, how?

- **A. Merge the chat agent into the daemon.** The daemon hosts the ACP agent loop; Desktop attaches.
- **B. Host an ordinary keryx shell session with the `assistant` profile in the daemon.** Brings rewind, Hub sync,
  model switching and `/remote-control` from the shell; the assistant stops being a separate session kind.
- **C. Keep v1.** The assistant runs only while its Desktop screen is open.

Recommendation: decide between A and B after a one-day spike each, measured against AV-3.1–3.6. C contradicts U1.

## Q2. Unconfined `shell_exec` in trust/auto (affects P4)

v1 keeps it (R21 as amended, twice confirmed). P4 adds an audit journal either way. Keep it, or limit trust/auto shell
to the assistant workspace and move project changes to typed tools only?

Recommendation: keep it with audit; revisit after the P4 inventory shows how much of daily use the typed tools cover.

## Q3. Competitive comparison (affects P5, P6 priorities)

The program's comparison with other agent operators is from general knowledge, not a fresh review. Run a dated
feature-by-feature comparison before P5?

Recommendation: yes, as a short research task during P1; it may reorder P5 and P6.

## Q4. How the program is run

One program with a flow per phase and small PRs into `main` (recommended), or an umbrella branch with phase PRs into it
as in the hub-session-sync program?

Recommendation: small PRs into `main` behind flags — the umbrella branch is what made #1636 too large to review.

## Q5. Daily digest and spend limits defaults (blocks P5, P6)

Digest time and channel, and the default daily limit (or none until the owner sets one).
