# Run a piece of work as a flow

A flow is one managed piece of work: what you want, how you will know it is done, the tasks, and the evidence. Use it when a task is too large for one chat, or when somebody must be able to check later what was agreed and what was delivered. For a small fix, just ask the agent.

## The short way: let the agent run it

In `keryx shell` or Keryx Desktop, say what you want and call it a flow:

```text
Create a flow: reject negative amounts in the payment form.
```

The agent loads the `flow-orchestrator` skill, writes the description and the acceptance criteria, and works through the tasks. The same words work in Claude Code, Codex and other agents that can start subagents. Follow the flow with `/flows` in the shell or on the Flows board in Desktop.

If the checkout is connected to a [Team Hub](../hub/index.md), `/task` in the shell opens a short form and the Hub creates and starts the flow.

Read the criteria before the work starts. They decide when the flow is done.

## Talk an idea through first

When the idea is still rough, discuss it before the flow exists. Press **Discuss a new flow** on the Flows board in Desktop, or say it in any session:

```text
Use the flow-draft skill to discuss a new flow with me. My idea: gift cards for the shop.
```

The agent looks the idea up in the project's wiki, code graph, memory and past flows, so it starts from what the project already has. Then it offers options, asks one question at a time and argues against the choice. Everything you settle goes into a draft in `.keryx/flow-drafts/`, and keryx draws a page from it that shows the decisions, the open questions and the criteria.

![A discussion in Desktop: the page of the draft in the centre with Create flow above it, and the chat on the right](../images/desktop/flows-draft.png)

A flow can be created only when nothing is missing: every question has an answer, at least one fact about the project and one decision are recorded, and each criterion says how it is checked. Press **Create flow** above the page, or run:

```bash
keryx flow draft check gift-cards     # what is still missing
keryx flow init --draft gift-cards    # creates the flow and freezes its criteria
```

The flow is created but not started. The page of the discussion is kept in its folder as `discussion.html`.

## What a flow contains

A flow is a folder in `.metaproject/flows/`, committed with your code:

| File | Holds |
|---|---|
| `description.md` | The goal, and how you will see that it helped |
| `acceptance-criteria.md` | The numbered criteria. Frozen before the work starts |
| `plan.md`, `tasks.md`, `context.md` | The plan, the tasks, and what was read first |
| `journal.md` | What happened, in order |
| `flow.json` | The state. Only the `keryx flow` commands write it |

## The steps by hand

### 1. Create it

```bash
keryx flow init --title "Validate negative input" --owner "Dana"
```

Use `--issue <url>` instead of `--title` to start from a GitHub issue. The owner is the person accountable for the result.

### 2. Write the criteria and freeze them

Each criterion says what must be true and how it is checked:

```markdown
- AC1: add() throws on a negative argument [verify: exec `bun test src/add.test.ts`]
- AC2: the error message is clear to a new user [verify: judged]
```

| Marker | Checked by |
|---|---|
| `exec` | A command that decides it |
| `invariant` | A command that must keep passing |
| `judged` | A person who reads the evidence |
| `none` | Nothing. Give the reason |

```bash
keryx flow freeze 001
keryx flow start 001
```

After the freeze, an edit of the criteria file blocks the flow. Change a criterion only with `keryx flow ac update`, which needs a reason and clears the earlier confirmations.

### 3. Work through the tasks

```bash
keryx flow next 001              # the next task that can start
keryx flow task done 001 T1
keryx flow status 001
```

### 4. Confirm the criteria

```bash
keryx flow ac confirm 001 AC1 --note "evidence: bun test src/add.test.ts, 12 passed"
```

### 5. Complete it

```bash
keryx flow implemented 001 --pr https://github.com/example/demo/pull/1
keryx flow check-complete 001    # every gate, writes nothing
keryx flow complete 001
```

`check-complete` prints the command that fixes each failing gate:

```text
✗ health (no report; run `keryx health run` first)
    → keryx health run
```

The gates cover the criteria, the pull request and its base branch, open tasks, the owner, the committed flow folder, the review, code health and security.

## When it does not go to plan

| Situation | Command |
|---|---|
| Something outside stops the work | `keryx flow block 001 --reason "…"`, later `keryx flow unblock 001` |
| The work was dropped, replaced, or landed another way | `keryx flow close 001 --kind abandoned\|superseded\|landed --reason "…"`. It asks you to confirm |
| A closed flow is needed again | `keryx flow reopen 001 --reason "…"` |
| A completion was interrupted | `keryx flow recover 001 --reason "…"` |
| Two branches used the same number | `keryx flow check` names it, `keryx flow renumber` repairs it |

## Look back at finished work

- `keryx governance report` shows, for each flow, what the reviews cost, who confirmed each criterion and which gates failed on the way. A figure nobody recorded reads "not recorded", not zero.
- `keryx product index`, then `keryx product open`, lists finished flows where nobody has checked yet whether they helped.

## Where to go next

- [Run several tasks at once, one pull request each](flow-task-lanes.md)
- [Work in several checkouts](work-in-several-checkouts.md)
- [Let a flow continue on a schedule](automate-work.md)
- [Every `keryx flow` command](../cli-reference.md#flow)
