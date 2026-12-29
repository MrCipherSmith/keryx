# Keryx for macOS (desktop app)

Keryx for macOS is a native window for the same agent session `keryx shell`
runs. It starts `keryx acp --profile shell` in the project folder you open and
draws the conversation, tool calls, approvals, the plan and token usage. The
agent, its policy, sandbox and session store stay inside keryx: the app is a
client.

Status: **preview.** Ad-hoc signed, not notarized. Updates come
through the keryx CLI (`keryx app update`, or the app's update banner), not a
built-in updater. The app runs the shell's slash commands, subagents and
background tasks; anything it does not draw yet still works in `keryx shell`.
The design and its acceptance criteria are in
`docs/requirements/keryx-desktop-client/`.

## Find an active session

Click the Keryx icon in the macOS menu bar to see active sessions across open
local and SSH projects. The number beside the icon counts active sessions.
A `?` means a session has a question for you. An `!` means a session needs
permission to continue. For example, `2?!` means two active sessions with
both kinds of input pending, possibly in the same session. Each symbol clears
when the last request of that kind is answered, declined or cancelled.

Sessions waiting for your input appear first, grouped by what they need, followed by working sessions
and sessions with background tasks. Choose a session to open it in its project
window.

Standalone `keryx shell` sessions and local `keryx serve` turns also appear
when they need a decision. Run the updated CLI and Desktop under the same
macOS account. Choose a **Shell** row to go to its terminal pane when the host
supports it (Herdr, iTerm2 or Orca). For other hosts and **Serve** rows,
Desktop opens the pending request in its own window. Select an answer and
press **Send answer**. When the shell asks for an optional reason, the same
window shows a text field. Choose **Send reason** to record your explanation
or **Skip** to finish without one. If you close the window while the reason is
pending, selecting the session in the macOS menu reopens the reason in Desktop.
Requests whose full details can only be reviewed in the shell direct you there.

While Desktop is running, **Quit Keryx** is available even with no active
sessions. Quitting removes the icon. When the release check finds a newer
Desktop version, **Update and Relaunch Keryx** appears in the same menu.

## Use Desktop from Telegram

**Settings → Integrations → Telegram** starts
the local service and connects a bot. Share individual sessions from the
**Telegram session** button in their header. See the
[illustrated setup guide](guides/desktop-telegram.md) and
[Desktop Telegram module](desktop-telegram-module.md).

## Share a session with Team Hub

A switch in the session header shares the session live with your self-hosted
Team Hub. It is off by default and sends `/remote-control hub on` or `off`.
The header shows one of four states: **off**, **connecting**, **shared** or
**connection lost**. A lost connection never blocks a turn, and the share
reconnects by itself. Sharing ends when the session is released or the app
stops its agent. The Hub can end it too (machine unenrolled, access removed, or
the lease taken by another process): the switch then returns to Off and must be
turned on again. A message sent from the Team Hub is marked **Via Team Hub**
while its turn is live; the mark is not kept after a reload. It always runs with
approvals required, whatever permission mode the session is in. The switch is
not shown for a conversation that runs on a remote host. The folder must be one
enrolled working copy. See
[Share a Desktop session](guides/team-hub-remote-sessions.md#share-a-desktop-session)
for what the Hub can do and the limits.

## Configure model routing

In **Sessions**, run `/routing` to open the model routing dialog. Use **Add
model** to choose a connected provider and a model for **Strong**, **Middle**,
or **Light**. Each tier can contain multiple models, listed in preference
order. Turn on **Use model tiers for tasks without an explicit routing rule**
to apply the pools. Turn it off to keep the lists for later. Save to
apply your defaults across projects. Approved project
settings take precedence. An empty tier uses the session model unless the
project has its own routing settings for that operation. Use `/routing status`
to inspect project routing and review any pending approval.

Subagents use the requested tier and default to Middle. Review orchestrator
launches use the saved tier lists when the run does not supply its own
models. The coordinator still follows the selected session model or a
trusted project override. Existing personal model assignments are offered
in the dialog as starting values when no class is configured. Existing personal
routing overrides keep their priority unless you select **Replace previous
personal routing overrides with these tiers** when saving.
The review plan lists the selected tier, dispatch model when known, and the
selection reason for each reviewer assignment. This is the planned dispatch
target; it does not claim a runtime fallback model was used. Older saved
packages may not include those per-assignment details.
If an earlier Keryx release activated your routing settings for this project
only, the dialog shows the migration command. Global saving becomes available
after you explicitly adopt or replace those settings.

You can connect several accounts of one provider type, for example two ChatGPT
subscriptions or two DeepSeek keys. In the provider list, use **Add another
account**, give it a name, and pick the account from the Composer's provider
chip. Each account has **Rename**, **Reconnect** and **Disconnect**. The first
account of a type keeps its plain id, so existing routing keeps working. An
account added later is `<type>-<n>`. The same accounts are managed with
`keryx providers add|rename` and `keryx auth login --new`; see the
[CLI reference](cli-reference.md).

## Set up GitHub for a project

1. Open **Settings → Integrations**, then select **Connect account** under
   **GitHub**. Follow the GitHub sign-in prompt. Repeat for each account you
   want to use. **Refresh accounts** reloads the list from GitHub CLI.
2. Open a project with a GitHub.com remote. Choose an account with access to
   its repository when prompted. You can change the selection or disconnect
   in **Project Settings** from the project menu.
3. In **Sessions**, the main header displays the project account as
   **GitHub · @login**. Select it to open **Project Settings**. The
   **Session** button on the strip at the window's right edge opens the side
   panel with subagents and background tasks. The badge on the button shows
   how many are running.

The selection is local to the project and shared by its Git worktrees. Use
different accounts for different projects without switching the active
GitHub CLI account. Review and the PR watcher use the project selection.
On a project with no saved selection, Review can still use the active
`gh` account. Choosing **Disconnect from project** turns off that fallback.
A GitHub login does not change the model provider or Git commit author.

If Desktop reports that the selected CLI does not support GitHub accounts,
choose **Settings → Desktop → Bundled keryx**, then retry.

## Find a pull request

Select a project in the left sidebar. Its navigation is **Sessions**, **Flows**,
**Reviews** and **Metaproject**; switching sections preserves the session draft.
Under the section tabs, one line says what waits for you, for example "2 reviews
wait for you · 1 flow is blocked · 1 session asks you". Select a part to open
its filtered view: the reviews that wait for you in Reviews (the **Needs you**
toggle), the blocked flows or the flows waiting for your next step on the Flows
board (the **Needs you** filter), or the next waiting session. A part whose data
is still loading or could not be read, including a failed Reviews refresh, is
left out instead of showing 0 or a stale count, and the line is hidden when
nothing waits.
**Settings** at the bottom of the sidebar opens app-wide preferences. While the
project's GitHub account is connected, the **GitHub** button on the side-panel
rail (the last group) opens compact pull request and issue lists in the panel:
waiting on you, yours, others for pull requests, and assigned to you / others
for issues, with the shown session's item pinned on top. **Open PR board** or **Open Issues board** opens the
full board over the window. The command palette offers Open pull requests, Open
issues, Open pull request board and Open issue board while GitHub is connected.
The board starts with all open pull requests, including drafts and contributions
from forks. When the project has several GitHub.com remotes, select the base
repository whose pull requests you want to see.

Search by number or title and combine author, assignee, requested reviewer
(person or team), review decision, PR state and CI. For example, select your
team under requested reviewers and **CI passed** to find PRs ready for your
team to inspect. Board and list use the same filters. Use the state filter
to include merged or closed PRs.

Open a card to read discussion, submitted reviews, inline replies and checks
for its head commit. Follow a link to continue the conversation on GitHub.
Use **Refresh** to read the latest data. The view identifies partial results
and shows the time of the last successful read when an update fails.

Moving an issue on the Issues board shows **Undo** for 10 seconds; it moves the
issue back. The time pauses while the pointer or the focus is on the message, and runs again
only when neither is. **Alt+Shift+T** moves the focus to the newest message's
button (Undo, when it has one). An
Undo pressed while another move is running waits for it. A newer move replaces
the Undo of the older one.

The columns of the pull request board follow the GitHub state of the pull request only. Keryx
work is shown on each card, list row and PR panel in a work row:

- **Flow.** **Flow #N · stage** opens the Flow linked to the pull request.
  When several are linked, an open one is shown before a done one, and a closed
  one last. A closed Flow is never picked for work: a new session of the pull
  request is not linked to it, and a review does not preselect it.
  Without one, the slot reads **Create Flow**: it opens the PR's session with
  an unsent prompt to create a Flow for this pull request. When a new Flow
  package appears within 15 minutes, the work row asks **Link Flow #N** or
  **Dismiss**; only **Link** records the Flow on the session.
- **Session.** **Session** or **N sessions** opens the session bound to the
  pull request. Without one, the slot reads **Open in session**, which binds a
  new session to the pull request and names it after it.
- **Review.** Once the pull request has a Review, the row links to it with its
  round and how far the pull request has moved past the reviewed commit.

Start a PR review in a project chat by naming the PR number or URL. The launch
dialog shows the title, changed file count and line totals. After you apply the
settings, the review appears on the **Reviews** board. Open its card to return
to the same conversation and ask a follow-up while reviewers work. **Details**
opens the attempt history and publication controls. Older attempts without a
linked conversation open their saved details.

### Run a review from a card

Open a PR and choose **Start review** to review the base and head commits recorded when
the card was fetched. **Review orchestrator** is on by default. Turn it off to run
one source reviewer with single-reviewer coverage. Once a PR has a Review, its panel offers **Open in Reviews**: the
review card opens the conversation created at launch. Its activity shows the
revision, changed files, checks, reasons for the plan and current stage. The
initial round compares the PR head with its merge base. A later pass or a later
round uses the comparison range recorded for it. You can return to the card later, cancel an
active review or retry an interrupted one. Windows and worktrees share an active
run when the verified GitHub account, PR, and base and head commits match.
The default time limit is 1,200 minutes for an automatic orchestrated review, 400 minutes for a manual orchestrated review and 30 minutes for a single reviewer. Set a shorter time or token budget in the launch form. Scheduled reviews keep the time and token budget of their rule.

The review uses committed controls from the GitHub repository's default branch. The installed review skills supply defaults when the selected branch has no review controls. The PR's base and head still determine the code comparison.

During a run, the wave badge and progress line show how many reviewer assignments have finished. Before the plan is available, the indicator shows that the run is active. Open a reviewer to see its status, model when available and recorded activity. The session includes wave, timing and token usage. Older runs show the evidence saved with their review package.

Open a past run to inspect its coverage, findings and formatted report. **Token usage**
shows input, output and total tokens for the orchestrator, each reviewer and
the whole run. Providers can also report cache tokens and cost. A cost calculated
from configured rates appears under **Estimated cost**. Partial totals
cover only the available measurements. A dash means the value was unreported. After the PR
changes, its earlier report remains attached to the revision it covered.
The GitHub review decision still comes from GitHub. A manual Keryx review
records its result locally.

### Publish a review to GitHub

A finished review awaiting a publication decision has an orange **Action required**
tag. Open **Review publication** to preview and publish the review or choose
**Skip publication** to keep it local. The dialog shows the project GitHub account and a
formatted preview of the general comment and a separate preview of each inline
comment with its file and line. Choose whether to include inline
comments and findings in the general comment. GitHub reviews are written in
English using the Keryx template and the applicable project overlay. Desktop
supports an imported orchestration skill with a `templates/report-overlay.md`
file, such as Vantage Review. It also supports a project wrapper in
`.metaproject/review-publish-template.md` with one `{{review}}` placeholder.

Enable **Publish to GitHub automatically** in **Run review** to post one
review comment after full coverage. If the project overlay requires approval,
the review waits for you to confirm its final draft.

The review suggests a verdict based on its findings and coverage. You can
change it or choose **Use recommendation** to keep updating the verdict as the
findings change. In the code the pull request changed:

- a blocker or major finding suggests **Request changes**;
- an open minor finding suggests **Comment only**, and the review says how to
  close it;
- once each minor is fixed, declined with a reason, or deferred to a debt issue,
  a complete review suggests an approval.

**Approve with suggestions** sends a GitHub approval with the
selected review text. An incomplete review can be sent as a comment or request
changes. When the report gives you options for a finding, select the answer you
want to include with that finding. Other questions let you keep or dismiss the
finding and highlight the recommended action.

The draft can also carry notes that keryx adds itself:

- **Shortened to fit GitHub's review size limit.** A body over 60,000 characters
  is shortened step by step until it fits. First, minor, pre-existing and scope
  findings keep only their claim. Then blocker and major findings drop their
  evidence but keep impact and fix. Last, minor findings are counted, not listed.
  The full text stays in the review package. A body you edited is never
  shortened: if it is too long, submitting is refused until you cut it.
- **Not verified.** The pass over dependent files raised blocker or major
  findings that the round did not check. The note names their files and lines.
- **Accepted by Auto mode, no person confirmed it.** What Auto mode accepted for
  you in this review; see [Permission modes](guides/permission-modes.md).

If the draft is refused because it is not in English, the message quotes the
first line that is not. Translate that line, or put a quotation in backticks.

**Save locally** preserves the draft and its selected answers for the next time
you open this review.
Choose **Submit review** and confirm in the Desktop prompt to write to GitHub.
Keryx rechecks the GitHub account,
repository, and reviewed revision before submitting. A published review is also
recorded in the pull request's `review.json`, once per round and head.

A round is one answer to the author. Until it is published or skipped, a new
head is a new **pass** of the same round: the round number, the Review and the
finding ids stay. If new commits arrived after the last pass, the dialog offers,
in this order:

1. **Catch up round to** the new commit (the primary action): a new pass of the
   same round. It reviews the delta from the previous pass, or the whole range
   with the round's findings in context if history was rewritten.
2. **Publish as is for** the reviewed commit, when the new commits sit on top of
   it: a comment only, without inline comments, whose first line says which
   commit was reviewed and that the PR has moved on.
3. **Save locally** or **Skip publication**.

Publication sends the result of the round's last pass, and your answers to
findings carry over between passes by finding id. An earlier pass cannot be
published once a later one exists. A move of the base branch alone (same head)
is not a move: publish as usual. If more commits arrive before you submit,
refresh the preview. A merged PR takes a comment only, without inline comments
when it was merged at another commit than the reviewed one. If the PR was closed
without merging, you can still save the draft locally. If a newer round of the
same review exists, publish from the newer round once it finishes, or, if that
round ended without a result, save this draft locally. A review package imported
as **Existing review** never counts as a newer round.

Publishing or **Skip publication** closes the round: no further pass opens in
it. A **new round** opens only after that and after the author answers, with a
new head or a new review request for your account. A comment in the discussion
is not an answer. The new round is a delta from the published head.

A pass or a new round takes the round's launch settings, except automatic
publication, which you decide again.

### Follow Reviews and their rounds

Open **Reviews** (**⌘3**) to see one Review per pull request. Every run on
that pull request belongs to the same Review: the first review, each catch-up
pass and each new round, including scheduled ones. A round keeps its passes,
one per head it reviewed, and their attempts, such as a retry after an
interruption. Reviews started from Desktop, by a
review rule, or by an agent session with `keryx review complete` or
`keryx review publish` all appear here; the panel names the source as
**Manual**, **Scheduled**, **Existing review** or **Session**. A review a
session finished can be published from Desktop, and a review published by
one path is refused by the other, so the same review is never posted twice.

The board groups Reviews in **Running**, **Waiting on you**, **Behind**,
**Published** and **Closed**. **Behind** means new commits were pushed after
the reviewed commit; the card shows how many, or that the history was
rewritten. The list shows the same Reviews with their state, freshness,
latest findings and total tokens. Filter by state or freshness (**Current**,
**Behind**, **Unknown** when the PR head could not be read). Reviews of closed
pull requests and archived reviews are hidden until you select **Show
closed**. The panel lists the rounds newest first, each with its passes
(**Round N · pass M**), and the report, findings and publication of the
selected round. Above them it offers the next step for the current head:

| Next step | When |
|---|---|
| **Catch up round** | The round is not published and the head moved past its last pass. |
| **Publish** | The round reviews the current head and waits for your publication decision. |
| **Awaiting author** (no action) | The round was published or skipped and the head has not moved. |
| **New round** | The author pushed after publication or the skip. |

The panel does not see a review re-request on an unchanged head, so it shows
**New round** only for a new head. A PR card whose review is behind shows
**Review · round N · behind**.

In a session, the review card follows the round, not one attempt. When the PR
moves past the last pass it offers **Catch up to** the new commit, which sends a
continuation turn in the same session; after publication and a new head it
offers **New round**. If the session is busy or archived, the pass runs in the
background with the same settings.

The command line reads the same Reviews: `keryx review reviews --json` lists
them, `keryx review catch-up` adds a pass to an unpublished round, and
`keryx review advance --json` opens a new round, as
[CLI reference](cli-reference.md) describes.

### When the pull request moves during a review

A pass reviews the commit it started on and is never interrupted on its own
when new commits arrive; its result stays true for that commit. Before
publication the Review then shows as **Behind** and offers **Catch up round**.
After publication a new head is the author's answer and offers **New round**.
A move of the base branch alone does neither.

Each Review stores an `on_head_move` choice that governs passes: `ask` (the
default for a manual review), `follow` (queue the pass after the current one
finishes, and a new round once the author answers a published one) or `ignore`
(queue nothing; the Review stays behind). **Follow review** on the PR card
counts as `follow`. The review-orchestrator skill reads the choice in its
**Head moved** procedure: with `ask` it offers **Catch up after this pass
finishes** or **Stop and catch up now**. Desktop has no other control to change
the value yet, and a pass Desktop runs keeps its range; catch up from the
session card, the panel or the publication dialog.

### Fix findings

On your own open pull request, a Review whose reviewed round has blocker,
major or minor findings offers **Fix findings** in its panel, unless a round
is still running or the Review is closed or archived. It opens the PR's
session with an unsent prompt that names the reviewed round and commits, the
number of open blocker, major and minor findings, and the command that reads
them. Info findings are left out. Read and edit the prompt, then send it.

- Without a linked Flow, or when every linked Flow is closed, the prompt asks the agent to create a fix Flow, and
  the work row then offers **Link Flow #N**, as with **Create Flow**.
- With a linked Flow that is not closed, the prompt asks for a fix round in that Flow, and no
  new Flow is linked.

### Watch PRs while Desktop is closed

From **Review**, open **PR watcher**, choose a polling interval and select **Enable watcher**. The default is five minutes. The first successful poll records which PRs are open, their revisions, requested reviewers and CI. The history shows the 50 latest changes with the time Keryx observed them.

Connect your account in **Settings → Integrations** so the background process can read the repository after your shell exits. macOS runs the schedule while you are logged in and the Mac is awake. You can quit Keryx Desktop. If the timer needs repair after an upgrade or a local tool moves, open **PR watcher** and select **Restore timer**. After sleep or a failed poll, the watcher compares the next complete result with the last successful one. Open **PR watcher** to check the timer, last attempt and last success, or select **Pause watcher**. **Resume watcher** starts with a fresh baseline so changes that occurred during an explicit pause do not appear as new events.

Keeping the same GitHub account preserves an existing schedule. Changing
accounts or disconnecting pauses the previous watcher and clears its pending
automatic reviews. Enable the watcher under the new account when ready.

### Set up automatic PR reviews

Open **Reviews → Review rules → New rule** and choose **Review requested or re-requested** or **New head commit**. You can restrict a rule to a PR author, assignee or requested reviewer. For a team, enter its GitHub slug, such as `my-org/frontend`. **Wait for passing CI** holds the request until checks pass on the current revision. Read the preview and set a time limit. Leave **Token limit (optional)** blank for unlimited tokens, or enter a positive whole number to cap each review. Save the rule.

Enable **PR watcher** to run the rules on its local schedule. Use a Keryx model provider signed in for noninteractive use by the local CLI. The timer can use stored credentials after Desktop exits. Credentials available only in an interactive terminal are outside its environment. The next complete poll establishes a baseline when you enable or edit a rule. Changes already present at that poll are skipped. A temporary connection error leaves pending work in place until the watcher can verify the repository again.

On a PR card, open **Automation**, select a mode and choose **Save mode**.

| Mode | What happens |
|---|---|
| Use project rules | Apply enabled rules that match this PR. This is the default. |
| Auto · rule name | Use just this rule. Its trigger, reviewer and CI conditions still apply. |
| Manual only | Skip scheduled reviews for this PR. You can start a review from the card at any time. |

The Automation tab of the PR panel shows why a rule is waiting, started or skipped. In the Review's panel in the **Reviews** tab, a scheduled attempt records the rule and revision alongside its report. Matching triggers can share an attempt with another rule or with a manual start. The rule or manual action that starts an attempt sets its time and token limits. Later matches keep those limits. Keryx uses the token usage reported by the provider to decide when to stop. The watcher reserves up to four scheduled workers per local Keryx data directory and rechecks eligible rules on its next poll when all four are occupied.

### Keep your review of a PR current

On the card of an open PR you review (not one you wrote), **Follow review** keeps your Keryx review of it up to date; the button then reads **Following review**. It runs through the **PR watcher**, so enable that first. On each poll, once no attempt of the review is queued, running or being cancelled, a followed PR gets one of two things. An unpublished round whose head moved gets a pass of the same round. A published or skipped round gets a new round after the author answers with a new head or a new review request. A move of the base alone queues nothing. Each head gets one attempt per round, and the watcher starts at most three per poll. Neither a pass nor a new round publishes: publish from the review as before.

Follow keeps an existing review current; it does not start one, so a PR you have not reviewed with Keryx yet is left alone. Following a PR you have no subscription for subscribes it to every topic. Turning following off keeps the topics, and unsubscribing turns following off. When a pass or round cannot start for a temporary reason (`unavailable`), the next poll tries again; any other refusal waits for the next head commit. Each attempt is recorded in the PR's activity.

## Install

Requirements: macOS 12 or newer (the release is a universal build for Apple
silicon and Intel) and Node.js with npm for the keryx CLI. Keep keryx and the
app on matching releases: Keryx 0.2.0 needs keryx 0.4.37 or newer, and
`keryx app status` says whether the installed pair fits.

### With the keryx CLI (recommended)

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

To remove the app: quit it, delete `/Applications/Keryx.app`, and optionally
the `dev.keryx.desktop` folders in `~/Library/Application Support`,
`~/Library/Caches`, `~/Library/WebKit` and `~/Library/Logs` (window settings
and the web view's storage). Sessions belong to keryx, not the app, and stay.

`keryx app install` downloads the newest `desktop-v*` release from GitHub,
checks its SHA-256 against the release's `SHA256SUMS`, and installs
`/Applications/Keryx.app` (`--dir <folder>` for another place). A file the CLI
downloads is not quarantined, so the ad-hoc signed app opens without the
`xattr` step below. `keryx app status` shows what is installed and what is
released; `keryx app update` installs a newer release when there is one. The
[CLI reference](./cli-reference.md#app) has every flag.

### From a downloaded `.dmg`

1. Open `Keryx_<version>_universal.dmg` (from a release) or the
   `_aarch64.dmg` you built, and drag **Keryx** to **Applications**.
2. Start it from Applications or Spotlight.

The app is ad-hoc signed, not signed with a Developer ID. A `.dmg` you built
on the same Mac opens normally. One downloaded from the internet is
quarantined, and macOS refuses to open it ("Keryx is damaged" or "cannot be
verified"). Remove the quarantine flag once after copying it to Applications:

```bash
xattr -dr com.apple.quarantine /Applications/Keryx.app
```

### Build it yourself

Needs Bun, Rust (`rustup`, stable) and the Xcode command-line tools.

```bash
git clone https://github.com/MrCipherSmith/keryx.git && cd keryx
bun install
bun run desktop:build
```

`keryx app build` does the same from anywhere inside the checkout and refuses
outside one.

`desktop:build` compiles keryx into a single binary, puts it inside the app
and runs `tauri build`. The results:

- `apps/desktop/src-tauri/target/release/bundle/macos/Keryx.app`
- `apps/desktop/src-tauri/target/release/bundle/dmg/Keryx_<version>_aarch64.dmg`

Releases tagged `desktop-v*` are built by `.github/workflows/desktop-release.yml`
into a universal `.dmg`, the `Keryx_<version>_universal.app.tar.gz` that
`keryx app install` downloads, and `SHA256SUMS` over both; Developer ID
signing and notarization switch on once the `APPLE_*` secrets exist.

#### Tagging a release

Create release tags with the helper, not by hand:

```sh
bun run release:tag 0.7.0                  # CLI tag v0.7.0
bun run release:tag 0.7.0 --desktop 0.5.0  # plus desktop-v0.5.0
bun run release:tag 0.7.0 --push           # also push the tag(s)
```

It tags only the head of `origin/main` (or `--sha <commit>` when that commit is
on main), checks that `package.json` (and `apps/desktop` for `--desktop`) carry
the version, and asks GitHub for the `ci.yml` push run on `main` for that exact
commit. The `typecheck-and-tests` job must have concluded success; a missing,
pending or red run is refused with the run URL. Without `--push` it prints the
`git push origin <tags>` command. A tag push is the only trigger of
`release.yml` (it has no manual dispatch), so a pushed tag cannot be reused:
this gate keeps a tag from going out before the commit's CI is green.

A CLI version also needs the assistant live check: run the five steps in
`docs/release/assistant-live-check.md` against a real bot, group and Desktop,
and fill the `### Live check` block (run by, build, result) in the version's
CHANGELOG section. That section is the GitHub release notes, so the release
records the check. The helper refuses while the block is missing, still holds
its placeholders, says `fail`, or says `skipped` without a reason. A
Desktop-only tag does not need it.

### Which keryx the app runs

**Settings → Desktop → Which keryx to run** has four sources:

| Source | What runs |
|---|---|
| Automatic (default) | The `keryx` on your login-shell `PATH` — the npm install, so `npm i -g @mrciphersmith/keryx` updates the agent without a new app — and the bundled keryx when there is none. |
| Bundled | The keryx built into `Keryx.app/Contents/MacOS/keryx`; it changes only with the app. |
| PATH | Only the `keryx` on your login-shell `PATH`. |
| Custom path | Any executable, for example a wrapper that runs a development checkout. |

An app that stored **Bundled** before the Automatic source existed is moved to
Automatic once, because it saved that default on every change; choosing
Bundled again afterwards sticks.

The app needs a keryx whose `initialize` answer reports the `shell` profile
with live sessions. 0.4.32 is only the protocol floor the app checks; the
released 0.4.32 to 0.4.35 have no shell profile, so they do not qualify. With
a keryx that does not qualify the start fails with a "This keryx is too old
for the app" dialog (update keryx with npm, or use the bundled keryx) instead
of starting silently. The bundled keryx always qualifies.

### Updates

A few seconds after it starts, and every 6 hours while it is open, the app
asks the keryx it runs (`keryx app status --json`) for the newest release and
for the oldest app that keryx works with. A card in the bottom-left corner
then offers **Update and relaunch** when:

- a newer `desktop-v*` release exists (**Skip this version** hides it until
  the next one), or
- the keryx needs a newer app than this one (`minDesktopVersion`); this card
  comes back on every start until the app is updated.

**Update and relaunch** starts `keryx app update --wait-pid <the app> --relaunch`;
the CLI downloads and verifies the release, the app quits, and the CLI swaps
the bundle in place and opens the new app. With a keryx that reports
`updateProtocol` 2 (`keryx app status --json`) the app stays open until the
download is verified, and a failure up to that point is shown in the card
instead of a relaunch. If your account cannot write the app's folder
(`/Applications` outside the admin group), the CLI asks for your password in a
dialog and installs through `sudo`; an older app gets the same dialog after it
has quit. If the update fails the old app is kept and reopened; the CLI's
output is in `~/Library/Logs/dev.keryx.desktop/app-update.log`. No card
appears offline, with a keryx older than `keryx app`, or in a development
build that does not run from `Keryx.app`.

The app reads your login-shell environment once at startup, so `PATH` and the
provider API keys you export in `~/.zshrc` reach keryx even when the app is
started from Finder. Provider logins (`keryx auth login <provider>`) are the
same ones the CLI uses.

## Use

### Open a project

The welcome screen lists recent projects. **Open Folder…** (⌘O) picks
another one. The app starts keryx with that folder as the working directory,
so the project's `.metaproject/`, policy and session history apply exactly as
they do in `keryx shell`.

### Talk to the agent

- Type in the composer and press Enter to send (Shift+Enter for a new line).
  Settings can switch sending to ⌘Enter.
- `/` opens the list of commands the session offers.
- Esc while a turn runs stops it.
- The answer streams in. Reasoning is folded. Several tool calls in a row are
  one line, such as "Read 3 files, ran 2 commands · 1 failed"; click it to see
  the calls, and a call to see its arguments and output. A call you rejected
  says **Rejected by you**. While a turn waits for your approval or answer, the
  chat, the title bar and the session list say so instead of "working".
- The toolbar above the composer switches the model and the permission mode.
  The model menu has a search box (every word you type must match) and a
  **Free only** checkbox; free models carry a `free` hint. The list stays
  narrowed to the selected provider. A bare `/model` opens this menu, and
  `/model <name>` switches directly. A model counts as free when the provider's
  model list prices input and output at zero, or its id ends in `:free`.
- Next to the model chip, the reasoning chip picks how much the model thinks
  before it answers. It lists **Off** and only the levels the selected model
  and provider accept (for example Opus 4.6 has no **Extra high**), and shows
  the level the next turn sends. Picking one is the same as typing
  `/reasoning <level>` in the terminal: it applies to this session from the
  next turn and is remembered, so new sessions (and `keryx shell`) start with
  it; sessions already open keep theirs. A model with its own default effort
  (`keryx routing profile set … --effort-default`) still takes that default
  after a restart, and the chat says so when you pick a level for it. In the
  assistant chat the level stays with that chat session. When you switch to a model that lacks the chosen level, keryx
  moves it to the level that model gets for it, and the chip follows. A model
  keryx knows no levels for shows no reasoning chip; `/reasoning` still works
  there. The assistant chat's composer has the same chip, and the session Info
  panel shows the same level.
- The plan the agent keeps is one line above the message box, with the current
  step; click it for all steps. The session's token usage is shown alongside
  the conversation.
- A finished turn has a row under it. **Copy reply** copies the turn's closing
  message. The speaker button reads a spoken recap of it aloud (the button then
  becomes **Stop** while the recap is written and read). The row also shows what
  the turn spent, as `12.4k in · 1.2k out · 10.1k cache`, and when it ended;
  hover the numbers for the exact input, output and prompt-cache counts. The
  cache count is part of the input, not an addition to it. A recap that was
  written stays under the row as a collapsed **Recap** quote, and reading the
  turn again uses it without a second model request. Tokens are shown for turns
  run in the open window; a session loaded from history shows the buttons only.
  The composer's speaker button, off by default, reads every reply aloud as it
  finishes.

### Permission modes

The same three modes as `keryx shell`:

| Mode | Behaviour |
|---|---|
| ask | Asks before every shell command, file write and other gated call. |
| trust | Runs gated calls without asking, except destructive, credential-touching and other escalated ones. |
| auto | Runs every gated call without asking, except credential-touching ones; questions the agent would ask you are answered by the model, and the transcript says so. |

### Approvals

When the agent wants to run something that needs approval, a card appears
above the message box, next to Plan and Queued messages. It shows exactly what
will run and why keryx asks (content from an untrusted source, credentials, a
destructive call, a publish lease, an agent launch, a hook, or an always-ask
rule; a routine ask shows no reason). When keryx offers it, the card also has
allow or deny "for the rest of this session". When the command deletes files or
exchanges data with another host, the card says so in words, such as "Deletes
build with everything inside.", and has no **Always allow**. These words are a
hint read from the command's text: a script can do more than its command line
shows. A file change is shown as a coloured diff with the file's name. You can keep using the built-in
browser, other views and other sessions while it waits. The card shows only in
its own session: from Settings, Flows or a board, the marks in the sidebar say
that a session waits.

The card never takes focus by itself, and keys typed in the composer, and ⌘K,
never answer it: click its buttons, or move focus into it first. With focus in
the card, Esc denies and Enter allows once, after any part of the call hidden
below the fold has been read or shown in full. Choosing a waiting session from
the session list, the menu bar or with ⌘J puts focus on its card once it is
shown. A decision keryx asks only you to take
(close a review round, waive a gate) is a card with No and Yes; Esc says No.
The assistant chat shows its approvals in the same card, above its message box.

A permission request that is not answered within 30 minutes is withdrawn: the
card closes, the call is denied and the chat says why. Set
`KERYX_ACP_PERMISSION_TIMEOUT_MS` to change the limit: milliseconds, or a time
such as `90s`, `30m` or `2h`.

When the model provider fails for a moment (an overload, a 5xx, a stream cut
short), the session retries inside the same turn for about five minutes; you do
not need to send "continue". **Stop** ends the wait. See
[Interactive shell recovery](shell-recovery.md).

When the model call still fails, or you stop the turn before the agent replied
or ran a tool, your message shows **No reply** with a **Retry** button. Retry
sends the same message again, attachments included, as a new message at the end
of the chat; the older copy loses its mark. The mark is still there after you
reopen the session. After a failed call the agent does not act on the
unanswered message when you send something else, unless you repeat it, build on
it or ask it to continue. There is no Retry while a turn runs, on a message
whose attachments the saved history does not keep, or on a review request:
start the review again instead.
Your message is saved when its turn starts. If keryx is closed, stopped or killed
during the turn, the message is still in the session, and the agent is told that
it was not answered and to check what was already done.
A message that came from Telegram, Team Hub or the assistant has the note without
the button: send it again from where it was written.

An ordinary agent question (`ask_user`) appears above the message box the same
way, after any pending approval. You can use the built-in browser or switch
sessions without answering first. Pick an option or, when offered, type your own answer.
Questions marked irreversible still open in a confirmation dialog.
When the CLI's recommendation journal tells the card which option to pre-select,
the card follows it (an arm that preselects nothing opens with nothing checked,
and Enter answers nothing). With no such flag (an older CLI, or no journal) the
card falls back to the recommended option, opened checked and focused like the
TUI, except on an irreversible question, where nothing is checked.

While the main turn runs, **Side** sends a plain-text draft or an ordinary
queued message to a separate, tool-free worker. Side answers appear in their
own section above the message box and are not sent to the main conversation.
Ordinary sends still queue for the main agent; **Send now** still stops its
current turn. Side needs a keryx version that advertises the Side extension.

### Sessions

The session list holds this project's keryx sessions, the same store
`keryx shell` uses. ⌘N starts a new one, or shows the empty one you already
have open; picking an old one loads it. A
session another `keryx shell` currently holds cannot be opened at the same
time; the app says so.

Sessions are live. One connection holds several at once, and opening or
creating a session releases nothing: turns, shell tasks (a dev server or
watcher) and MCP servers of the other sessions keep running. The app keeps
every held session's transcript and switches between them locally. Stop (Esc)
cancels only the turn of the session you are showing. A permission or
`ask_user` question from a session you are not showing queues on that session
and appears when you show it. The sidebar marks sessions that are busy or
waiting for your input.

keryx holds up to 8 sessions. Past that it releases the least recently used
idle one (no turn, no running shell task, no request in flight), which frees
it for `keryx shell --resume`, and tells the app. The app keeps that
session's last transcript read-only with a Reopen banner and reloads it,
with its permission mode and model, when you go back to it.

The list groups sessions by the day they were last active, newest first,
with a Pinned group on top. Click a group's name to fold it; the app
remembers folded groups. Each session's ⋯ menu pins or unpins it, archives
it, or moves it to the Trash. The Active / Archived switch above the list
shows one or the other. Pins and archives are stored by keryx next to the
session (`flags.json`), so they survive a reinstall. Move to Trash asks
first and moves the session's folder to the macOS Trash, where you can
restore it until the Trash is emptied; it is refused while the session has
a running turn or is open in another keryx. The ⋯ menu needs a keryx whose
shell profile lists `_keryx/session_flags` and `_keryx/session_trash` (the
bundled one does); with an older keryx the list has no menu and no Archived
view.

### Assistant chat

The assistant chat is one conversation above your projects. Open it from the
**Assistant** item at the bottom of the sidebar, the command palette or the
welcome screen. It runs `keryx acp --profile assistant` in its own workspace,
`~/.keryx/assistant`. It can list projects and live sessions and, after you
allow it, send text to a project session. Its approvals can also reach you in
Telegram through the assistant's own bot. So can the permission requests and
questions of your project sessions, which is on by default once that bot is set
up: their text then leaves the machine, and Settings → Assistant turns it off.
Settings → Assistant holds the
bot, the chat's model and the rights editor. See
[Use the assistant chat in Desktop](guides/assistant-chat.md).

What you type in the assistant chat and its replies are also posted to the
assistant's Telegram topic, and a message written in that topic (or in a
project's topic, or as a voice note) comes back into the chat with a Telegram
mark. The chat has the same voice controls as a project session. See the guide
for what leaves the machine.

The chat starts in trust mode, and the mode you pick is remembered; a turn with
untrusted content still asks. When the chat sends text to a project session,
that session's reply, or a note that its turn failed, was stopped or closed,
comes back to the assistant and is passed on to you. In Telegram the replies
are threaded under your message, and a live status message (time, tokens, phase
and the last steps) is pinned while a turn runs.

Since Desktop 0.4.7 the chat also reads a project's keryx state (flows, review
status, the code graph, wiki and memory search, related tests) through an
allowlist of read-only commands, answers a project session's question with one
of its options after you confirm a card, and can start a flow, block one or
rebuild the code graph in a project after you confirm a card naming the exact
command. Each project session it drives gets a topic of its own in Telegram,
and a question card there has one button per option.

Since Desktop 0.4.8 a question or approval the assistant settled elsewhere
closes its card in the chat, a failed send can be edited and sent again, the
reply draft survives New chat, and Run on a code block switches to the
terminal tab it opened.

Since Desktop 0.4.9 a card settled while the app was closed or detached is
dropped when the app comes back (it asks keryx which of its open cards are
already settled).

Since Desktop 0.5.0, Settings → Assistant → **Features** has three switches:

- **Project address book** (on): type `@` in the chat to name a project or a
  running session.
- **Run the chat in the background** (off): the background assistant runs the
  chat and answers in Telegram with the app closed; the app attaches to that
  chat instead of starting its own. In this mode the chat cannot send work to
  project sessions yet.
- **Ask me for every shell command and edit** (off): these requests from the
  sessions the assistant drives always come to you.

A later keryx adds a fourth, **One Telegram card when a session finishes**
(off): see [the assistant chat guide](guides/assistant-chat.md#one-card-when-a-session-finishes).
The app shows it only with a keryx that has it. The card also shows in the
assistant chat, where it stays while other turns run.

A change applies after the assistant and the app restart.

Settings → Assistant → **Launch** has **Start the assistant when Keryx Desktop
opens** (off by default).

### From Hub

When your project is connected to a Team Hub and the keryx the app runs serves
`_keryx/hub_sessions` and `_keryx/hub_session_pull` (the bundled one does), the
session list has a group **From Hub** below the day groups. It lists the
sessions stored on the Hub that you may read, except the ones you wrote on this
machine that are still in the list as local sessions. Click a row to restore it
as a new local session of the open project; the app then shows it. If the
session was recorded in another repository, a dialog asks first, and nothing is
created until you choose **Restore here**. When the Hub cannot be reached or
refuses, the group shows one line with the reason.

The app lists at most 200 sessions (two pages of 100). When the Hub holds more,
a line under the rows says so and names `keryx sessions list --hub`, which lists
them all. When the project is not connected to a Hub, the app checks again each
time its window gets focus, so after `keryx hub connect` the group appears
without a restart.

The group's list and a running restore belong to the window, not to the group on
screen: if you hide the group while a restore runs, the restore still finishes
and opens its session. A row you already restored in this window opens that
local session instead of restoring it again, and its hint says so. Once the
Hub copy has changed, the row restores again as a new local session; the older
copy stays in the list. A restore keryx has not answered within three minutes
keeps its spinner and the note "Still restoring: keryx has not answered yet.";
you can restore another row meanwhile, and the late answer still opens its
session. See
[Continue a session on another machine](guides/team-hub-session-sync.md#continue-a-session-on-another-machine).

### Voice

Dictation and spoken replies run on this Mac through Kesha Voice Kit, which
Keryx does not bundle. Open **Settings → Integrations → Voice** to see which
parts are installed (the `kesha` command, the speech models and voices, pause
detection) and to install a missing one with a button. The installer's output
shows as it runs, and a running step can be cancelled. The composer's voice
buttons appear once `kesha` is found, also in `~/.bun/bin` when the login
shell's PATH does not name it. Voices can be chosen for any of the nine
languages Kesha speaks.

When npm has a newer `kesha-cli` than the one installed, the Kesha command row
offers **Update to x.y.z**. The update runs `bun add -g kesha-cli@latest`, then
one `kesha install` with every part installed before (the voices' languages,
pause detection, GigaAM, Cohere), so the engine and the models match the new
command. A Russian voice from before Kesha 2.11 (Vosk) is replaced by GigaEdge
this way. What `kesha status` says needs doing, such as an engine that no longer
matches the command, is shown above the rows. Kesha 2.11 and later install on
macOS 15 or later only; on an older macOS the buttons are off and what is
installed keeps working.

Once the engine is installed, two optional speech models can be added:

- **GigaAM** (`kesha install --gigaam`, about 790 MB with pause detection)
  recognises Russian with about 3% word errors instead of about 5%, and adds
  Belarusian, Kazakh, Uzbek and eight more languages. Kesha routes speech in
  those languages to it on its own. It reads voice notes sent to the assistant;
  live dictation stays on Kesha's default model (Kesha does not run GigaAM live).
- **Cohere Transcribe** (`kesha install --cohere`, about 530 MB, Apple Silicon
  only) recognises Arabic, Chinese, Japanese, Korean and Vietnamese.

Under **Reading aloud and dictation** you choose the voice for Russian text
(GigaEdge male or female) and the voice for everything else, among the voices
installed; **Automatic** lets Kesha choose by the text's language. A chunk of a
reply that is mostly Cyrillic gets the Russian voice. The speed (0.8× to 1.5×)
and the pause that ends a dictated phrase (0.6 s to 2.5 s; it needs pause
detection) are set there too.

On a network that inspects secure connections, Kesha's own downloader can
refuse the certificate. The download then runs again through a mirror Keryx
starts on 127.0.0.1 for that download only: it fetches the same files from
huggingface.co with macOS's `curl`, which trusts the system certificates, and
Kesha still checks each file against its pinned hash. Since Kesha 2.10 every
model it pins, pause detection included, comes from huggingface.co, so the
mirror carries all of them. This installer is not yet tried in the running
application.

The assistant chat uses the same controls: dictation into its composer, reading
its replies aloud, and the speaker button under each reply. In the assistant's
Telegram topics, a voice message is transcribed with `kesha` too.

### Open a pull request or issue from a session

In a session, a linked pull request, **Open source issue** and the
source-issue button on a Flow card open the item in a window over the current
screen instead of leaving the session. A pull request shows the same panel as
the board (discussion, checks, Review, work row, **Open in Reviews**). The
window's header has **Open on GitHub** and **Copy link**, and its footer has
**Mention in chat**, which puts the link in the open session's draft and closes
the window. Where the item was opened from a list, the arrow buttons and ↑/↓
step to the previous or next item; the keys stay with a text field or a nested
dialog while one has focus. Esc closes the window and returns focus to the
control that opened it. Changing the project's GitHub account closes it. When
GitHub is not connected, the window says so and offers **Choose an account**.

### Side panel

A narrow strip at the window's right edge opens the side panel, one group at a
time: **Session**, **Code**, **Terminal** (Ctrl+`), **Browser** (⌘⇧B), **Folios** and,
while the project's GitHub account is connected, **GitHub**. Select the open
group again to close the panel. The strip stays visible while the panel is
closed and is hidden in Settings. A badge on **Session** counts the running
subagents and tasks; the Pull requests indicator sits on the **GitHub** button.

- **Session** has tabs: **Overview**, **Agents**, and **Tasks** and
  **Schedules** where the session supports them. Overview shows the shown
  session's project and git branch (ahead/behind its upstream, changed
  files), model, permission mode, keryx version, context use, and tokens for
  the whole session, the latest turn and the last model call. Schedule runs
  are listed under Schedules.
- **Code** has **Changes** and **Files**. Changes lists files under
  `.metaproject/` in a folded group, **Keryx service files**; they are part of
  the total, but not of the number on the **Code** button.
- **Terminal** shows tabs and task output from the current session, plus project-wide terminals such as Setup and GitHub sign-in. Switching sessions does not start another shell; use **New terminal**. An agent can read its own session’s terminal tabs and the project-wide ones, and runs commands only in tabs of its own session.
- **Browser** keeps open pages and picked elements with their originating session. This does not change the browser profile or sign-in settings. Background activity does not switch the sidebar to another session.
- **Browser** adds **Open in Chrome**, optional **Use Chrome's sign-in** for the
  open site, and a connect control for the agent's own Chrome (remote debugging
  in Chrome 144+). Local projects share browser storage by default; **Settings →
  Browser panel → Sign-ins** restores per-project storage. An SSH project always
  keeps its own.
- **Browser** is also where the agent tests a page. With the Chromium engine it can
  do a whole scenario in one call: open a page, fill a form, choose options, press
  buttons and keys, scroll, drag, upload a project file, answer dialogs, change the
  page size, and check what the page then shows. The run stops at the first step that
  fails, says why (for example, what covers a button) and saves a screenshot of that
  moment in `.keryx/browser/screenshots/`. It reads the page as text, so a passing run
  takes no screenshots. Ask for a video to get the run as an MP4 in
  `.keryx/browser/recordings/`, with the agent's pointer and the name of each step; the
  newest 30 are kept. An outside site you have not allowed is left out of it. Embedded frames are part of the page; a frame of another
  outside site is read only after you allow it, and **Allow once** lasts until the tab
  opens another page. Files are uploaded only to pages on
  your own machine. The agent types into a password field only on such a page, and only from
  an environment variable (see below). A page the agent
  gave a size of its own is shown whole, scaled to fit the panel.
  While a test runs, the address bar's place shows the step it is on and **Stop**, which
  ends the run at that step; the question about an outside site has it too. The chat then has a card with the outcome, where and why the
  test failed, and its video. The **Page size** menu shows the open page as on a phone,
  a tablet or a desktop, or at the panel's size again; the size stays with the tab.
  **Repeat** on the card does the same steps again without the agent, and **Save as test**
  keeps a passed run as a [Playwright](https://playwright.dev/) test of the project, in the
  `testDir` of its Playwright config or in `e2e/`. That file is yours: it runs without Keryx,
  in CI too. A run that named elements by refs offers neither.
  - **Start the app.** The agent can start the project's dev server with the `dev`, `start` or
    `serve` script of a `package.json`. Keryx shows you the command first. Your answer is kept for
    the project in the app's settings, and Keryx asks again when the script changes. The server
    runs in a terminal tab.
  - **Check UI changes**, in the panel's tab row, is off until you turn it on for the project.
    Then a message goes to the agent after each turn that edited a UI file (such as `.tsx`,
    `.vue`, `.css` or `.html`) without looking at a page: test the change in the panel. It goes
    once per turn, after your own queued messages. Edits made through a shell command are not
    noticed. Not for SSH projects.
  - **Sign in to a local app.** Export the test password in your shell profile under a name that
    begins with `KERYX_TEST_`, such as `KERYX_TEST_PASSWORD`, start Keryx again, and tell the
    agent the name. The value goes only into a password field of a page on your own machine. The
    browser and terminal tools do not tell it to the agent, also when the page or the server prints
    it as text; a screenshot or video of such a page does show it. A shell
    command the agent runs can still read the variable, so use a password made for tests.
- **Folios** lists the HTML pages the agent made in `.keryx/folios/`, shows one in an isolated frame and saves it
  as HTML or PDF. See [Make and share a page with folios](guides/desktop-folios.md).
- **GitHub** shows compact pull request and issue lists; **Open PR board** or **Open Issues board** opens the
  full board over the window.

In a window too narrow for the panel and a readable chat, the panel opens over
the chat instead of squeezing it.

The panel remembers the open group and each group's tab. The title bar no
longer has the session info, activity, terminal and browser toggles; the menu
and the shortcuts open the same groups.

### Review changes

Review changes shows the changed files as one full-width diff in place of the
transcript. Open it with **⌘⇧D**, with **Review changes** in the command
palette, or with the **Review changes** button in the Changes tab's header.
Esc closes it. The transcript's scroll position and the composer's draft stay
as they were.

Esc does not close the view while a comment or Ask form is open, or while
focus is in a text field inside the view; there it belongs to that field or
form. Esc from the composer closes the view. With focus in an approval card, Esc
denies the request and the view stays open.

Choose what to compare with the base buttons:

- **Local**: the working copy against HEAD.
- **Branch**: your branch against its merge-base with the upstream, or with
  `origin/HEAD` when there is no upstream.
- **PR**: an open linked pull request, against the merge-base of its base
  branch and its head.

A base that cannot be used is disabled, and its tooltip says why. When the
pull request's head is not in the local repository, **Fetch PR head** appears;
it runs only when you click it. When the pull request head differs from the
commit checked out here, the toolbar shows **differs from local HEAD**. The
view also works in SSH projects; the PR base needs `gh` on the host.

To move through the changes:

- Pick a file in the file tree. Each row shows its added and removed lines.
  An untracked file whose lines were not counted shows **+?** instead of a
  number; its diff still opens. That happens for a very large file, once the
  size or time budget for counting untracked files is spent (the budget is
  smaller over SSH, which also stops after a count limit), and for a symlink,
  an unreadable file or, over SSH, a name with a newline or a path leaving the
  worktree.
- **F7** goes to the next change and **⇧F7** to the previous one; **⌥⌘↓** and
  **⌥⌘↑** do the same. The changes follow the order of the file tree.
- The toolbar shows where you are among the changes.

The toolbar also has these toggles:

- **Unified** or **Split** (side by side). Split needs the diff area to be at
  least 960 px wide. In a narrower window the view shows unified and says
  **Temporarily unified**.
- **Wrap** wraps long lines.
- **Authors** shows the blame author of each line: the old side for context
  and removed lines, the new side for added lines.

To comment on lines, select them and write the comment. Comments go into your
next message in the session. On the Branch and PR bases, a comment on the old
side names the revision it refers to. ⌘Enter sends the comment; Esc closes
the form.

To ask about lines, select them and choose **Ask**. While the session's turn
is running, the question is a side question. When the session is idle, it is
sent as a new turn, and the button then reads **Ask (new turn)**.

The **Affected** column on the right lists:

- the files that import the current file;
- with the code graph's symbol layer, the functions the file defines and
  their callers. Callers of the changed functions load first; the rest load
  on demand.

When the code graph is stale or missing, the column shows a warning and does
not present the list as current. **Rebuild graph** runs only when you click
it.

When a session's turn finishes while no window shows it, the session gets a
**Not viewed** mark, which clears once you open it. **⌘J** (or **Next to
check** in the palette) opens a session that is waiting for you first, then
the oldest **Not viewed** one. When there is none, it says **Nothing to
check**. The marks are kept in memory and are lost on restart.

**Detach** in the view's header opens the review in its own window, at the
same base, file and change. In that window the button reads **Reattach**: it
brings the review back to the project window at the same place and closes the
detached window. While the window is detached:

- line comments go to the project's composer, when its session can take one;
- the window refreshes when a turn ends;
- Esc does not close it;
- closing the project closes it.

### Appearance

Open **Settings** from the sidebar and use the **Appearance**, **Sessions**,
**Integrations** and **Desktop** tabs. Close Settings with the top-right
button or Escape to return to the project view you were using.

Settings → Appearance sets the theme, the interface font (System, Rounded,
Serif, Mono), the code font, the text size and the conversation width
(Narrow, Wide, Full).

Choose a light palette and a dark or black palette independently. **System**
follows macOS appearance and applies the palette saved for the current mode.

### Flows board

⌘2 opens the project's flows from `.metaproject/flows/`:

- a **Needs you** list above the lanes shows the flows that wait for you:
  blocked ones first, then ones whose next step (Freeze criteria or Start) is
  yours. A row opens the flow; the list scrolls when it is long and is hidden
  when nothing waits. The **Needs you** filter in the toolbar narrows the board
  to the blocked flows or to the flows waiting for your next step;
- one lane per status (Initializing, Ready, In progress, Implemented,
  Completing, Done, Closed; Done and Closed are collapsed); a blocked flow stays in its lane with a
  red badge. Click the badge to see why the flow is blocked (or that the reason could not be read) and to unblock it;
- cards show tasks done/total, confirmed criteria, owner and PR;
- ⌘F searches by title or id; there is a board and a list view;
- a card opens the detail panel: Overview, Criteria, Tasks, Journal, Gates.

Actions in the detail panel run `keryx flow …` in the project. Open **Actions**
for Freeze criteria (asks for confirmation), Start, Block/Unblock, or Next task.
The one step the flow waits on (Unblock, Freeze criteria or Start) also sits
next to **Work on this flow** as a filled button, and **Work on this flow** is
plain while it is there. Unavailable actions show why they are disabled (Start
stays off until the criteria are frozen). Adding a task, recording an attempt and marking a task done
are in the Tasks tab, which shows for each task the number of attempts `keryx flow status` shows: a start
and the failure or block that ends it are one attempt. Commands with their own gates (`complete`, `confirm`,
`recover`, `implemented`, `ac update`, `ac reseal`) are offered as "copy
command" for a terminal.

A `closed` flow sits in the Closed lane with its closure kind and is not counted
as done. It is read-only: actions are disabled, there is no **Work on this flow**
button, and the only copy command is `keryx flow reopen`.

A flow whose `flow.json` cannot be read, or names no status, takes no state or
task action either, because it may be closed. The panel says so; repair the file
first.

**Work on this flow** opens a new session linked to the flow and fills its
composer with a prompt to continue it; nothing is sent until you press
Enter. Once a flow has linked sessions, the button asks whether to continue
in one of them or start another new one, so you can create several flows in
one session and work on each in its own. The link is kept by keryx with the
session (`flags.json`).

The board refreshes when a `flow.json` changes (checked every 2 seconds) and
when the window gets focus.

### Explore Metaproject

Open **Metaproject** in a project window or press **⌘4**. Search wiki text and
indexed names or paths, read a page in **Wiki**, and use **Graph** to trace
its connections. The [Desktop Metaproject guide](guides/desktop-metaproject.md)
walks through setup, optional symbol indexing, graph filters, keyboard
navigation, and recovery when an index is stale or missing.

### Run menu

The **Run** button in the title bar runs keryx in the project, each run in its
own terminal tab. The tab shows the output and the exit code, and a toast says
whether the run finished or failed.

**Setup** runs the required steps of one `keryx setup` scenario, in order, in
one tab named `Setup · Init`, `Setup · Refresh` or `Setup · Repair`:

- **Init** (from scratch): `keryx init --yes`, the graph build, then the
  Standard and security policy checks.
- **Refresh** (after a pull): `keryx update --skip-runtime --yes`,
  `keryx sync --apply`, the wiki index, link and schema checks, then the
  Standard check.
- **Repair** (partial or stale): `keryx standard doctor`, `keryx status` and
  `keryx modules status` first, then the same update and sync, then the wiki,
  memory, flow, Standard and security policy checks.

Each step prints a `▶ [i/n]` line before it runs. A failing step stops the
run, and the tab names that step and its exit code. Repair's first three steps
are diagnostics: when one exits 1..125, the run goes on, and a run that reaches
the end names how many reported findings on its final line; a run stopped by a
later failing step ends on its stop line instead. Init refuses to run when the
project already has `.metaproject/index.md`, because it rewrites the scaffold;
use Refresh or Repair there. Optional steps never run; `keryx setup <scenario>`
lists them.

The other entries run one command each:

- **Project**: Init (`keryx init`), Update (`keryx update`), Graph build
  (`keryx gdgraph build`) and Sync (`keryx sync --apply`).
- **Check**: Status (`keryx status`), Doctor (`keryx doctor`) and Standard
  doctor (`keryx standard doctor`).
- **Wiki**: status, collect, index, validate, freshness and refresh. **Wiki
  enrich…** opens its settings first.

In browser dev mode, or before the window's keryx has started, an entry opens
no tab and shows an error instead.

### Keyboard shortcuts

| Keys | Action |
|---|---|
| ⌘K | Command palette: commands, sessions, views |
| ⌘1 / ⌘2 / ⌘3 | Sessions / Flows / Reviews in the current project |
| ⌘4 | Metaproject in the current project |
| ⌘, | Settings |
| ⌘N | New session |
| ⌘O | Open folder |
| ⌘F | Search flows (on the board) |
| Esc | Stop the running turn (in the composer) |

While a dialog is open the shortcuts are off. An approval card is not a dialog:
the shortcuts keep working, and the request waits in its session.

## Where things are

| What | Path |
|---|---|
| App settings | `~/Library/Application Support/dev.keryx.desktop/settings.json` |
| keryx output per window | `~/Library/Logs/dev.keryx.desktop/keryx-acp-<window>.log` |
| Sessions | the keryx session store, shared with `keryx shell` |

## Troubleshooting

- **"cannot be opened" / "damaged"** — the app is quarantined; run the `xattr`
  command from [Install](#from-a-built-dmg).
- **The model call fails with an auth error** — the provider login expired or
  the key is missing. Run `keryx auth login <provider>` in a terminal, or
  export the key in your shell rc file and restart the app.
- **"This keryx is too old for the app"** — the selected keryx does not report
  the shell profile with live sessions (released 0.4.32 to 0.4.35 do not).
  Switch the source to Bundled or update the global install.
- **Something else** — the per-window log above holds keryx's stderr.

## Develop the app

Code is in `apps/desktop/` (Rust core in `src-tauri/`, React web view in
`src/`). `apps/desktop/README.md` covers the dev loop, the browser dev mode
(`bun run dev:browser`, no Tauri needed) and the checks.
