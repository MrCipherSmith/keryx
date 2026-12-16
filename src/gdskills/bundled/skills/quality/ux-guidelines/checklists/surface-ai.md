# Surface checklist — AI features and agents
Version: 0.1.0

Chat assistants, copilots, generated content, AI search, agents that act for the user.
IDs point at `references/05-ai-agent-ux.md`.

## Fit
- [ ] The AI feature solves a validated user problem — AI-01
- [ ] Task-scoped AI with structured UI preferred over open-ended chat — AI-02
- [ ] AI does not displace or duplicate efficient existing UI — AI-03

## Input
- [ ] Hybrid input: free text plus GUI controls for known parameters — AI-04
- [ ] Empty state offers specific, one-click prompt suggestions — AI-05
- [ ] Suggestions only for what the system can actually access and do — AI-06
- [ ] Clarifying questions only when the answer changes the outcome, with inline controls — AI-08
- [ ] Prompt controls labelled with icon plus text — AI-09

## Output
- [ ] Answer first; no filler — AI-10
- [ ] Long answers formatted for scanning — AI-11
- [ ] In-place disclosure instead of a growing transcript where possible — AI-12
- [ ] Targeted edits: select part, edit directly, regenerate part — AI-13
- [ ] Regeneration non-destructive and versioned — AI-14
- [ ] Follow-up suggestions relevant and distinct — AI-07

## Waiting
- [ ] Specific progress for waits; a stop control always available — AI-15, FBK-02
- [ ] Streaming does not hijack the reader's scroll position — AI-16

## Trust and transparency
- [ ] Contextual, actionable caveats instead of a generic disclaimer — AI-17
- [ ] Citations next to the claim, deep-linked to the passage — AI-18
- [ ] Verification is cheap and prompted; polish not presented as correctness — AI-19
- [ ] Confidence shown only when calibrated; categories over percentages — AI-20
- [ ] Explanations are factual attributions, not simulated reasoning — AI-21
- [ ] AI not humanised beyond the product's purpose — AI-22 (contested)
- [ ] AI involvement disclosed persistently; no implied human authorship — AI-27
- [ ] AI labelled with text, not a sparkle icon alone — AI-26

## Discovery
- [ ] Standard placement and plain names — AI-23
- [ ] Capabilities and limits stated up front, in context — AI-24
- [ ] Onboarding to AI features brief and in context — AI-25

## Agents acting for the user
- [ ] Plan previewed before costly or consequential runs — AI-29
- [ ] Consequential actions gated by specific, risk-scaled confirmation — AI-30, CMP-10
- [ ] Decision-critical facts surfaced before commit — AI-31
- [ ] Process shown as collapsible, state-labelled steps, separate from evidence and output — AI-28 (contested)
- [ ] Actions auditable and undoable — AI-32, FBK-07
- [ ] User can stop, pause, redirect or take over, with context on handoff — AI-33
- [ ] Autonomy set per task type, conservative by default — AI-34
- [ ] Minimum data access, explained before use; what was searched is shown — AI-35
- [ ] Confirmed context carried through the task — AI-36
- [ ] Long-term memory visible, editable, scoped, erasable — AI-37
- [ ] Personalised or generated UI stays predictable — AI-38

## Failure and feedback
- [ ] Failures explained with a reason, a better request and an alternative — AI-40
- [ ] Human handoff on request and on signs of failure — AI-41
- [ ] Lightweight feedback in context, with what it changes — AI-39
- [ ] Evaluation plan measures task success, trust calibration and correction effort — AI-42
