# Keryx Desktop

A macOS Tauri v2 app (`dev.keryx.desktop`) that talks to `keryx acp --profile shell`.
Rust core in `src-tauri/`, React 18 + Vite + TypeScript in `src/`. Contract:
`docs/requirements/keryx-desktop-client/specification.md`.
See [Keryx for macOS](../../docs/docs/desktop-app.md) for installation and the
[Desktop Metaproject guide](../../docs/docs/guides/desktop-metaproject.md) for
setup, search, graph filters and wiki navigation.

For Telegram, see the [illustrated setup guide](../../docs/docs/guides/desktop-telegram.md)
and [module reference](../../docs/docs/desktop-telegram-module.md).

Toolchain: Rust (rustup), Bun. The app is not part of the root workspace
(same as `apps/hub-web`): it has its own `package.json` and `bun.lock`.

## Open a project over SSH

In the macOS app, select **+** in the project rail, choose SSH, enter a host alias from your OpenSSH configuration, and connect. Browse the host and select the checkout. A small terminal badge identifies that project wherever it appears in the rail.

The project opens in the same workspace as a local folder. Sessions use the host’s Keryx installation. Flows, Reviews, Pull requests, Issues, Metaproject, the terminal and file panels use the selected remote checkout. GitHub views use the account configured on that host. A second checkout of the same repository can have different sessions, flows, reviews and uncommitted changes.

The connection requires a known host key. If public-key authentication fails, choose **Unlock SSH key…**. When OpenSSH requests the key’s passphrase, enter it in the macOS dialog. Desktop retries the folder request using the local SSH agent selected for that host. It honors per-signature confirmation and shorter cache lifetimes, with a maximum of one hour. If the host disables its agent, Desktop explains how to enable it. For hosts using `AddKeysToAgent ask`, approve the named key in the macOS dialog before entering its passphrase.

Install Python 3 on the remote SSH PATH and Keryx on the remote login shell’s PATH. The file and flow readers use Node.js. GitHub integration uses Git and an authenticated GitHub CLI on the host. Desktop appearance is a preference of the macOS app.

## Dictate a message and hear the reply (prototype)

