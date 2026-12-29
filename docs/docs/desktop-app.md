# Keryx for macOS (desktop app)

Keryx Desktop is a macOS app for the same agent session `keryx shell` runs, with approvals, changes, a browser, pull requests, issues and flows around the chat. Its documentation is in a section of its own: start with [Keryx Desktop](desktop/index.md).

This page keeps older links working. Each subject has moved:

| Subject | Page |
|---|---|
| Install, updates, which `keryx` the app runs | [Install and update](desktop/install.md) |
| Projects, sessions, the menu bar, the Team Hub, the Run menu, shortcuts | [Work in a session](desktop/sessions.md) |
| Approvals, questions, permission modes | [Approvals and questions](desktop/approvals.md) |
| Side panel, terminals, Review changes | [Side panel and changes](desktop/side-panel.md) |
| Built-in browser | [Test in the built-in browser](desktop/browser.md) |
| GitHub accounts, the pull request board | [Pull requests](desktop/pull-requests.md) |
| Reviews, publication, the PR watcher, review rules | [Reviews](desktop/reviews.md) |
| Flows board and issues | [Flows and issues](desktop/flows-and-issues.md) |
| Assistant chat and Telegram | [Assistant and Telegram](desktop/assistant-and-telegram.md) |
| Dictation and reading aloud | [Voice](desktop/voice.md) |
| Appearance, model routing, accounts | [Settings](desktop/settings.md) |
| Files and logs, problems | [Troubleshooting](desktop/troubleshooting.md) |
| Building the app, tagging a release | [Develop the app](desktop/develop.md) |

## Install

```bash
npm i -g @mrciphersmith/keryx@latest
keryx app install --relaunch
```

See [Install and update](desktop/install.md) for the `.dmg`, updates and removal.

## Permission modes

See [Permission modes](desktop/approvals.md#permission-modes).

## Run a review from a card

See [Run a review from a card](desktop/reviews.md#run-a-review-from-a-card).

## Keep your review of a PR current

See [Keep your review current](desktop/reviews.md#keep-your-review-current).
