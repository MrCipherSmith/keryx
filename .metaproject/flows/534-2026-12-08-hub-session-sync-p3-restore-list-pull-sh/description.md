# Hub session sync P3: restore (list, pull, share, forget, origin note, git comparison, From Hub picker, hub status statement)

Status: formalized
Source: phase P3 of `docs/requirements/hub-session-sync/implementation-plan.md`; specification sections 5.4, 5.5, 6, 7 and criteria AC-8 to AC-12, AC-30 and the client half of AC-26.

## Problem

A session copied to the Team Hub by phases P1 and P2 cannot be used from a client. No client command lists the stored sessions a person may see, none pulls one into a local checkout, and none changes the visibility of a Hub copy or deletes it. The session pickers of `keryx shell` and of the desktop application show local sessions only. `keryx hub status` does not say who can read synced history, which specification section 6 and AC-26 require of it.

## Expected Outcome

- From a checkout connected to the Hub, a person lists the stored sessions they may see (`keryx sessions list --hub`), pulls one (`keryx sessions pull <hub-session-id> [--into <path>]`) and continues it locally with its context.
- A pulled session is a new local session written through the session store's normal write path. Its context and archive equal the Hub copy. It has no slate, no rewind data and no tool-output files. The Hub copy and the original local session are unchanged.
- The summary of a pulled session records where it came from. The first turn after the pull carries one origin note with the origin machine label, both project paths and the recorded versus current repository, branch, commit and uncommitted-changes flag.
- A pull into a checkout connected to another Hub project is refused. A pull whose recorded repository differs from the target's asks for confirmation and records the answer.
- For every native provider adapter a test fixes which case of specification section 5.5 applies. For the provider mode that rejects a tool-bearing history without replay data, the earlier tool rounds of a pulled session are given to the provider as plain text, and the origin note says so.
- The owner changes visibility (`keryx sessions share <id> --project | --private`) and deletes the Hub copy (`keryx sessions forget <id>`) from the client.
- A pulled session in a checkout with sync on becomes a new synced session that references the one it was pulled from.
- The session pickers of the readline shell, the full-screen shell and the desktop application show a "From Hub" group; choosing a row pulls the session and opens it.
- `keryx hub status` states that synced history is stored on the Hub without application-level encryption and who can read it.
- The plan and the specification name P3 as the phase that delivered these, and state what was not verified.

## Outcome criteria

- not measured — the phase is not released; the first observable outcome is the owner trial on two machines (verification task V12 of the plan), which this flow does not run.

## Out of Scope

- Any change to the Hub routes, storage or authorization (`src/hub/session-sync`); the phase reads them as they are.
- Running a session on the Hub, or any session-host process.
- Uploading or restoring reasoning, slate, rewind data, spilled tool output or the uncommitted working-copy diff.
- The Hub web application, Web Push (P5), Telegram links and the live-share link (P6b).
- A live run against a deployed Hub, a real second machine, or a real provider endpoint.
- Merge and release.
