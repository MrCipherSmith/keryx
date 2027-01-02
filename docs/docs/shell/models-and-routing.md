# Models and routing

This page is about choosing which model does the work: connecting providers,
switching models, setting the reasoning effort, and sending different kinds of
work to different models.

## Connect a provider

`/connect` opens the providers window:

![The providers window: two connected providers with their model counts and the buttons Test and Disconnect](../images/shell/providers.png)

The **Connected** tab lists what you have. **[Test]** asks the provider for its
model list; **[Disconnect]** removes the saved key or login from this machine. The
**Add provider** tab adds one.

The same from a terminal:

```bash
keryx providers status              # connection, number of models, balance
keryx providers test openrouter
keryx auth login openai-codex       # ChatGPT, also: github-copilot, grok
keryx providers remove openrouter
```

| Kind | Providers |
|---|---|
| API key | Anthropic, OpenAI, Gemini, OpenRouter, DeepSeek, Z.AI, Cerebras, Groq, Moonshot, xAI and other OpenAI-compatible services |
| Subscription | ChatGPT Plus/Pro (`openai-codex`), SuperGrok, GitHub Copilot |
| Local | Ollama, Rapid-MLX, any OpenAI-compatible server |

A Claude Pro/Max or Google account login is not offered; these providers need an
API key.

