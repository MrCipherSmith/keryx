# Keep private work in-house

keryx works with many model providers. Some of them may keep or train on what you send, and some review helpers send code to an external service. One switch blocks them all.

## Switch it off

```bash
keryx external off             # for you, in every project
keryx external off --project   # for this project, wins over your own setting
keryx external status          # what is blocked now, and why
```

In `keryx shell`, use `/external off`. The sidebar shows it while it is off.

The switch is **on** by default, which means nothing is blocked until you turn it off.

## What it blocks

`keryx external list` prints the list. The defaults are:

- **Jev**, the external service behind some review helpers. It receives code, diffs and parts of CI logs.
- Direct connections to **DeepSeek, Z.AI and Moonshot**.
- The same vendors, and others such as MiniMax, Qwen, Baidu, Tencent and ByteDance, when you reach them through OpenRouter.
- OpenRouter's **free** models.
- The **Antigravity** command-line agent.

Anthropic, OpenAI, Google, GitHub Copilot, xAI and Groq are not on the list. When a blocked model was chosen for some work, keryx takes the next allowed one and tells you.

## Change the list

The list is a file on your machine. keryx creates it once and does not overwrite it. `keryx external list` prints its path on the first line. Add or remove entries under `providers` (a provider id from `keryx providers list`) or `modelPatterns` (for example `qwen/*`).

## Jev is active when it can be

If an OpenRouter credential is present and the switch is on, three review helpers use Jev without asking first: sorting failed CI jobs, choosing reviewers, and checking edits against your rules. keryx says so once per project. To keep the switch on but stop one helper, set it to `false` in `.metaproject/tasks.config.json`:

```json
{ "review": { "jev": { "ci_triage": false, "select": false, "edit_guard": false } } }
```

`keryx review jev-profile show` lists each helper and where its setting comes from.

## Go fully local

Use a local provider, such as Ollama, so that model calls stay on your machine:

```bash
keryx shell --provider ollama --model <model>
```

Give Ollama a context window of at least 32768 tokens first: see
[A local model in Ollama](../shell/models-and-routing.md#a-local-model-in-ollama).

The graph, wiki, memory, tests, health and security scans need no model at all.

To work with a closed network as well, where nothing can leave the computer, use
[`keryx lab`](work-without-internet.md).

## Where to go next

- [Run an agent without giving it your machine](contain-an-agent.md)
- [Jev in the delivery loop](jev-in-the-delivery-loop.md)
- [`keryx external` in the CLI reference](../cli-reference.md#external)
