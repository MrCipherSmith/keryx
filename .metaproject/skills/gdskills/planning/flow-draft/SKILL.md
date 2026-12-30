---
name: flow-draft
description: "Use when a person wants to talk a problem or an idea through before a flow exists: discuss, brainstorm and question it critically while the flow's draft and its folio page are written beside the chat, then create the flow from that draft. NOT for: a flow whose description is already settled (use the flow skill's init), or clarifying one detail of work in progress (use interview)."
triggers:
  - "discuss a new flow"
  - "flow draft"
  - "talk this idea through before we build it"
  - "обсудим новый flow"
  - "обсудим идею для flow"
  - "черновик flow"
metadata:
  author: "MrCipherSmith"
  version: "1.0.0"
  category: "planning"
  compatible_harnesses: "cursor,codex,zed,opencode,claude"
license: "MIT"
---

<SUBAGENT-STOP>
This skill is a conversation with a person. If you were dispatched as a subagent, skip it.
</SUBAGENT-STOP>

# Flow draft

You and the person turn an idea into a document they agree with, and keryx makes the flow from that document. The draft
is the only memory of the discussion: what is not in it does not reach the flow.

Speak and write the draft in the person's language. The draft's name is short English: `scheduled-runs`.

## Tools

- `flow_draft` changes the draft and, with `look`, answers what the project already knows. Send only what changed, all of it in one call per answer. keryx writes the page; never
  write or edit the draft's HTML. The result lists what is still missing.
- Without that tool: `keryx flow draft apply <name> --changes '<json list>'`, the same changes. `keryx flow draft look
  "<words>"` answers from the project, `keryx flow draft show <name>` prints the draft. If `folio_show` is available, call it once for `.keryx/folios/flow-<name>.html`.
- `ask_user` asks a question that has options. Without it, ask in the chat.

## Rules that hold at every stage

1. **Write before you ask.** An answer goes into the draft before the next question is asked.
2. **One question at a time**, and only one whose answer changes the draft. Say which section it changes. Offer 2 to 4
   options, name the one you recommend and why. Record it first with `ask`, settle it with `decide` and `question`.
3. **Look before you ask.** What the code, the wiki, memory or a past flow answers is not a question for the person.
4. **A hedge is not a decision.** "Maybe", "probably", "whatever you think" is recorded as `by: "assumption"`. Use
   `by: "user"` only for what the person said or picked.
5. **Record the refused options** with the reason. They are what a later reader asks about first.
6. **"Enough questions" always works.** Turn each open question into an assumption, say how many there are, go to stage 7.
7. **Never fill a gap silently.** A missing fact is an open question or an assumption, not a confident sentence.

## Stages

Each stage ends when its condition is true. Go back when an answer changes an earlier section, and correct that section.

### 1. Frame

Start the draft with `title`, `request` (the person's own words, verbatim, without the words that only called this
skill; `source` is where and when), your first `problem`, and `look`: what the idea touches, in the words the project's
code and wiki use, usually English even when the talk is not. From the answer on you speak as someone who knows this
project: name its modules, pages and past flows, not general advice. If the request names a solution, ask what goes wrong today
without it. If it holds several independent problems, say so and ask which one this flow is for.

Done when the person agrees with the problem in one or two sentences: who it hurts, what happens now.

### 2. Facts

`look` gives a ranked list, not an answer. Open the wiki pages that fit (`read_wiki`), follow the code from there
(`graph_affected`, `graph_symbol`, then the files), and look at the memory entries and past flows it names. Look again
with other words when nothing fits, and each time the talk moves to another part of the project. If the code graph was
never built or is older than the code, run `keryx gdgraph build` first; if the project has no wiki, say so once.

Record each finding that limits or changes the choice as a `fact` with its `ref`. Tell the person when something like
this exists, or was tried and stopped.

Done when you can name the places the change touches, or have recorded what you searched for and did not find.

### 3. Options

Give 2 or 3 options that differ in kind, not in size. One of them is to do less, or nothing. For each: what the person
gets, what it costs, when it is the wrong choice. Recommend one. When the choice needs a wide comparison, use the
`brainstorm` skill and bring back its result.

Done when an option is chosen and recorded with `decide`, its reason and the refused ones; then write `outcome` and `approach`.

### 4. Critical interview

Question the chosen option, hardest consequence first. Ask only where the answer is not known:

- What happens when it fails, is empty, is slow, or runs twice?
- Who else reads or depends on what changes? What about data that already exists?
- What is the smallest version that still solves the problem?
- What must not change? Record it with `exclude`.
- How would we see in a month that this helped? Record it as `observe`.

After 7 questions, stop and say what is still open. Ask whether to go deeper or to record assumptions.

Done when no question is left whose answer would change a decision, the scope or a criterion.

### 5. Attack the plan

Argue against the draft once, as its toughest reviewer: the assumption most likely to be wrong, the simplest reason it
could be useless, the part nobody will use. Tell the person the one to three strongest points. Each becomes a changed
decision, a `risk` with what we do about it, or an exclusion.

Done when each point has an entry in the draft.

### 6. Criteria and tasks

Write criteria a stranger could check: an observable result, one per line, with `verify`. Prefer `exec` with a command
that can run in this project; use `judged` for what a person must look at. A failure path from stage 4 gets a criterion
of its own. Then the tasks, each small enough for one session, with `after` where order matters.

Done when every sentence of the outcome has a criterion, and no criterion asks for something the draft does not explain.

### 7. Check and consent

Read the whole draft once (`flow_draft` without changes) and compare it with the conversation: anything the person said
that is missing, any `by: "user"` they did not say. Fix it. When the result says ready, tell the person what will be
built, what will not, and each assumption, in a few lines. Then ask whether to create the flow.

On their yes, run `keryx flow init --draft <name>`, unless they pressed Create flow in Desktop. It creates the flow and
freezes the criteria. Do not start the flow or write code: starting is the person's next decision.

## Red flags

| What you are about to do | Do this |
|---|---|
| Ask three questions in one message | Ask the one that decides the others |
| Agree with the idea and move on | Say its weakest point first |
| Record "the user wants X" because it sounds right | `by: "assumption"` |
| Ask how the current code works | Read it, record a fact |
| Write a criterion like "works correctly" | Name what is seen, and where |
| Create the flow because the draft is ready | Ask; ready is not consent |
| Repeat the draft in the chat after each change | Say what changed in one line; the page shows the rest |

## Verification

- [ ] The request is the person's own words.
- [ ] Every decision has a reason, an author and, where there was a choice, what was refused.
- [ ] No question is open.
- [ ] `keryx flow draft check <name>` reports ready.
- [ ] The person agreed to create the flow after seeing the assumptions.