You can keep several accounts of one provider, for example a work and a personal
key: `keryx providers add deepseek --name Work`. The second account gets its own id,
`deepseek-2`. See [`providers`](../cli-reference.md#providers).

## Switch the model

`/model` lists the models of your connected providers. Type to filter.

![The model picker with two models](../images/shell/model-picker.png)

The choice applies from the next turn, keeps the conversation, and is remembered
for new sessions. For one session only, start with
`keryx shell --provider <name> --model <id>`.

## Reasoning effort

`/reasoning` sets how much the model thinks before it answers: `off`, `minimal`,
`low`, `medium`, `high`, `xhigh` or `max`. More effort is slower and costs more
tokens. Without an argument it prints the level in force, where it comes from and
what the current model receives. A model that does not know a level gets the
nearest one it has.

keryx uses the first of these that is set:

1. `/reasoning` in this session
2. the default effort in the model's profile
3. `KERYX_REASONING_EFFORT`
4. the saved setting
5. `off`

`/think` controls how reasoning is shown: `auto` folds it, `expand` keeps it open,
`hide` removes it.

## Routing: one model per kind of work

A routing table names a model for each category of work.

![The routing window: eight categories, each with a model and the layer it comes from](../images/shell/routing.png)

| Category | Used for |
|---|---|
| `default` | Your turns in the shell, when [turn routing](#route-your-turns) is on |
| `review` | Reviewer runs of `keryx review` |
| `subagents` | Helper agents the main agent starts |
| `unattended` | Triggers and scheduled tasks |
| `quick`, `coding`, `planning`, `docs` | Turns the classifier sorted into that kind of work |

With nothing configured, every category uses the model of the session, shown as
`[builtin]`.

### Set the table

In `/routing`, press `Enter` on a category and pick a model. Or in a terminal:

```bash
keryx routing list
keryx routing set review anthropic/claude-opus-5-6
keryx routing set subagents light          # a class, see below
keryx routing set docs baseline            # the session's own model
keryx routing unset review
```

`set` writes your own table. With `--project` it writes `routing.config.json` in the
project root, which you can commit for the team.

keryx looks for a category in this order: a choice made for that one run, the
project file, your table, then the session's model.

!!! warning "A project file needs your approval"
    A repository could otherwise choose which model reviews its own code. keryx
    ignores `routing.config.json` until you run `keryx routing trust`, and again
    after its table changes. `keryx routing list` tells you when that is the case.

### Classes

Instead of one model, a category can point to a class: `light`, `standard`, `expert`
or `frontier`. A class is a list of models you fill yourself; keryx takes the one
with the highest `priority` that is connected and fits the request.

```bash
keryx routing settings list        # shows the revision
keryx routing classes list         # shows the four classes
keryx routing classes set light light.json --revision <revision>
```

```json
{
  "candidates": [
    { "target": { "providerId": "deepseek", "modelId": "deepseek-chat" }, "enabled": true, "priority": 1 }
  ],
  "selection": "priority",
  "fallbackClasses": []
}
```

The revision protects you from overwriting a change made in the meantime. All
classes are empty at the start. A category that points to an empty class does not
work: `keryx routing list` shows `empty-class` for it.

### Route your turns

`/route on` applies the table to your own messages. What happens depends on the
`default` category:

- `baseline`, or nothing set: the turn runs on the session's model.
- a model or a class: every turn runs there.
- `auto`: a classifier sorts the message into a category and a class first.

`auto` needs filled classes and a classifier. Both are part of the settings, which you
can replace as a whole:

```bash
keryx routing settings set user routing.json --revision <revision>
```

```json
{
  "schemaVersion": 2,
  "categories": {
    "default": { "mode": "auto" },
    "quick": { "mode": "class", "modelClass": "light" }
  },
  "classes": {
    "light": {
      "candidates": [
        { "target": { "providerId": "ollama", "modelId": "small-model" }, "enabled": true, "priority": 1 }
      ],
      "selection": "priority",
      "fallbackClasses": []
    }
  },
  "classifier": {
    "chain": [
      { "adapterId": "model", "target": { "providerId": "ollama", "modelId": "small-model" } }
    ],
    "timeoutMs": 3000,
    "minConfidence": 0.7,
    "onFailure": { "mode": "baseline" }
  }
}
```

The classifier is `model`, with a model you name, or `jev`. When it fails, answers too
late or is less sure than `minConfidence`, `onFailure` decides; `baseline` is the
session's model. The message is shortened and redacted before it goes to the
classifier. A routed turn shows a tag with the category and the model.

### When routing stops a turn

keryx does not silently replace a model you chose. If the table names a model that is
not connected, is blocked, has an unknown context window or has too little room, the
turn does not start and the shell prints `[route blocked: …]` with the reason and what
to do. Fix the entry in `/routing`, connect the provider, or use `/route off`. For an
unknown window, record it:

```bash
keryx routing profile set ollama/small-model --context 32000
```

### See why a model was chosen

```bash
keryx routing stats                                  # measured tokens and cost per task
keryx routing explain --request request.json --json  # the decision without running it
keryx routing settings list                          # both tables as stored
```

`stats` counts finished turns on this machine. A lighter model is not always
cheaper: it may need more tokens for the same task.

## A local model in Ollama

Ollama loads a model with a context window of its own choice, usually 4096 tokens,
even when the model supports much more. That is too little for an agent: the
instructions and the tools alone take about 15,000 tokens. Start Ollama with a larger
window, or raise the context length in the settings of the Ollama app:

```bash
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

A larger window needs more memory. If it does not fit, give the session fewer tools:

```bash
keryx shell --provider ollama --model qwen3.5:4b \
  --allow-tools read_file,list_dir,search_code,shell_exec,apply_patch
```

At the start of every turn keryx asks Ollama which window the model is loaded with and
works with that figure:

- `/status` shows it. Before the first message it can be `—`, because the model is not
  loaded yet.
- A request that cannot fit is not sent. keryx says how much it needs, how large the
  window is and what to change. Without this check some models answer without having
  seen your task, because Ollama cuts a long request without an error.
- The conversation is shortened only when the window fills up, not every few steps. A
  local model reads everything again after each such change, and that takes time.

### Small models

A small model works better with few tools and a short instruction, and it reads its first
request several times faster. keryx does this by itself when Ollama says that the model
has at most 15 billion parameters or is loaded with a window of at most 49,152 tokens:

- The model starts with the basic tools: read, list and search files, edit a file, run
  commands, ask you. It sees the names of all other tools and adds one when it needs it.
  Your `--allow-tools` list is used as it is when it has up to 12 tools.
- The general instruction is about six times shorter. Your project's own rules stay.
- A reply may take at most a quarter of the window, and a model that only thinks, without
  taking a step, is stopped and asked to act.

keryx says `[small model]` when it starts such a session. Set `KERYX_SMALL_MODEL=off` to
work with everything from the start, or `KERYX_SMALL_MODEL=on` for a small model on
another server, where keryx cannot see the size.

For a large task, write a plan as a flow and let keryx carry it out one small task at a
time: [`/goal --flow`](../guides/goal.md#carry-out-a-plan-task-by-task).

### Ollama on another machine

What keryx reads from Ollama works for the built-in `ollama` provider on your computer. For a server you
connected as a custom provider, including Ollama on another machine, keryx may not know
the window. Set it yourself: `keryx routing profile set <provider>/<model> --context 32768`.

## Model profiles

keryx keeps a profile of each model: context window, prices, accepted reasoning
levels, prompt cache, and request differences.

```bash
keryx model show deepseek/deepseek-chat
```

Every value has a source. From strongest to weakest: `operator` (you set it),
`measured` (a probe), `reported` (the provider said it), `curated` (shipped with
keryx), `unknown`.

When a model behind an OpenAI-compatible service behaves oddly, measure it:

```bash
keryx model probe openrouter/some-model
```

The probe sends about a dozen short requests, so it costs a few tokens. It checks
the reasoning levels, the prompt cache and the token field, and saves what it
found. `--no-save` only prints it. It does not work for Anthropic, Gemini, the
ChatGPT subscription and native Ollama, which have their own adapters.

To correct a value by hand:

```bash
keryx routing profile set openrouter/some-model --context 200000 --price-in 0.5 --price-out 2
```

All fields: [`routing`](../cli-reference.md#routing) and
[`model`](../cli-reference.md#model).

## Keep private work private

`/external off` blocks the providers and models on your list and the Jev service,
for the session, reviews and helpers. See [`external`](../cli-reference.md#external).
