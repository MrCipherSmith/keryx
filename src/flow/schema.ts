// ---------------------------------------------------------------------------
// Runtime source of truth for the FlowState / FlowTask JSON Schema.
//
// `flowStateSchema()` returns a JSON Schema (Draft-07 subset, understood by the
// deterministic validator in src/contracts/validator.ts) describing a flow.json
// document for BOTH schemaVersion 1 and 2. Every v2-only field is optional and
// additive (TM-01); no v1 field is removed or made required that a v1 file lacks.
//
// This schema is the single runtime source. The committed docpack copy at
// docs/requirements/keryx-metaproject-native/schemas/flow-state.schema.json is
// kept byte-consistent with it (asserted by src/flow/schema.test.ts). To emit
// or regenerate the docpack copy, use `keryx flow schema [--out <path>]`.
//
// Design notes:
//   - `additionalProperties: true` at the document and task level lets older or
//     newer flows carry fields this build does not model, without failing.
//   - The top-level `required` set is intentionally minimal — only fields present
//     in every on-disk flow.json (v1 and v2) are required, so validation never
//     rejects a legitimate historical flow.
//   - The FlowTask `required` set is the v1 core (id/title/kind/status); all v2
//     fields (dependsOn, attempts, disposition, acRefs, evidenceRefs, budget,
//     runLink) are optional.
// ---------------------------------------------------------------------------

const FLOW_STATUSES = [
  "initializing",
  "ready",
  "in-progress",
  "implemented",
  "completing",
  "done",
  "blocked",
  "closed",
] as const;

/**
 * Return the JSON Schema describing a flow.json document (FlowState + FlowTask)
 * for schemaVersion 1 and 2. A fresh object is returned on every call so callers
 * may mutate/serialize it freely without affecting the runtime source.
 */
