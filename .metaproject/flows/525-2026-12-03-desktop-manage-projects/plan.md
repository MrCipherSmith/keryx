# Implementation Plan

Status: draft

## Approach

Use **Settings → Projects** as the full management surface and add **Manage Projects…** to the title-bar project menu. A tab has room for identities, disconnected projects and feedback. A sidebar row menu can remain useful for the current item. The title-bar menu stays short and opens the same tab rather than duplicating its controls.

## Steps

1. Build the list from saved project configurations, project history and bar entries. Deduplicate by project identity. Show the display name, folder, SSH host when present, and open or background status.
2. Add the Settings tab and the title-bar shortcut. Reuse Add Project and Project Settings for configuration, including the selected project's GitHub connection. Store a display name independently from the project's address.
3. Add Remove from Keryx. Close an open entry through the existing confirmation before removing it from the bar, recents and the saved project list. Keep the checkout and its work accessible when reopening the folder.
4. Verify with an isolated local project and an SSH project on geekom. Cover cancellation during active work, persistence after restart, re-adding a project, keyboard access and the same path on two hosts.

## Risks

- Project history, the bar and live windows change independently. Use the full project identity and propagate successful updates to every visible list.
- An SSH project can be offline. Operations on its saved name and registration should still work. Show a recoverable connection error when opening the project itself fails.