Voice runs through [Kesha Voice Kit](https://github.com/drakulavich/kesha-voice-kit), on this Mac, with nothing sent anywhere. Keryx does not bundle or download it: the two buttons appear in the composer only when `kesha` is on your login shell's PATH.

The easiest way to set it up is **Settings → Integrations → Voice**: it shows what is installed, installs each missing part with one button, updates Kesha when npm has a newer release, and sets the voices, the speed and the dictation pause. The commands below do the same from a terminal.

```bash
bun add -g kesha-cli
kesha install --tts en ru
```

```bash
kesha install --vad
```

`kesha install` downloads the speech models; leave out `--tts …` if you only want dictation. `--vad` adds the small model that hears a pause: with it a dictation writes each phrase down as you go. `kesha install --gigaam` adds GigaAM, the better model for Russian voice notes (Kesha 2.11 or later, macOS 15 or later). Restart Keryx afterwards.

- **Microphone button** (Apple Silicon only): press it and speak. A line under the text says what the recording is doing: preparing, listening (with a clock), or writing down what you said. Kesha gives no text while you speak, so each phrase is added to the end of the draft at the pause that ends it; while a phrase is being written down nothing is heard, so wait for "Listening" before the next one. Press the button again to finish; you send the message yourself. Without the VAD model the whole dictation is one recording and its text appears when you finish. The first recording after an install takes about 20 seconds to start while the models are prepared. macOS asks for microphone access the first time.
- **Speaker button** (macOS): turning it on reads the last reply at once, and from then on the closing message of each finished turn. A reply with at least 200 characters of prose is not read word for word: the session's own model first retells it in two to eight spoken sentences, without code, paths or links, and that recap is what you hear. This is one extra model request per spoken reply, on the model and account the session uses; its tokens are added to the session's total. A shorter reply, or one that is mostly code, is read as written, without its code blocks, tables and link addresses, and so is any reply whose recap could not be made. While a reply is being read or its recap prepared, the button stops it. Starting a dictation stops it too. With the button off, each finished turn has its own button under it that reads that turn's recap.

Failures are shown as kesha reports them, for example a missing model with the `kesha install` command that adds it.

## Dev loop

```sh
bun install --frozen-lockfile  # from the repository root, for the CLI and its bundled parser
cd apps/desktop
bun install
bun run tauri dev        # starts vite on :1420 and the native window
```

`bundle.externalBin` is `binaries/keryx`, so `cargo build` and `tauri dev`
need `src-tauri/binaries/keryx-<target-triple>` to exist (for this machine:
`keryx-aarch64-apple-darwin`). `scripts/desktop/build-sidecar.sh` produces the
real one; for a quick loop, make it a wrapper (nothing in `binaries/` except the
README is committed):

```sh
printf '#!/bin/sh\nexec bun run /path/to/keryx/src/cli.ts "$@"\n' \
  > src-tauri/binaries/keryx-aarch64-apple-darwin
chmod +x src-tauri/binaries/keryx-aarch64-apple-darwin
```

## UI kit and design system

[DESIGN.md](DESIGN.md) is the design system: the tokens, the shared components and the rules for using them. To see every kit component in every state, in both themes, with the app's real stylesheets:

```sh
bun run dev:kit
```

It serves the gallery at `http://127.0.0.1:1430` (`?theme=dark` for the dark theme). Look at a change to a token or a kit component there first.

## Browser dev mode (no Tauri)

To iterate on the web view in a plain browser:

```sh
cd apps/desktop
bun install
bun run dev:browser      # dev bridge on ws://127.0.0.1:1421 + Vite on http://localhost:1420
```

Open http://localhost:1420. The welcome screen lists this repository as a
recent project (override with `KERYX_DEV_PROJECT=/path`); "Open Folder…" asks
for a path in-app, since a browser has no folder picker.

`dev/bridge.ts` is a Bun stand-in for chat, temporary attachments, settings,
Git status and flows. Native browser panels and multi-window commands are
Tauri-only. The bridge implements the corresponding chat and flow commands
and events (`acp://message`, `acp://exit`, `flows://changed`, polled every
2 s), answers `fs/read_text_file` itself inside the project folder, and
spawns keryx as:

```sh
$KERYX_DEV_CMD acp --profile shell     # default: bun --no-env-file --config=/dev/null <repo>/src/cli.ts
```

The assistant chat (`assistant_acp_*`, `assistant://*` events) is one
`$KERYX_DEV_CMD acp --profile assistant` for the whole bridge, in
`~/.keryx/assistant`, driven by the tab that last opened it; the native app
runs the bundled keryx instead. `assistant_settings` runs the same fixed
`keryx assistant` verbs as the Rust core (token and rights on stdin).
`assistant_send_to_project` reaches only a project already open in another
tab: the bridge cannot open windows.

Settings are kept in `~/.keryx-desktop-dev/settings.json`. The bridge listens
on loopback and checks the Vite browser origin (not authentication against
other local processes). The web view picks its host at
runtime: Tauri when `window.__TAURI_INTERNALS__` exists, else (only in a Vite
dev build) the bridge. Production builds do not contain the bridge client;
`bun run build && grep -r 1421 dist` finds nothing.

`bun run dev:bridge` runs the bridge alone (for example next to `bun run dev`).

## Chat smoke test

1. Open a project and paste a screenshot into the message box with `⌘V`.
   Check that a thumbnail appears and can be removed before sending.
2. Paste it again and send it, with or without a caption. Check that the
   thumbnail appears in the transcript. The agent receives a local file path,
   not a native image input for the model. Attachments are stored unencrypted
   in a private temporary folder. Sent previews are project-scoped and files
   are retained until the app or dev bridge exits normally; after a crash,
   files may remain in the system temporary folder. At quota, new saves are
   refused rather than deleting files already sent. Remove drafts to free
   space, or restart the app or bridge to clear the store.
3. Under a sent text message, use **Copy message** and paste the result into a
   text editor. Use **Edit and resend** to open the editor, change the text, and
   choose **Send as new message**. The original message stays in the transcript.

## Pointing the app at a development keryx

Settings has three sources: bundled, `PATH`, custom. For a dev build choose
**Custom path** and select a wrapper script, for example:

```sh
#!/bin/sh
exec bun run /path/to/keryx-worktree/src/cli.ts "$@"
```

The app runs `<keryx> acp --profile shell` with the project folder as cwd. A
keryx that rejects `--profile` is retried without it and the window shows
"this keryx has no shell profile". The minimum supported keryx is
`MIN_KERYX_VERSION` in `src-tauri/src/version.rs`.

How the binary is found at runtime: `bundled` looks for `keryx` next to the
main executable (`Keryx.app/Contents/MacOS/keryx`; Tauri strips the target
triple when bundling), falling back to `keryx` on the login-shell `PATH`.

Environment: the app captures your login-shell environment once at startup
(`$SHELL -ilc 'env -0'`, 5 s timeout) so `PATH` and provider API keys from your
shell rc files reach keryx even when the app is launched from Finder.

Logs: keryx stderr goes to `<app log dir>/keryx-acp-<window>.log`
(`~/Library/Logs/dev.keryx.desktop/`).

## Checks

```sh
bun run build                         # tsc --noEmit && vite build
cd src-tauri && cargo test            # framing, locator, fs confinement, versions, settings
cd src-tauri && cargo build
```

Live smoke against a real keryx (ignored by default):

```sh
cd src-tauri
KERYX_BIN=/path/to/keryx-wrapper cargo test --test live_smoke -- --ignored --nocapture
```

## Build

The release bundle is built from the repo root with `bun run desktop:build`
(sidecar first, then `tauri build`), or by the `desktop-release.yml` workflow.