export function flowStateSchema(): Record<string, unknown> {
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: "flow-state.schema.json",
    title: "FlowState",
    description:
      "Universal, runtime-agnostic contract for a keryx Task Manager flow (flow.json). Validates schemaVersion 1 and 2 — every v2 field is optional/additive (TM-01). Any runtime may READ and VALIDATE against this; WRITES go only through FlowService (D-02: flow.json is never hand-edited).",
    type: "object",
    additionalProperties: true,
    required: ["schemaVersion", "id", "slug", "title", "status", "createdAt", "updatedAt", "tasks"],
    properties: {
      schemaVersion: { type: "integer", enum: [1, 2] },
      id: { type: "string", description: "Zero-padded flow id, e.g. 007." },
      slug: { type: "string" },
      title: { type: "string" },
      status: {
        type: "string",
        enum: [...FLOW_STATUSES],
      },
      previousStatus: {
        type: "string",
        enum: [...FLOW_STATUSES],
        description: "Restored on unblock.",
      },
      createdAt: { type: "string", description: "ISO 8601." },
      updatedAt: { type: "string", description: "ISO 8601." },
      source: {
        type: "object",
        additionalProperties: false,
        required: ["type", "ref"],
        properties: {
          type: { type: "string", enum: ["github-issue", "description"] },
          ref: { type: ["string", "null"] },
        },
      },
      acChecksum: { type: ["string", "null"], description: "SHA-256 of the frozen acceptance criteria." },
      delivery: {
        type: "string",
        enum: ["single-pr", "task-prs"],
        description:
          "flow 571: how code tasks are delivered. Absent reads as `single-pr`. Set by `flow init --delivery` or `flow delivery set`, never once a task has an attempt or a lane, or a code task is done.",
      },
      branch: {
        type: "string",
        description:
          "flow 571: the flow's own branch in `task-prs` mode, recorded by `flow start` or `flow branch set`. Never the base branch or the repository's default branch.",
      },
      gates: {
        type: "object",
        additionalProperties: true,
        description:
          "Which completion gates this package opted into at creation. Absent on packages created before a gate existed, which is how a gate is added without retroactively invalidating history: an absent flag reports the gate as skipped rather than passed.",
        properties: {
          tasks: {
            type: "boolean",
            description: "Written by `flow init`. When true, `flow complete` fails while any task is non-terminal.",
          },
          review: {
            type: "boolean",
            description:
              "Written by `flow init`. When true, `flow complete` fails unless the flow's latest ingested review round is clean: every finding at or above the severity floor carries a terminal disposition with the evidence that disposition requires, the round ran against the PR head, no external PR comment is unanswered, and the verifier's stats are recorded.",
          },
          owner: {
            type: "boolean",
            description:
              "Written by `flow init`. When true, `flow complete` fails the owner gate with a named reason while no owner is set, and passes it once one is. Absent on packages created before the gate existed, which report the gate `skipped` rather than `fail`.",
          },
          folderCommitted: {
            type: "boolean",
            description:
              "flow 384: written by `flow init`. When true, `flow complete` fails the folder-committed gate while the flow folder's flow.json is not in HEAD, and passes it once it is. Absent on packages created before the gate existed, which report the gate `skipped` rather than `fail`. flow 565: `false` is written by `flow init` when `.metaproject/tasks.config.json` sets `flow.package_storage` to `local`; the gate then reports `skipped` with the local-package reason.",
          },
          confirmation: {
            type: "boolean",
            description:
              "flow 299: written by `flow init --require-confirmation`, or by `flow init` when `.metaproject/tasks.config.json` has `completion.require_confirmation: true`. When true, `flow complete` fails the confirmation gate unless `--confirm-token` carries a valid, unexpired, unspent token minted by `keryx flow confirm` for this flow and its current criteria checksum. Absent on every other flow, which reports the gate `skipped`.",
          },
        },
      },
      owner: {
        $ref: "#/definitions/identity",
        description:
          "The human accountable for this flow, or absent if one was never set. Never inferred: only ever written by an explicit `--owner` on `flow init` or `flow owner set`, so `basis` is always `stated`.",
      },
      outcomeAuthor: {
        type: "string",
        enum: ["agent", "human"],
        description:
          "Who wrote the outcome criterion. Written by `flow init --outcome-author` (default `agent`; `human` only when the flag says so, never inferred) and changed only by `flow outcome author`, which journals the change. Absent on flows created before the field existed, and read as `unknown` (neither agent nor human). Gates nothing.",
      },
      origin: {
        type: "object",
        additionalProperties: false,
        required: ["kind"],
        description:
          "Where the flow came from. Written by `flow init --origin <kind> [--quote] [--source]` and changed only by `flow origin set`, which journals the change. `human-request` is recorded only with a verbatim quote and a source; `agent-finding` and `agent-proposal` only with a source. Absent on flows created before the field existed and on flows whose evidence was not enough, and read as `unknown`. Gates nothing.",
        properties: {
          kind: { type: "string", enum: ["human-request", "agent-finding", "agent-proposal"] },
          quote: {
            type: "string",
            description: "The human's request, verbatim and byte for byte: no translation, no paraphrase.",
          },
          source: {
            type: "string",
            description: "Where the request or finding came from: channel, message id, time, or the check that produced it.",
          },
        },
      },
      signatures: {
        type: "array",
        description:
          "Append-only signing record for `flow ac confirm` and a passing `flow complete`. Absent means never signed under this field's existence.",
        items: { $ref: "#/definitions/flowSignature" },
      },
      completionAttempts: {
        type: "array",
        description:
          "flow 291: append-only record of every `flow complete` attempt's gate outcomes — every gate evaluated, passing, failing and skipped alike — written on every attempt from now on, pass or fail. Absent means no attempt has been recorded under this field's existence (including every flow.json written before it existed).",
        items: { $ref: "#/definitions/completionAttempt" },
      },
      closure: {
        $ref: "#/definitions/flowClosure",
        description: "flow 565: the current closure, written by `flow close`; present only while status is `closed`.",
      },
      closureHistory: {
        type: "array",
        description: "flow 565: closures undone by `flow reopen`, oldest first. Append-only.",
        items: { $ref: "#/definitions/flowClosure" },
      },
      acConfirmed: {
        type: "object",
        description: "Per-AC confirmation records keyed by AC id (e.g. AC1).",
        additionalProperties: {
          type: "object",
          additionalProperties: false,
          required: ["at"],
          properties: {
            at: { type: "string" },
            note: { type: "string" },
          },
        },
      },
      pr: {
        type: "object",
        additionalProperties: false,
        properties: {
          url: { type: ["string", "null"] },
          previous: { type: "array", items: { type: "object", additionalProperties: false,
            required: ["url", "fixOf"], properties: { url: { type: "string" }, fixOf: { type: "string", minLength: 1 } } } },
        },
      },
      merged: {
        type: "object",
        additionalProperties: false,
        required: ["commit", "at"],
        properties: {
          commit: { type: "string" },
          ref: { type: "string" },
          at: { type: "string" },
        },
      },
      tasks: {
        type: "array",
        items: { $ref: "#/definitions/flowTask" },
      },
      history: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["at", "event"],
          properties: {
            at: { type: "string" },
            event: { type: "string" },
            detail: { type: "string" },
          },
        },
      },
    },
    definitions: {
      flowTask: {
        type: "object",
        description: "A flow task. v1 requires id/title/kind/status; all other fields are v2 additive (optional).",
        additionalProperties: true,
        required: ["id", "title", "kind", "status"],
        properties: {
          id: { type: "string", description: "Task id, e.g. T1." },
          title: { type: "string" },
          kind: { type: "string", enum: ["context", "implement", "test", "verify", "review", "docs"] },
          status: { type: "string", enum: ["todo", "in-progress", "done"] },
          dependsOn: {
            type: "array",
            items: { type: "string" },
            description: "v2: task ids this task depends on.",
          },
          attempts: {
            type: "object",
            additionalProperties: false,
            description: "v2: append-only attempt log (harness appends; Task Manager owns retry policy).",
            required: ["count", "log"],
            properties: {
              count: { type: "integer", minimum: 0 },
              log: {
                type: "array",
                items: {
                  type: "object",
                  additionalProperties: false,
                  required: ["at", "outcome"],
                  properties: {
                    at: { type: "string" },
                    outcome: { type: "string", enum: ["started", "paused", "completed", "failed", "blocked"] },
                    detail: { type: "string" },
                  },
                },
              },
            },
          },
          disposition: {
            type: "string",
            enum: ["completed", "blocked", "failed", "skipped"],
            description: "v2: terminal outcome when status is done (distinct from status).",
          },
          dispositionReason: {
            type: "string",
            description:
              "Why the task ended this way. Required in practice for `skipped`: the task gate treats an unreasoned skip as non-terminal, because a skip nobody has to justify is a one-flag bypass of the gate.",
          },
          acRefs: { type: "array", items: { type: "string" }, description: "v2: AC ids this task addresses." },
          evidenceRefs: { type: "array", items: { type: "string" }, description: "v2: artifact paths." },
          budget: {
            type: "object",
            additionalProperties: false,
            description: "v2: per-task budget (values OPEN in TM-01).",
            properties: {
              maxSeconds: { type: "number" },
              maxToolCalls: { type: "integer" },
              maxRetries: { type: "integer" },
              maxTokens: { type: "integer" },
            },
          },
          origin: {
            type: "string",
            enum: ["scaffold"],
            description:
              "v2: who wrote this row. `scaffold` marks a task generated by `flow init`. Absent means operator-authored, or written before this field existed — absence is never read as `scaffold`.",
          },
          lane: {
            type: "object",
            additionalProperties: false,
            description:
              "flow 571: the task's own branch and its pull request into the flow branch, written by `flow task lane`. In a `task-prs` flow `flow task done` refuses the task until that pull request is merged.",
            required: ["branch"],
            properties: { branch: { type: "string" }, pr: { type: "string" } },
          },
          files: {
            type: "array",
            items: { type: "string" },
            description: "flow 571: the files the plan gives this task, written by `flow task plan`.",
          },
          check: {
            type: "string",
            description: "the command that proves this task is done, written by `flow task check`. `/goal --flow` closes the task only when it exits 0.",
          },
          tier: {
            type: "object",
            additionalProperties: false,
            description: "flow 571: the tier of the worker this task needs, with the signals and rules behind it.",
            required: ["value", "reasons"],
            properties: {
              value: { type: "string", enum: ["light", "standard", "deep"] },
              reasons: { type: "array", items: { type: "string" } },
              override: {
                type: "object",
                additionalProperties: false,
                required: ["reason"],
                properties: { reason: { type: "string" } },
              },
            },
          },
          model: { type: "object", additionalProperties: true, description: "flow 571: the model resolved for the tier." },
          runLink: {
            type: "object",
            additionalProperties: false,
            description: "v2: harness run linkage. Set by the Task Manager only; harness is read-only here.",
            required: ["runId", "sessionId", "attempt"],
            properties: {
              runId: { type: "string" },
              sessionId: { type: "string" },
              attempt: { type: "integer", minimum: 1 },
              at: { type: "string" },
            },
          },
        },
      },
      identity: {
        type: "object",
        description:
          "flow 289: a claim about who is behind a value, and how it was obtained — never a proof. `basis` is `stated` (given explicitly by a flag or environment variable), `derived` (read from something like the local git configuration; NEVER promoted to stated), or `unknown` (nothing was available; `value` is then null).",
        additionalProperties: false,
        required: ["value", "basis", "source"],
        properties: {
          value: { type: ["string", "null"] },
          basis: { type: "string", enum: ["stated", "derived", "unknown"] },
          source: { type: "string", description: "Exactly where this value came from, or why there is none." },
        },
      },
      flowSignature: {
        type: "object",
        description:
          "flow 289: one append-only signature on an AC confirmation or a passing completion. Never mutated once written.",
        additionalProperties: true,
        required: ["at", "kind", "identity", "acChecksum"],
        properties: {
          at: { type: "string" },
          kind: { type: "string", enum: ["ac-confirm", "complete"] },
          identity: { $ref: "#/definitions/identity" },
          criterion: { type: "string", description: "The AC id signed. Present only for kind ac-confirm." },
          acChecksum: {
            type: ["string", "null"],
            description: "The acceptance-criteria checksum in force at signing time.",
          },
          headCommit: {
            type: "string",
            description: "The commit the completion gates evaluated, when known. Present only for kind complete.",
          },
          confirmation: {
            type: "object",
            description:
              "flow 299: present only on a `complete` signature whose flow required a confirmation token. Records that an interactive confirmation step ran within the token's TTL for this criteria checksum — not who ran it. `identity` beside it is unchanged.",
            additionalProperties: true,
            required: ["mechanism", "tokenRef", "mintedAt", "consumedAt", "boundTo"],
            properties: {
              mechanism: { type: "string", enum: ["terminal-token", "tui-card-token", "remote-card-token", "desktop-card-token"] },
              tokenRef: { type: "string", description: "A prefix of the stored token hash. Never the token." },
              mintedAt: { type: "string" },
              consumedAt: { type: "string" },
              boundTo: {
                type: "object",
                additionalProperties: true,
                required: ["kind", "acChecksum"],
                properties: {
                  kind: { type: "string", enum: ["complete"] },
                  acChecksum: { type: "string" },
                  target: {
                    type: "string",
                    description: "The completion target the token was minted for: `pr:<url>` or `merged`.",
                  },
                },
              },
              pressedBy: { type: "integer", description: "Flow 464: on a remote-card token, the Telegram user id that pressed the card." },
              pressedAt: { type: "string", description: "Flow 464: on a remote-card token, the shell's clock when the press arrived." },
            },
          },
        },
      },
      completionAttempt: {
        type: "object",
        description:
          "flow 291: one `flow complete` attempt, on the record — every gate it evaluated, whether the attempt passed overall, and the AC checksum in force. Never mutated once written.",
        additionalProperties: true,
        required: ["at", "gates", "passed", "acChecksum"],
        properties: {
          at: { type: "string" },
          gates: {
            type: "array",
            items: { $ref: "#/definitions/gateOutcome" },
          },
          passed: { type: "boolean" },
          acChecksum: {
            type: ["string", "null"],
            description: "The acceptance-criteria checksum in force when this attempt ran.",
          },
        },
      },
      flowClosure: {
        type: "object",
        description:
          "flow 565: a flow closed by the operator without completing — why, who confirmed it and through which channel, the status it left, and the full completion-gate snapshot at that moment. No `complete` signature is written.",
        additionalProperties: true,
        required: ["kind", "reason", "closedAt", "closedBy", "confirmedVia", "operatorWords", "fromStatus", "head", "gates", "transition"],
        properties: {
          kind: { type: "string", enum: ["landed", "abandoned", "superseded"] },
          reason: { type: "string", minLength: 1, description: "One line, no control characters." },
          closedAt: { type: "string", description: "ISO 8601." },
          closedBy: { $ref: "#/definitions/identity" },
          confirmedVia: { type: "string", enum: ["terminal", "host-question", "shell-card", "desktop-card"] },
          operatorWords: { type: "string", description: "The operator's answer, verbatim." },
          hostQuestion: { type: "object", additionalProperties: true, description: "Only with confirmedVia host-question." },
          reopenHostQuestion: {
            type: "object",
            additionalProperties: true,
            description: "The host question whose yes reopened the flow. Only in closureHistory, and only when the reopen came through a host question.",
          },
          fromStatus: { type: "string", enum: [...FLOW_STATUSES] },
          fromPreviousStatus: {
            type: "string",
            enum: [...FLOW_STATUSES],
            description: "The top-level previousStatus, moved here when fromStatus is blocked.",
          },
          head: { type: ["string", "null"], description: "The working tree's HEAD at closing, or null when unreadable." },
          pr: {
            type: "object",
            additionalProperties: false,
            required: ["url", "state"],
            properties: {
              url: { type: "string" },
              state: { type: "string", enum: ["merged", "open", "closed", "unverified"] },
            },
          },
          supersededBy: { type: "string", description: "A flow id or URL; only for kind superseded." },
          gates: { type: "array", items: { $ref: "#/definitions/gateOutcome" } },
          transition: {
            type: "object",
            additionalProperties: false,
            required: ["allowed", "detail"],
            properties: { allowed: { type: "boolean" }, detail: { type: "string" } },
          },
        },
      },
      gateOutcome: {
        type: "object",
        description: "flow 291: the outcome of one gate `flow complete` evaluated during one attempt.",
        additionalProperties: true,
        required: ["name", "status", "detail"],
        properties: {
          name: {
            type: "string",
            enum: [
              "acceptance-criteria",
              "pull-request",
              "main-merge",
              "tasks",
              "health",
              "security",
              "review",
              "base-branch",
              "owner",
              "folder-committed",
              "confirmation",
            ],
          },
          status: { type: "string", enum: ["pass", "fail", "skipped"] },
          detail: { type: "string" },
        },
      },
    },
  };
}
