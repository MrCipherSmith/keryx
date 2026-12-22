# Assistant v2 P3 slice 1: assistant service host (supervised child, behind KERYX_ASSISTANT_SERVICE)

Status: formalized
Source: parent session (assistant v2 handoff, 2026-12-20); owner picked B′ for Q1

## Problem

The assistant chat lives only while Keryx Desktop runs it (`keryx acp --profile assistant` spawned by the Desktop).
With Desktop closed, a Telegram message gets "not open in Keryx Desktop", and a question or approval from the chat
cannot reach the owner. Assistant v2 Q1 settled on B′: the assistant daemon hosts the chat as a supervised child.

## Expected Outcome

With `KERYX_ASSISTANT_SERVICE=1`, the daemon runs the unchanged ACP server (`assistant` profile) as a child process,
is its only client, restarts it on a crash with backoff while Telegram polling stays alive, keeps a turn queue on disk
next to the session id, sends the chat's questions and approvals to Telegram, and keeps history and model across a
daemon restart. With the flag off, nothing changes.

## Outcome criteria

- not measured — behind a flag, off by default; live Telegram use starts with slice 2 (Desktop attach).

## Out of Scope

- Desktop attach (`keryx assistant attach`, the Desktop argv switch) — slice 2.
- Project work with Desktop closed.
- Live Telegram and a real daemon run (scenarios use the fake Bot API and a replayed model).
