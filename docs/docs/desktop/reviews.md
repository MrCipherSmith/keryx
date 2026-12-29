# Reviews

Keryx can review a pull request on your Mac, keep the findings, and publish the result to GitHub when you say so. This page is for people who review with Keryx Desktop. For what the review itself does, see [Review with a durable record](../guides/review-with-a-record.md).

You need a [GitHub account connected to the project](pull-requests.md#connect-github) and a model provider.

![Reviews board with the columns Running, Waiting on you, Behind and Published](../images/desktop/review-reviews.png)

## Run a review from a card

1. Open a pull request on the board and choose **Start review**, or choose **Run review** on its card. You can also name the pull request's number or URL in a session and ask for a review.
2. Check the launch settings:
    - **Review orchestrator** is on by default and runs several reviewers. Turn it off for one reviewer.
    - The default time limit is 400 minutes with the orchestrator and 30 minutes for one reviewer. You can set a shorter time or a token budget.
    - **Publish to GitHub automatically** posts one review comment after full coverage. It is off by default.
3. Start it. The review appears on the **Reviews** board (⌘3), and its card opens the conversation, where you can ask questions while reviewers work.

The review compares the head commit of the pull request with the point where its branch began, as recorded when the card was read. The rules and skills that control it come from the repository's default branch, not from the pull request, and from the installed skills when the branch has none.

A progress line shows how many reviewers have finished. Open one to see its status, model and activity. **Token usage** shows what each reviewer and the whole run spent. **Estimated cost** is calculated from configured rates, and a dash means that the provider reported nothing. You can cancel a running review and retry an interrupted one.

## Decide what happens to the result

A finished review waits under **Waiting on you** until you publish it or skip publication. Nothing goes to GitHub before that.

1. Open **Review publication**. It shows the account, the general comment and each inline comment with its file and line.
2. Choose which findings and inline comments to include. Where a finding offers options, choose the answer to send with it.
3. Check the verdict. Keryx suggests one from the findings:

    | Findings in the changed code | Suggested verdict |
    |---|---|
    | A blocker or a major finding | **Request changes** |
    | An open minor finding | **Comment only**, with how to close it |
    | None open, and the review is complete | An approval |

    **Approve with suggestions** approves with the text you selected. An incomplete review can be a comment or a request for changes, not an approval.

4. Choose **Submit review** and confirm. Keryx checks the account, the repository and the commit again before it writes.

**Save locally** keeps the draft for later. **Skip publication** closes the round and sends nothing.

Reviews on GitHub are written in English with the Keryx template. A project can wrap it with `.metaproject/review-publish-template.md`, which holds one `{{review}}` placeholder. If a draft is refused because it is not in English, the message quotes the line; translate it or put a quotation in backticks.

### Notes Keryx adds to a draft

- **Shortened to fit GitHub's review size limit.** A text over 60,000 characters is shortened step by step: minor findings lose detail first, then the evidence of major ones. The full text stays in the review package. A text you edited is never shortened; it has to fit.
- **Not verified.** Files that depend on the change have possible blocker or major findings that the round did not check. The note names them.
- **Accepted by Auto mode, no person confirmed it.** What Auto mode accepted for you in this review.

## Rounds and passes

There is one Review per pull request, and it keeps its history:

- A **round** is one answer to the author. It ends when you publish it or skip publication.
- A **pass** is one look at one commit. New commits before you publish lead to another pass of the same round, and the findings keep their identity.
- A new round starts only after the last one ended and the author answered with new commits or a new review request. A comment is not an answer.

The panel of a Review offers the next step:

| Next step | When |
|---|---|
| **Catch up round** | The round is not published and the head moved past its last pass. |
| **Publish** | The round reviews the current head and waits for your publication decision. |
| **Awaiting author** (no action) | The round was published or skipped and the head has not moved. |
| **New round** | The author pushed after publication or the skip. |

The publication dialog offers the same when commits arrived after the last pass: **Catch up round to** the new commit, or **Publish as is for** the reviewed one. The second sends a comment without inline comments that says which commit was reviewed. Once a later pass exists, an earlier one cannot be published. If the pull request was merged, only a comment can be sent; if it was closed, the draft can be saved.

New commits never interrupt a running pass, and its result stays true for the commit it read. A move of the base branch alone changes nothing.

### The columns of the board

| Column | Meaning |
|---|---|
| **Running** | Reviewers work on it |
| **Waiting on you** | Finished, and not yet published or skipped |
| **Behind** | New commits were pushed after the reviewed one. The card says how many, or that the history was rewritten |
| **Published** | The result is on GitHub, or publication was skipped |
| **Closed** | Shown with **Show closed**: closed pull requests and archived reviews |

**Needs you** narrows the board to what waits for you. The source of a review is **Manual**, **Scheduled**, **Session** or **Existing review**. Reviews an agent session made with `keryx review` appear here too, and one published by one path is refused by the other, so nothing is posted twice. **Diagnose** in the panel checks the review's stored state and says what disagrees.

## Fix findings

On your own open pull request, **Fix findings** in the Review's panel opens a session with a prompt that names the round, the commits and the open findings. Read it, change it if you want, and send it. With a linked open flow the prompt asks for a fix round there; without one it asks the agent to create a flow. Findings marked as info are left out.

## Watch pull requests while the app is closed

The **PR watcher** looks at the repository on a schedule, also when the app is closed. It needs macOS, your login, and a Mac that is awake.

1. Open the pull request board and choose **PR watcher**.
2. Choose an interval (five minutes by default) and **Enable watcher**.

The first look only records what is there. After that the history shows the 50 latest changes. **Pause watcher** and **Resume watcher** stop and start it; what happened during a pause is not reported. If the timer needs repair after an upgrade, choose **Restore timer**. Changing or disconnecting the project's GitHub account pauses it.

## Review automatically

1. Enable the **PR watcher**. The rules run on its schedule.
2. Open **Reviews → Review rules → New rule** and choose **Review requested or re-requested** or **New head commit**.
3. Limit the rule to an author, an assignee or a requested reviewer if you want. A team is its GitHub name, such as `my-org/frontend`. **Wait for passing CI** holds the review until the checks pass.
4. Set a time limit, and a **Token limit** if you want one. Read the preview and save.

The model provider must be signed in with stored credentials (`keryx auth login`): a key that exists only in a terminal is not there for the timer. Changes that were there before you enabled or edited a rule are skipped. Up to four scheduled reviews run at once.

For one pull request, the **Automation** tab of its panel has a mode:

| Mode | What happens |
|---|---|
| Use project rules | Apply enabled rules that match this PR. This is the default. |
| Auto · rule name | Use just this rule. Its trigger, reviewer and CI conditions still apply. |
| Manual only | Skip scheduled reviews for this PR. You can start a review from the card at any time. |

The tab also shows why a rule waited, started or was skipped.

## Keep your review current

On an open pull request that someone else wrote and you reviewed, **Follow review** catches up by itself: a new pass when commits arrive before you publish, and a new round when the author answers after that. It runs through the PR watcher, starts at most three reviews per look, and never publishes. It does not start a first review.

## The same from the command line

`keryx review reviews` lists the Reviews, `keryx review catch-up` adds a pass, and `keryx review advance` opens a round. See the [CLI reference](../cli-reference.md).
