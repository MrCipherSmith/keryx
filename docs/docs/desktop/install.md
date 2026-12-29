# Install and update Keryx Desktop

How to install the app, keep it and the `keryx` command current, choose which `keryx` it runs, and remove it. You need macOS 12 or newer (the release runs on Apple silicon and Intel) and Node.js with npm.

## With the keryx CLI

This is the recommended way.

```bash
npm i -g @mrciphersmith/keryx@latest
keryx app install --relaunch
```

1. The first command installs or updates the keryx CLI the app runs.
2. The second downloads the newest app release, installs
   `/Applications/Keryx.app` and opens it (drop `--relaunch` to open it
   yourself).
3. In the app, open a project folder; sign in to a model provider with
   `/connect` if you have not run `keryx auth login` before.

To update later: `npm i -g @mrciphersmith/keryx@latest` for the agent, then
`keryx app update` (or **Update and relaunch** in the app's banner) for the
app. Releases are listed at
<https://github.com/MrCipherSmith/keryx/releases> under `desktop-v*` tags.

`keryx app install` checks the download against the release's `SHA256SUMS` before it installs. Use `--dir <folder>` for another place than `/Applications`. A file the CLI downloads is not quarantined, so the ad-hoc signed app opens without the `xattr` step below. `keryx app status` shows what is installed and what is released, and whether the pair fits. The [CLI reference](../cli-reference.md#app) has every flag.

## From a downloaded dmg

1. Open `Keryx_<version>_universal.dmg` from the [releases](https://github.com/MrCipherSmith/keryx/releases) (tags that begin with `desktop-v`) and drag **Keryx** to **Applications**.
2. The app is ad-hoc signed, not signed with a Developer ID, so macOS refuses to open a downloaded copy ("Keryx is damaged" or "cannot be verified"). Remove the quarantine flag once:

    ```bash
    xattr -dr com.apple.quarantine /Applications/Keryx.app
    ```

3. Start it from Applications or Spotlight.

To build the app yourself, see [Develop the app](develop.md).

## Update

The app and the `keryx` command are two things with two updates:

| What | How to update |
|---|---|
| The agent (`keryx`) | `npm i -g @mrciphersmith/keryx@latest` |
| The app | **Update and relaunch** in the app's card, **Update and Relaunch Keryx** in the menu bar icon's menu, or `keryx app update` |

The app looks for a newer release a few seconds after it starts and every 6 hours while it is open. A card in the bottom left corner then offers **Update and relaunch**:

- For a newer release, **Skip this version** hides the card until the next one.
- When the `keryx` you run needs a newer app than this one, the card comes back on every start until you update.

The app stays open until the download is verified, and a failure up to that point is shown in the card. Then the app quits, the new version takes its place and opens. If your account cannot write to `/Applications`, macOS asks for your password. If the update fails later, the old app is kept and opened again; the details are in `~/Library/Logs/dev.keryx.desktop/app-update.log`.

No card appears offline or in a development build.

## Which keryx the app runs

**Settings → Desktop → Which keryx to run** has four choices. A change applies to windows opened or restarted from then on.

| Choice | What runs |
|---|---|
| **Automatic** (default) | The `keryx` on your login shell's `PATH`, so an npm update reaches the app without a new app. When there is none, the keryx inside the app |
| **Bundled keryx** | The keryx inside the app. It always fits the app and changes only with it |
| **keryx on PATH** | Only the `keryx` your login shell finds |
| **Custom executable** | A binary or a wrapper script you choose, such as a development build |

With a `keryx` that is too old for the app, the start fails with a "This keryx is too old for the app" dialog instead of starting without a word. Update `keryx` with npm, or choose **Bundled keryx**.

The app reads your login shell's environment once, when it starts. `PATH` and the API keys you export in `~/.zshrc` therefore reach `keryx` also when you open the app from Finder; after a change in that file, quit and open the app. Sign-ins from `keryx auth login <provider>` are shared with the command line.

## Remove the app

Quit the app, delete `/Applications/Keryx.app`, and optionally
the `dev.keryx.desktop` folders in `~/Library/Application Support`,
`~/Library/Caches`, `~/Library/WebKit` and `~/Library/Logs` (window settings
and the web view's storage). Sessions belong to keryx, not the app, and stay.
