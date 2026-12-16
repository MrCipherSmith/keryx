# AI-Powered and Agentic Interfaces — UX Research Reference
Version: 0.1.0

Scope: Covers the UX of products that expose generative AI or AI agents to end users (2023–2026):
deciding whether and where AI belongs, the prompting/articulation burden and hybrid (chat + GUI)
input, prompt suggestions, answer formatting, iteration and regeneration, latency and streaming,
hallucinations and trust calibration, citations and explanations, anthropomorphism, AI labeling
and disclosure, memory and personalization, agents acting on the user's behalf (plans,
confirmations, undo, stop/takeover, autonomy levels, data access), human handoff, feedback, and
how to evaluate AI features. General rules for response-time feedback, confirmation dialogs,
icons, onboarding, forms and error messages are owned by sibling files; this file restates them
only where AI changes the advice.
Corpus: 42 NN/g articles read (plus 2 NN/g study guides and the NN/g AI topic index), cross-checks:
Microsoft HAX Guidelines for Human-AI Interaction (library + research project page), Google PAIR
People + AI Guidebook (5 chapters), Apple HIG "Generative AI" and "Machine learning", The Shape of
AI pattern library (Emily Campbell; index + 10 patterns), Smashing Magazine "Designing For Agentic
AI" (Yocco, 2026), Microsoft Design "UX design for agents" (2025), Luke Wroblewski (2 posts,
2026).
Researched: 2026-12

## Guidelines

### AI-01 Justify the AI feature by a validated user problem, not by the technology
- **Rule:** Every AI feature must map to a named user problem in an existing workflow and must be
  communicated by its user benefit, not by "AI-powered".
- **Why:** Users adopt features that remove effort from a task they already have; novelty features
  that add a new interaction model get tried once and abandoned, and one bad first experience
  suppresses later use.
- **Build:** Write the problem statement before the UI. Lead feature copy with the outcome
  ("Remove objects from photos"), not the mechanism. Prefer invisible/embedded AI
  (personalization, prediction, automation of tedious steps) when no conversation is needed.
  Ship only when quality is good enough that the first try succeeds for the common case.
- **Review check:** Feature name, entry point or marketing copy that says only "AI", "Ask AI",
  "Powered by AI" with no task; a chat box added where no conversational need exists; benefit
  hidden in a tooltip. Impact hint: major.
- **Evidence:** NN/g: [AI Features Must Solve Real User Problems](https://www.nngroup.com/articles/ai-user-value/)
  (2024) — novelty AI launches in 2023 failed; lead with benefit, avoid jargon, don't launch
  unready features. NN/g: [AI Chat Is Not (Always) the Answer](https://www.nngroup.com/articles/ai-chat-not-the-answer/)
  (2024) — chat adopted without a problem adds little; alternatives are personalization,
  prediction, automation. Cross-check: [PAIR: User Needs + Defining Success](https://pair.withgoogle.com/chapter/user-needs/)
  — `agrees` (start from the problem; rule-based solutions beat AI when predictability, low cost
  or full transparency matter); [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (use generative AI only where it adds value).
- **Confidence:** `consensus`
- **Exceptions:** General-purpose AI products (the AI is the product) still need a clear scope
  statement but not a per-feature problem mapping.

### AI-02 Prefer narrow, task-scoped AI with structured UI over open-ended chat
- **Rule:** Default to an AI feature scoped to one task, with guided inputs and structured,
  editable outputs; use a broad open chat only when the task space is genuinely open-ended.
- **Why:** Broad tools make users discover capabilities and phrase needs themselves (flexibility–
  usability trade-off); narrow features signal purpose through their UI and produce predictable,
  reviewable outputs.
- **Build:** Wizard steps, pickers and chips for known parameters; output as a structured object
  (list, itinerary, table, playlist) the user can edit and save. When a narrow feature receives an
  out-of-scope request, say what it is for and what it can do instead.
- **Review check:** A generic chat panel where the task has a small, known set of parameters;
  outputs only as prose when the result is structured data; no out-of-scope message. Impact
  hint: major.
- **Evidence:** NN/g: [Scope in Generative AI Features](https://www.nngroup.com/articles/scope-ai-features/)
  (2025) — in usability testing, narrow features performed better on understanding purpose,
  prompting and iterating. NN/g: [The UX of AI: Lessons from Perplexity](https://www.nngroup.com/articles/perplexity-henry-modisett/)
  (2024) — a narrow focus enabled a simpler interface. Cross-check: [Luke Wroblewski: Agent
  Orchestration UI](https://www.lukew.com/ff/2141/agent-orchestration-ui) (2026) — `agrees`
  (orchestration needs context-centred workspaces, not a fancier chat window);
  [PAIR: User Needs](https://pair.withgoogle.com/chapter/user-needs/) — `agrees`.
- **Confidence:** `consensus`
- **Exceptions:** Expert/power-user tools and general assistants, where breadth is the value; even
  there, provide suggestions (AI-05) and scope statements (AI-24).

### AI-03 Do not let AI displace or duplicate efficient existing UI
- **Rule:** An AI entry point must not replace, block or duplicate search, filters, navigation or
  any manual path that users already complete efficiently; keep a non-AI path for the task.
- **Why:** Users bring established mental models (search box = find products); when an AI
  feature hijacks a familiar control or is slower than it, users feel out of control and abandon.
- **Build:** Keep search results behaviour unchanged; add AI as an adjacent, clearly separate
  option. Offer a manual fallback and an off switch for AI features.
- **Review check:** Search field that opens a chat; AI suggestion that replaces a results page; AI
  panel covering filters; no way to complete the task without the AI; no opt-out. Impact hint:
  major (critical if the manual path was removed).
- **Evidence:** NN/g: [What Is Your Site's AI Chatbot for? Users Can't Tell](https://www.nngroup.com/articles/site-ai-chatbot/)
  (2026) — chatbots were often slower and gave less than search/filters/navigation; do not
  duplicate them. NN/g: [AI Discoverability: Amazon's Mistakes](https://www.nngroup.com/articles/discoverability-ai-amazon/)
  (2025) — AI prompt in search opened chat instead of results, confusing users and reducing
  control. Cross-check: [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (provide a non-AI fallback/opt-out); [PAIR: Feedback + Control](https://pair.withgoogle.com/chapter/feedback-controls/)
  — `agrees` (easy opt-out, manual fallback); [HAX G8 Support efficient dismissal](https://www.microsoft.com/en-us/haxtoolkit/library/)
  — `agrees`.
- **Confidence:** `consensus`

### AI-04 Reduce the articulation barrier with hybrid input (free text + GUI controls)
- **Rule:** Pair the free-text prompt with recognition-based controls (chips, pickers, presets,
  style thumbnails, format selectors) for parameters users commonly need to specify.
- **Why:** Intent-based interaction makes users describe outcomes in prose; many users cannot
  articulate needs or lack vocabulary (recall vs. recognition), and most write short prompts.
- **Build:** Expose the parameters that change output most (scope/source, format, length, tone,
  style) as controls beside the input; show visual previews for styles instead of names; keep
  click/tap interaction for refinement. Make control state visible in the composer.
- **Review check:** Prompt box is the only way to set format, scope or style; style options
  listed by jargon names without previews; selected controls not reflected in the composer.
  Impact hint: major.
- **Evidence:** NN/g: [AI: First New UI Paradigm in 60 Years](https://www.nngroup.com/articles/ai-paradigm/)
  (2023) — intent-based outcome specification reverses locus of control; predicts hybrid UIs
  keeping GUI elements (its "about half the population" articulation estimate cites no named
  study — do not reuse as a number). NN/g: [Overcoming the Articulation Barrier … Hybrid
  Interfaces](https://www.nngroup.com/articles/ai-articulation-barrier/) (2023) — GUI controls
  reduce memory load; thumbnails let users pick styles they cannot name. Cross-check:
  [Shape of AI](https://www.shapeof.ai/) — `agrees` (whole "Tuners" category: modes, parameters,
  preset styles, filters); [HAX G7 Support efficient invocation](https://www.microsoft.com/en-us/haxtoolkit/library/)
  — `agrees`.
- **Confidence:** `consensus`

### AI-05 Offer specific, curated, one-click prompt suggestions on empty state
- **Rule:** On an empty AI input, show a small set of curated, specific, clickable use-case
  suggestions that represent real capabilities and are easy to dismiss.
- **Why:** New users face a blank field without a model of what the tool can do; specific
  examples teach capability and let users judge relevance; vague examples cannot be evaluated.
- **Build:** Pills for short prompts near the input; cards for longer/specialized prompts;
  carousel or example library (prompt + resulting output) for complex tools. Curate manually;
  personalize for active users from context (current page, product, history). One-click insert
  into the composer (editable) rather than auto-submit when the prompt needs details. Randomize
  order in analytics experiments to separate placement bias from content.
- **Review check:** No suggestions on empty state; suggestions that are generic ("Help me write
  something"), auto-generated without curation, or that auto-submit a guess the user did not
  intend; demo examples that return instant, idealized results not representative of real use.
  Impact hint: minor (major for novice-facing products).
- **Evidence:** NN/g: [Prompt Suggestions](https://www.nngroup.com/articles/prompt-suggestions/)
  (2025) — three types (use-case, autocomplete, follow-up). NN/g: [Designing Use-Case Prompt
  Suggestions](https://www.nngroup.com/articles/designing-use-case-prompt-suggestions/) (2025) —
  specific over vague, manual curation, pills/cards/libraries, account for placement bias.
  NN/g: [Designing AI Agents: 4 Lessons from Qwen](https://www.nngroup.com/articles/designing-ai-agents/)
  (2026) — auto-filled prompts for broad categories sent wrong requests; ask with options
  instead. Cross-check: [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (diverse predefined example inputs); [Shape of AI](https://www.shapeof.ai/) —
  `agrees` (Wayfinders: example gallery, suggestions, templates).
- **Confidence:** `consensus` (see Conflicts on broad vs specific examples)

### AI-06 Make suggestions and prompts match what the system can actually access and do
- **Rule:** Never suggest a prompt, capability or data source the AI cannot fulfil for this user
  right now; when a suggested path fails, provide a recovery action.
- **Why:** Suggestions are read as promises of capability; a suggestion that fails teaches users
  the tool is unreliable and they stop exploring.
- **Build:** Generate suggestions from the live capability/permission set (connected sources,
  current page, plan tier). On failure, say what is missing and offer "connect X" / "paste the
  info" / an alternative.
- **Review check:** Static suggestion list that references integrations or data not connected;
  suggestion that leads to "I can't do that". Impact hint: major.
- **Evidence:** NN/g: [The New Siri's Biggest Strength Is Not Intelligence](https://www.nngroup.com/articles/ai-assistant-context/)
  (2026) — suggested prompts should point only to searchable data and include a recovery path.
  NN/g: [New Users Need Support with Generative-AI Tools](https://www.nngroup.com/articles/new-AI-users-onboarding/)
  (2024) — a bot wrongly denying its own upload feature broke users' understanding. Cross-check:
  [HAX G1 Make clear what the system can do](https://www.microsoft.com/en-us/haxtoolkit/library/)
  — `agrees`; [Apple HIG: Machine learning](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/machine-learning.json)
  — `agrees` (suggest alternatives instead of empty results).
- **Confidence:** `consensus`

### AI-07 Offer relevant, distinct follow-up suggestions after answers
- **Rule:** After an answer, offer 2–4 clickable follow-ups that build on the conversation, differ
  meaningfully from each other and from the original question, and do not repeat ones the user
  ignored.
- **Why:** Follow-ups are the most used suggestion type; they reduce typing, support exploring
  (depth) and chiselling (breadth) behaviours, and can hold secondary details (progressive
  disclosure).
- **Build:** Mix depth follow-ups (define a term from the answer) and breadth follow-ups (adjacent
  facet). When the answer was "not found", offer follow-ups that relax constraints and produce a
  different result. Place directly under the latest answer.
- **Review check:** Follow-ups that paraphrase the user's question; identical results when
  clicked; promotional follow-ups; same ignored set repeated after every turn. Impact hint:
  minor.
- **Evidence:** NN/g: [Prompt Suggestions](https://www.nngroup.com/articles/prompt-suggestions/)
  (2025) — follow-ups most relevant type. NN/g: [The 6 Types of Conversations with Generative
  AI](https://www.nngroup.com/articles/AI-conversation-types/) (2023) — depth vs breadth
  follow-ups; near-identical results unhelpful. NN/g: [Prompt Controls in GenAI Chatbots](https://www.nngroup.com/articles/prompt-controls-genai/)
  (2024) — Perplexity showed 3 related questions; 77% of diary conversations had more than one
  exchange. NN/g: [10 Guidelines for … Site's AI Chatbots](https://www.nngroup.com/articles/ai-chatbots-design-guidelines/)
  (2026) — avoid repeating ignored follow-ups. Cross-check: [Shape of AI](https://www.shapeof.ai/)
  — `agrees` (Follow up pattern). The "2–4" count is a synthesis of observed examples (3 in
  Perplexity, ChatGPT's 3 pills) — no source states an optimum.
- **Confidence:** `consensus` (count is unsourced as an optimum)

### AI-08 Ask clarifying questions only when the answer changes the outcome — with inline controls
- **Rule:** Ask for missing context only when plausible interpretations lead to different results
  or actions, and ask through inline structured controls (choices + "something else" + skip),
  capped in number and prefilled from known data.
- **Why:** Users write short prompts and rarely volunteer context, yet typing answers to text
  questions is tedious; unnecessary questions delay the answer.
- **Build:** One question at a time, multiple-choice with a write-in option and a skip; cap the
  sequence (Claude's widget shows at most 4); prefill from profile/memory. For agents, ask before
  starting a long run, not midway. If the request is clear, answer directly.
- **Review check:** Clarifying questions rendered as a prose list the user must answer by typing;
  no skip; unbounded question chains; agent starts a long task on an ambiguous request without
  asking; questions asked when the answer would not change. Impact hint: major.
- **Evidence:** NN/g: [The Most Exciting Development in GenUI: Buttons and Checkboxes](https://www.nngroup.com/articles/genui-buttons-and-checkboxes/)
  (2026) — inline controls, limit questions, skip and write-in, prefill. NN/g: [The 5 Qualities of
  Site-Specific AI Chatbots](https://www.nngroup.com/articles/dimensions-of-ai-chatbots/) (2026)
  — ask only when answers change the response. NN/g: [Less Chat, More Answer](https://www.nngroup.com/articles/less-chat-more-answer/)
  (2026) — ask sparingly. NN/g: [Information Foraging with Generative AI](https://www.nngroup.com/articles/generative-ai-diary/)
  (2023) — users expected clarifying questions; bots asked in 16 of 425 conversations (3.76%).
  NN/g: [Initial Impressions of ChatGPT's Agent](https://www.nngroup.com/articles/impressions-chatgpt-agent/)
  (2025) — agent did not ask about budget/cuisine before researching. Cross-check: [HAX G10 Scope
  services when in doubt](https://www.microsoft.com/en-us/haxtoolkit/library/) — `agrees`;
  [Smashing: Designing For Agentic AI](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/)
  — `agrees` (Escalation Pathway: specific clarifying question with candidate options).
- **Confidence:** `consensus`

### AI-09 Label AI prompt controls with standard icons plus text, clear names and functional grouping
- **Rule:** Every AI control (regenerate, copy, edit, mode, attach, focus/scope) must have a
  standard icon with a visible label or tooltip, a descriptive (not branded/whimsical) name, and
  be grouped by function.
- **Why:** New AI users lack mental models; unlabeled or novel icons and vague names hide
  capabilities; long mixed lists bury useful features.
- **Build:** Name by effect ("Search only academic sources", not "Deep Focus"); group into input
  tuning vs output actions; state limits (file size/type) at the control, before upload.
- **Review check:** Icon-only AI actions without aria-label/tooltip; branded mode names with no
  description; plugin/tool list longer than ~10 ungrouped items; file limits reported only after
  upload. Impact hint: minor (major when it hides a core capability).
- **Evidence:** NN/g: [Prompt Controls in GenAI Chatbots](https://www.nngroup.com/articles/prompt-controls-genai/)
  (2024) — standard icons with labels, clear names, grouping (a 10–15 item mixed hub hid
  features), conventions (10MB limit shown only after upload). Cross-check:
  [Shape of AI: Iconography](https://www.shapeof.ai/patterns/iconography) — `agrees` (pair icons
  with text labels, familiar metaphors, consistency).
- **Confidence:** `consensus`

### AI-10 Answer first; cut small talk and filler
- **Rule:** The first sentence of an AI answer must answer the question; omit greetings,
  flattery, restating the question and generic preambles; put extra context behind follow-ups or
  expanders.
- **Why:** Users scan for the answer and stop reading early; filler pushes the answer down and
  costs attention, and key limitations buried in paragraph two are missed.
- **Build:** System prompt / response template: answer → key detail → optional "more" (truncated
  pyramid). If the bot cannot help, say so in the first sentence with the next step. Give specific
  answers, and estimated ranges when exact values are unavailable.
- **Review check:** Responses opening with "Great question!", restatements or capability
  boilerplate; the answer or a blocking limitation appearing after the first paragraph; generic
  advice where a specific answer was possible. Impact hint: major.
- **Evidence:** NN/g: [Less Chat, More Answer](https://www.nngroup.com/articles/less-chat-more-answer/)
  (2026) — 9-participant study of 8 site chatbots; users wanted no small talk; one user stopped
  after the first sentence and missed a limitation in paragraph two. NN/g: [Humanizing AI Is a
  Trap](https://www.nngroup.com/articles/humanizing-ai/) (2026) — no personalized pleasantries.
  Cross-check: [Microsoft Design: UX design for agents](https://microsoft.design/articles/ux-design-for-agents/)
  (2025) — `agrees` (concise responses, "learn more" for detail).
- **Confidence:** `consensus`

### AI-11 Format long answers for scanning
- **Rule:** Keep paragraphs to 2–3 short sentences and use lists, bold key terms, headers and white
  space (tables for comparisons) for any multi-step or multi-item answer — but do not pad short
  answers with bullet lists.
- **Why:** Walls of unformatted text overwhelm users, especially while streaming; well-structured
  long answers are acceptable because they are scannable. Over-bulleting with thin content reads
  as padding.
- **Build:** Render Markdown properly (lists, bold, headings, tables, code); numbered steps for
  procedures; images/diagrams in step-by-step or product answers. For short factual questions,
  return one or two sentences.
- **Review check:** Raw Markdown shown as text; paragraphs over ~3 sentences in long answers; a
  one-fact answer delivered as a bulleted essay; procedures not numbered. Impact hint: minor
  (major when the chat window fills with unformatted text).
- **Evidence:** NN/g: [Less Chat, More Answer](https://www.nngroup.com/articles/less-chat-more-answer/)
  (2026) — 2–3 sentence paragraphs; lists/bold/headers; bulleted Williams Sonoma answer scanned
  well; unformatted Ask MISSI paragraphs overwhelmed. NN/g: [Information Foraging with
  Generative AI](https://www.nngroup.com/articles/generative-ai-diary/) (2023) — bullet padding
  lacking detail; tables concise. NN/g: [10 Guidelines for … AI Chatbots](https://www.nngroup.com/articles/ai-chatbots-design-guidelines/)
  (2026) — include images. Cross-check: [Microsoft Design: UX design for agents](https://microsoft.design/articles/ux-design-for-agents/)
  — `agrees` (concise responses, visual aids).
- **Confidence:** `consensus`

### AI-12 Use in-place progressive disclosure instead of growing the transcript
- **Rule:** Let users expand/collapse extra detail inside an existing message (and collapse
  process traces by default) rather than generating new messages for every detail request.
- **Why:** Endless chat scroll makes it hard to track, compare and return to earlier content;
  each new message pushes prior content out of view.
- **Build:** Expanders on product cards, "show more" on long sections, collapsed tool/step logs
  with a one-line summary; a resizable or maximizable chat panel for rich content.
- **Review check:** Detail requests always produce a new full message; process logs expanded by
  default; fixed small chat window showing maps/tables/long lists. Impact hint: minor.
- **Evidence:** NN/g: [10 Guidelines for … AI Chatbots](https://www.nngroup.com/articles/ai-chatbots-design-guidelines/)
  (2026) — progressive disclosure in chat; resizable window. NN/g: [Accordion Editing and Apple
  Picking](https://www.nngroup.com/articles/accordion-editing-apple-picking/) (2023) — endlessly
  growing chat hampers comparing iterations. Cross-check: [Shape of AI: Stream of Thought](https://www.shapeof.ai/patterns/stream-of-thought)
  — `agrees` (collapse by default); [Luke Wroblewski: Many Agents, Many Views](https://www.lukew.com/ff/2165/many-agents-many-views)
  (2026) — `agrees` (dedicated views beat long threads).
- **Confidence:** `consensus`

### AI-13 Support targeted edits: point-to-select, direct editing and partial regeneration
- **Rule:** Let users edit AI output directly and select a part of an output to revise, expand or
  question, without re-prompting for the whole response.
- **Why:** Users repeatedly shorten/lengthen output (accordion editing) and copy/retype fragments
  to reference them (apple picking), both high-effort workarounds for missing selection and
  editing.
- **Build:** Inline "edit" on generated text; selection toolbar on highlighted text (rewrite,
  shorten, expand, explain, cite); numbered sections/steps as an interim reference mechanism;
  length/tone adjusters that act on a selection.
- **Review check:** Output is read-only; the only way to change a paragraph is a new prompt that
  regenerates everything; no way to reference a part of a previous answer except copy-paste.
  Impact hint: major for writing/creation tools, minor for Q&A.
- **Evidence:** NN/g: [Accordion Editing and Apple Picking](https://www.nngroup.com/articles/accordion-editing-apple-picking/)
  (2023) — 8-participant, 90-min study; recommends compartmentalized responses, direct editing,
  point-to-select. NN/g: [AI Chatbots Discourage Error Checking](https://www.nngroup.com/articles/ai-chatbots-discourage-error-checking/)
  (2025) — make parts of answers clickable for clarification. Cross-check: [Apple HIG: Generative
  AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (Edit/Undo/Retry/Adjust near generated content); [Shape of AI](https://www.shapeof.ai/)
  — `agrees` (Inline action, Expand, Restyle, Inpainting); [HAX G9 Support efficient
  correction](https://www.microsoft.com/en-us/haxtoolkit/library/) — `agrees`.
- **Confidence:** `consensus`

### AI-14 Make regeneration non-destructive and versioned
- **Rule:** Regenerate, retry and "try again" must keep previous outputs reachable (versions or
  branches) and make clear what will be replaced.
- **Why:** Generation is non-deterministic; a rerun can be worse than the original, and
  overwriting removes the user's comparison point and loses work they liked.
- **Build:** Version switcher (‹ 1/3 ›) on regenerated messages or a history list; restore/copy
  any version; optional steering on regenerate (shorter, more formal); offer 2+ meaningfully
  different variants when choice is the point (images, headlines). Mark any automatic retry
  after an error.
- **Review check:** Regenerate overwrites without history; canvas-wide regeneration with no undo;
  hidden automatic retries; variants that are near-duplicates. Impact hint: major.
- **Evidence:** NN/g: [Prompt Controls in GenAI Chatbots](https://www.nngroup.com/articles/prompt-controls-genai/)
  (2024) — regenerate/edit/modify controls ease follow-ups. NN/g: [Accordion Editing and Apple
  Picking](https://www.nngroup.com/articles/accordion-editing-apple-picking/) (2023) — need to
  compare iterations. Cross-check: [Shape of AI: Regenerate](https://www.shapeof.ai/patterns/regenerate)
  — `agrees` (preserve previous outputs; risks of overwrite and hidden retries);
  [Shape of AI: Controls](https://www.shapeof.ai/patterns/controls) — `agrees` (present new
  result as a version); [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (offer alternatives, undo); [Apple HIG: Machine learning](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/machine-learning.json)
  — `agrees` (diverse multiple options, most likely first).
- **Confidence:** `consensus`

### AI-15 Show specific progress for AI waits and keep a stop control available
- **Rule:** Acknowledge submission within 0.1 s, show a working indicator by 1 s, describe what the
  AI is doing in specific words for waits of 2–10 s, show measurable progress or step state for
  waits ≥10 s, and keep a Stop control in a fixed place for the whole run.
- **Why:** 1 s is the limit for uninterrupted flow and 10 s for holding attention; animated
  feedback raises tolerance for waiting (about 3× longer in the cited study); stopping a wrong
  run early saves time and cost.
- **Build:** Send button turns into Stop while generating; status text names the activity
  ("Searching 12 sources", "Summarizing your notes"), not "Thinking…"/"Processing…"; for long
  jobs, run in the background and let users keep working; distinguish time-to-first-output from
  time-to-complete. Avoid "don't click again" warnings — show the click registered.
- **Review check:** No visual change on submit; a generic spinner for >10 s; status text "Loading"
  with no specifics; stop control missing, moving, or disabled mid-run. Impact hint: major.
- **Evidence:** NN/g: [Response Times: The 3 Important Limits](https://www.nngroup.com/articles/response-times-3-important-limits/)
  (1993, updated 2014 — older than 2015, still NN/g's current reference) — 0.1/1/10 s limits;
  ≥10 s needs percent-done and a way to interrupt. NN/g: [Progress Indicators Make a Slow System
  Less Insufferable](https://www.nngroup.com/articles/progress-indicators/) (2014) — looped
  indicator 2–9 s, percent-done ≥10 s, ~3× longer willingness to wait (Nah 2004). NN/g:
  [Artificial Intelligence: Glossary](https://www.nngroup.com/articles/artificial-intelligence-glossary/)
  (2026) — latency measured to first output vs complete response; reasoning trades speed.
  Cross-check: [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (specific progress text, background generation); [Shape of AI: Controls](https://www.shapeof.ai/patterns/controls)
  — `agrees` (stop control stays in place and active until completion; pause; queue).
- **Confidence:** `consensus`

### AI-16 Stream without hijacking the reader's scroll position
- **Rule:** While a response streams, do not autoscroll the viewport past the start of the new
  message; anchor at its top and let the user scroll; for long answers, prefer chunked/structured
  reveal over a continuous text flood.
- **Why:** Users read from the beginning; autoscroll forces them to scroll back, and a long stream
  of text pouring in increases overload.
- **Build:** Pin scroll to the top of the new message once it exceeds the viewport; show a
  "jump to latest" affordance instead of forced scrolling; stop autoscroll as soon as the user
  scrolls manually; consider rendering structure (headings, list items) as complete blocks.
- **Review check:** `scrollIntoView`/scroll-to-bottom on every token; user cannot read the start of
  a long answer while it streams. Impact hint: major.
- **Evidence:** NN/g: [10 Guidelines for … AI Chatbots](https://www.nngroup.com/articles/ai-chatbots-design-guidelines/)
  (2026) — don't autoscroll during responses. NN/g: [Less Chat, More Answer](https://www.nngroup.com/articles/less-chat-more-answer/)
  (2026) — streaming long responses worsened overload. Cross-check: none of the cross-check
  sources addresses scroll behaviour during streaming; [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `nuance: endorses letting people refine and give feedback during generation (2026 update), implying interaction must remain possible mid-stream`.
- **Confidence:** `nngroup-only`

### AI-17 Replace generic disclaimers with contextual, actionable caveats
- **Rule:** Do not rely on a persistent generic "AI can make mistakes" footer; show plain-language
  caveats next to the output, tied to the specific risk (what to check), when errors are more
  likely or stakes are higher.
- **Why:** Constant generic notices become invisible (habituation); a caveat that names what to
  verify ("check dates") gives users an action.
- **Build:** Low-confidence or unsupported claims flagged inline; domain-specific warnings
  (medical, legal, financial, code); a short limitation statement during onboarding and near the
  input; link to details. Pair caveats with verification aids (AI-18), not instead of them.
- **Review check:** Only a footer disclaimer; disclaimer behind a help icon; no inline warning on
  high-stakes or low-confidence outputs; jargon ("may hallucinate"). Impact hint: major
  (critical in high-stakes domains).
- **Evidence:** NN/g: [AI Hallucinations: What Designers Need to Know](https://www.nngroup.com/articles/ai-hallucinations/)
  (2025) — avoid generic disclaimers; warn when inaccuracies are likelier; ChatGPT signalled
  uncertainty in 7 of 153 erroneous cases (CJR study). NN/g: [Explainable AI in Chat
  Interfaces](https://www.nngroup.com/articles/explainable-ai/) (2025) — plain-language
  disclaimers paired with an action, placed near input, introduced in onboarding. Cross-check:
  [Shape of AI: Caveat](https://www.shapeof.ai/patterns/caveat) — `agrees` (contextual over
  blanket, place next to output, don't rely on caveats); [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (tell people content may contain errors, avoid AI where hallucination could harm);
  [HAX G2 Make clear how well the system can do what it can do](https://www.microsoft.com/en-us/haxtoolkit/library/)
  — `agrees`.
- **Confidence:** `consensus`

### AI-18 Put citations next to the claim, deep-linked to the supporting passage
- **Rule:** For factual or source-based answers, attach each source to the specific claim it
  supports, visually distinct from the answer, with a descriptive label and a preview or deep link
  to the exact passage/timestamp.
- **Why:** Users rarely click citations and verification is costly; if checking requires hunting
  through a whole document, it does not happen. Claim-level, previewable citations lower the cost.
- **Build:** Inline numbered markers → hover/tap preview showing the quoted passage and source
  title/domain; deep links (`#:~:text=`, page anchors, timestamps); a sources panel for
  exploration; filters to exclude/add sources; say clearly when a source is missing or broken.
- **Review check:** Sources only as a list at the end; links to a homepage instead of the
  passage; labels like "Source" or "[1]" with no title; citations styled identically to body
  text; dead links not flagged. Impact hint: major.
- **Evidence:** NN/g: [Explainable AI in Chat Interfaces](https://www.nngroup.com/articles/explainable-ai/)
  (2025) — place sources next to claims, link to supporting section, descriptive labels.
  NN/g: [AI Chatbots Discourage Error Checking](https://www.nngroup.com/articles/ai-chatbots-discourage-error-checking/)
  (2025) — deep links/previews of referenced text. NN/g: [When Should We Trust AI?](https://www.nngroup.com/articles/ai-magic-8-ball/)
  (2024) — inline citations, source cards, timestamps. NN/g: [The UX of AI: Lessons from
  Perplexity](https://www.nngroup.com/articles/perplexity-henry-modisett/) (2024) — footnotes link
  claims to sources. Cross-check: [Shape of AI: Citations](https://www.shapeof.ai/patterns/citations)
  — `agrees` (match precision to task, hover previews, state missing sources); [PAIR:
  Explainability + Trust](https://pair.withgoogle.com/chapter/explainability-trust/) — `agrees`
  (make data sources visible at point of use).
- **Confidence:** `consensus`

### AI-19 Do not let citations or polish signal correctness; make verification cheap and prompted
- **Rule:** Design so that the presence of sources, confident tone and tidy formatting do not
  stand in for verification: flag unsupported claims, show how many/which sources back a claim,
  and for high-stakes outputs prompt users to check specific items.
- **Why:** Fluent, well-formatted output triggers a halo effect and automation bias; source links
  can reduce checking; in a diary study only ~22% of conversations were followed by verification.
- **Build:** "Not supported by sources" markers; source-count/quality indicators per claim;
  follow-ups such as "What could make this wrong?" instead of only "move on" prompts; generate
  long documents section by section for review; compare multiple generations and flag
  inconsistencies.
- **Review check:** Every claim shown with equal confidence; citation markers on claims the source
  does not support; no verification affordance on outputs that drive money/health/legal
  decisions. Impact hint: major.
- **Evidence:** NN/g: [AI Chatbots Discourage Error Checking](https://www.nngroup.com/articles/ai-chatbots-discourage-error-checking/)
  (2025) — halo effect, prompt critical thinking, generate in parts. NN/g: [AI
  Hallucinations](https://www.nngroup.com/articles/ai-hallucinations/) (2025) — source links can
  reduce verification; compare multiple responses. NN/g: [Information Foraging with Generative
  AI](https://www.nngroup.com/articles/generative-ai-diary/) (2023) — ~22% verification; warn on
  unsupported info. Cross-check: [Shape of AI: Citations](https://www.shapeof.ai/patterns/citations)
  — `agrees` (citations make summaries look authoritative); [PAIR: Explainability + Trust](https://pair.withgoogle.com/chapter/explainability-trust/)
  — `agrees` (calibrate trust, avoid over-trust); [NN/g Glossary](https://www.nngroup.com/articles/artificial-intelligence-glossary/)
  defines automation bias.
- **Confidence:** `consensus`

### AI-20 Show confidence only when it is calibrated and actionable; prefer categories
- **Rule:** Display model confidence only if it has been validated to correlate with correctness
  and changes what the user should do; prefer categorical labels or N-best alternatives over a
  lone percentage, and never show a single high score by itself.
- **Why:** Users over-trust single high numbers (NN/g cites ~75%+ as a risk point) and misread
  percentages; LLM self-reported confidence is generated text, not a statistic.
- **Build:** High/Medium/Low with defined cutoffs and an implied action per level; show
  alternatives when top candidates are close; ask for confirmation when confidence is low; use
  numbers only where users expect statistics (weather, polls) or experts need them.
- **Review check:** "98% confident" badge from LLM text; confidence shown without explanation of
  what to do; low-confidence results presented as prominently as high ones in proactive features.
  Impact hint: major.
- **Evidence:** NN/g: [AI Hallucinations](https://www.nngroup.com/articles/ai-hallucinations/)
  (2025) — numeric only when top predictions are close; avoid single high score; categories when
  numbers unreliable. Cross-check: [PAIR: Explainability + Trust](https://pair.withgoogle.com/chapter/explainability-trust/)
  — `agrees` (show only when it informs decisions; numeric with caution; N-best);
  [Apple HIG: Machine learning](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/machine-learning.json)
  — `agrees` (verify correlation, translate to concepts, numbers only when statistical);
  [Smashing: Designing For Agentic AI](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/)
  — `conflicts: recommends a simple confidence percentage plus visual cue on agent plans`.
- **Confidence:** `consensus` (one practitioner source diverges; see Conflicts)

### AI-21 Explain outputs with factual attributions, not simulated reasoning
- **Rule:** Explain why a result appeared by naming the inputs, rules or sources it is based on
  ("Because you set X", "Based on your last 3 orders", "From: policy doc §4"); do not present a
  step-by-step reasoning narrative as a faithful account of how the model decided.
- **Why:** Attributions build accurate mental models and let users correct inputs; displayed
  chain-of-thought is often a post-hoc rationalization that looks rigorous and inflates trust.
- **Build:** "Because…" lines on recommendations and agent actions, with links to change the
  underlying preference; partial explanations focused on what the user can act on; factual,
  non-emotional wording ("Because you've read mysteries", not "Because you love…").
- **Review check:** Recommendations with no "why"; explanations that are generic system
  descriptions; reasoning traces labelled as the model's "thinking" offered as justification.
  Impact hint: minor (major for consequential decisions).
- **Evidence:** NN/g: [Explainable AI in Chat Interfaces](https://www.nngroup.com/articles/explainable-ai/)
  (2025) — avoid step-by-step explanations implying certainty; use sources and limitations.
  NN/g: [Can Users Understand … Machine Learning?](https://www.nngroup.com/articles/machine-learning-ux/)
  (2018, reviewed 2024) — Netflix "Because you watched" helped; users treat opaque ML as black
  box. Cross-check: [HAX G11 Make clear why the system did what it did](https://www.microsoft.com/en-us/haxtoolkit/library/)
  — `agrees`; [Apple HIG: Machine learning](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/machine-learning.json)
  — `agrees` (attributions, factual not emotional); [Smashing: Designing For Agentic AI](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/)
  — `agrees` (Explainable Rationale: "because you set X, I did Y", no raw logs).
- **Confidence:** `consensus` for attributions; reasoning-trace display is `contested` (AI-28).

### AI-22 Do not humanize the AI beyond what the product's purpose requires
- **Rule:** For task tools, avoid human names, personas, emotional language, personalized
  pleasantries and claims of feelings; always make clear the user is dealing with software.
  Acknowledge a user's situation without asserting the AI feels anything.
- **Why:** Humanization raises expectations of human judgment and consistency, inflates trust,
  invites over-sharing of private data, and is associated with lower accuracy (warm-tuned models
  showed 10–30% higher error rates in the cited 2025 study).
- **Build:** Neutral product name or functional label; tone matched to context (serious for
  serious topics); first-person only for plain statements of capability/uncertainty ("I can't
  access your order history"); avoid "thinking…" style labels where a factual status works.
  Character selection or persona steps only if they change something users need.
- **Review check:** Chatbot with a human name and avatar and no AI label; "I'd love to help!"
  openers; persona picker in onboarding; "I feel" language. Impact hint: major in
  support/health/finance, minor elsewhere.
- **Evidence:** NN/g: [Humanizing AI Is a Trap](https://www.nngroup.com/articles/humanizing-ai/)
  (2026) — humanize only for relational products; cites warm-model error increase. NN/g:
  [Explainable AI in Chat Interfaces](https://www.nngroup.com/articles/explainable-ai/) (2025) —
  neutral factual wording. NN/g: [The 5 Qualities of Site-Specific AI Chatbots](https://www.nngroup.com/articles/dimensions-of-ai-chatbots/)
  (2026) — acknowledge the situation, don't claim feelings. NN/g: [New Users Need Support](https://www.nngroup.com/articles/new-AI-users-onboarding/)
  (2024) — character selection misled a user about output. Cross-check: [PAIR: Mental
  Models](https://pair.withgoogle.com/chapter/mental-models/) — `agrees` (always make clear it is
  an algorithm; match humanization to real abilities); [PAIR: Errors + Graceful Failure](https://pair.withgoogle.com/chapter/errors-failing/)
  — `nuance: recommends a humble, human tone when admitting mistakes`; [Shape of AI](https://www.shapeof.ai/)
  — `nuance: catalogues Name/Avatar/Personality as legitimate identifier patterns`.
- **Confidence:** `contested` (direction agreed; degree debated — see Conflicts)
- **Exceptions:** Companionship, tutoring, coaching and creative-collaboration products where
  relational qualities are the point.

### AI-23 Make AI features discoverable through standard placement and plain names
- **Rule:** Place AI entry points where users already look for that kind of help, with a visible
  plain-language text label, and surface them in context where the AI adds value; do not rely on
  invented brand names or icon-only buttons.
- **Why:** Users don't notice AI features that are small, unlabeled, branded or placed
  unconventionally, and don't experiment to find them; even useful features go unused.
- **Build:** Chat launcher bottom-right with a text label; AI section visually separated from core
  content; contextual entry points (e.g., on dense product/detail pages or after prolonged
  browsing) with a specific prompt; redundant entry (button + chat) for agentic tasks; persist the
  assistant across pages in multi-page tasks; one consolidated chat entry that hands off to humans.
- **Review check:** Launcher in a non-standard corner, icon-only, or coloured to blend in; AI
  suggestions styled identically to ordinary search suggestions and placed last; assistant that
  disappears on navigation; multiple competing chat widgets. Impact hint: major.
- **Evidence:** NN/g: [AI Discoverability: Amazon's Mistakes](https://www.nngroup.com/articles/discoverability-ai-amazon/)
  (2025) — no participant noticed Rufus until pointed out; none clicked an AI prompt suggestion
  unprompted. NN/g: [What Is Your Site's AI Chatbot for?](https://www.nngroup.com/articles/site-ai-chatbot/)
  (2026) — small icons, no labels, brand colours, inconsistent placement. NN/g: [10 Guidelines
  for … AI Chatbots](https://www.nngroup.com/articles/ai-chatbots-design-guidelines/) (2026) —
  consolidate chat, keep available across pages. NN/g: [Designing AI Agents: Qwen](https://www.nngroup.com/articles/designing-ai-agents/)
  (2026) — 5 of 6 participants defaulted to traditional apps; redundancy helps. Cross-check:
  [HAX G1/G7](https://www.microsoft.com/en-us/haxtoolkit/library/) — `agrees`;
  [Microsoft Design: UX design for agents](https://microsoft.design/articles/ux-design-for-agents/)
  — `agrees` (accessible, familiar patterns).
- **Confidence:** `consensus`

### AI-24 State capabilities and limits up front, specifically and in context
- **Rule:** The AI's first message/empty state must name the concrete tasks it handles (tailored
  to the current page), what it cannot do, and what data it can see; when asked something
  out-of-scope, say so plainly first and give the next step.
- **Why:** Vague welcomes ("I can help with anything") leave users guessing limits; users probe
  the bot about its own capabilities and are misled by wrong self-descriptions.
- **Build:** Opening message listing 3–5 specific tasks (count is a synthesis, not sourced), page
  awareness visible ("I can see this product's specs"); persistent scope statement; out-of-scope
  reply pattern: limit → reason (if useful) → alternative/handoff. Ensure the model accurately
  describes its own features.
- **Review check:** Generic greeting; capability list that overpromises; refusal buried after a
  workaround; bot denies a feature it has. Impact hint: major.
- **Evidence:** NN/g: [10 Guidelines for … AI Chatbots](https://www.nngroup.com/articles/ai-chatbots-design-guidelines/)
  (2026) — explain capabilities up front, make page awareness visible. NN/g: [What Is Your Site's
  AI Chatbot for?](https://www.nngroup.com/articles/site-ai-chatbot/) (2026) — vague welcomes
  wasted time. NN/g: [The 5 Qualities of Site-Specific AI Chatbots](https://www.nngroup.com/articles/dimensions-of-ai-chatbots/)
  (2026) — transparency about what it can/can't do and data handling. Cross-check: [HAX G1, G2](https://www.microsoft.com/en-us/haxtoolkit/library/)
  — `agrees`; [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (set clear expectations, known limitations up front); [PAIR: Mental Models](https://pair.withgoogle.com/chapter/mental-models/)
  — `agrees` (say plainly where AI falls short, avoid "magic" marketing).
- **Confidence:** `consensus`

### AI-25 Onboard to AI features briefly and in context
- **Rule:** Keep AI onboarding to the purpose and one or two key tips, delivered when the user
  reaches the relevant feature; avoid multi-step tutorials and modal pop-ups.
- **Why:** Long tutorials are skipped and pop-ups are dismissed (or mistaken for ads); tips shown
  before users understand the interface are wasted.
- **Build:** Name/label that states the function; inline tooltip at first use of a mode; a
  sentence on limits near the input; examples instead of instructions; low-risk, reversible first
  actions.
- **Review check:** Carousel tutorial before first use; modal explaining thumbs-up/down; prompt
  writing tips shown before the user has sent a message. Impact hint: minor.
- **Evidence:** NN/g: [New Users Need Support with Generative-AI Tools](https://www.nngroup.com/articles/new-AI-users-onboarding/)
  (2024) — 6-participant study; long tutorials skipped, feedback pop-up dismissed by most,
  contextual help recommended. Cross-check: [PAIR: Mental Models](https://pair.withgoogle.com/chapter/mental-models/)
  — `agrees` (onboard in stages, introduce features when relevant, low-risk experimentation);
  [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (brief tutorials, curated starting suggestions).
- **Confidence:** `consensus`

### AI-26 Label AI with text, not the sparkle icon alone
- **Rule:** Any sparkle/magic icon used for AI must be paired with a visible text label naming the
  specific action (e.g., "Summarize with AI"); use more specific icons for specific actions.
- **Why:** Sparkles are widely read as favourite/save, effects or "special", and in NN/g's studies
  no participant associated them with AI; generic "AI" marks don't tell users what will happen
  or what to double-check.
- **Build:** Icon + label on AI buttons; tooltip as fallback in dense toolbars; action-specific
  labels (Summarize, Rewrite, Generate image); consistent metaphor within the product; sparkles
  as an accent, not the sole signifier.
- **Review check:** Icon-only sparkle button; the same sparkle used for different AI actions;
  sparkle also used for "new"/promotions elsewhere in the product. Impact hint: minor (major if
  the only entry to a core feature).
- **Evidence:** NN/g: [The Proliferation and Problem of the Sparkles Icon](https://www.nngroup.com/articles/ai-sparkles-icon-problem/)
  (2024) — n=107 free association: 16.82% favourite/save, 16.82% visual effects, 11.22% special;
  none said AI; 73% link a star icon to saving. Cross-check: [Shape of AI: Iconography](https://www.shapeof.ai/patterns/iconography)
  — `agrees` (pair with labels, use sparkles sparingly); [Shape of AI: Disclosure](https://www.shapeof.ai/patterns/disclosure)
  — `agrees` (name the specific AI action, not a generic icon).
- **Confidence:** `consensus`

### AI-27 Disclose AI involvement and AI identity persistently; never imply human authorship
- **Rule:** Mark AI actors with a persistent "AI" label, mark AI-generated content where readers
  would otherwise assume human authorship, keep the label through handoffs, and never present AI
  output as written by a person.
- **Why:** Users who discover AI involvement late feel misled; in support contexts users need to
  know whether a human is present; disclosure obligations exist (EU AI Act transparency
  obligations from August 2026 per NN/g).
- **Build:** "AI" badge on bot messages and in the header; human agents visibly labelled after
  handoff; inline note or card on AI-written content; disclosure readable by screen readers
  (a machine-readable watermark alone does not count); decide extent per PACED (Policy, Audience,
  Context, Expectations, Degree).
- **Review check:** Bot with human name and no AI label; label disappears after first message;
  AI drafts sent under a person's name with no indication when the context expects human
  authorship; disclosure only as an image without alt text. Impact hint: major (critical where
  legally required).
- **Evidence:** NN/g: [When Should You Disclose AI Use? The PACED Framework](https://www.nngroup.com/articles/disclose-ai-paced/)
  (2026) — human-readable disclosure, proactive safer than exposure; 10 isolating studies found no
  consistent trust penalty. NN/g: [The 5 Qualities of Site-Specific AI Chatbots](https://www.nngroup.com/articles/dimensions-of-ai-chatbots/)
  (2026) — persistent AI label. Cross-check: [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (disclose; never imply human creation); [Shape of AI: Disclosure](https://www.shapeof.ai/patterns/disclosure)
  — `agrees` (label stays after handoff to human); [PAIR: Mental Models](https://pair.withgoogle.com/chapter/mental-models/)
  — `agrees`.
- **Confidence:** `consensus`

### AI-28 Show agent process as collapsible, state-labelled steps — separate from evidence and output
- **Rule:** For multi-step or agentic runs, show a collapsed-by-default activity trace where each
  step has a state (queued, running, awaiting approval, error, retried, done), keep proposed steps,
  completed actions and evidence visually distinct, and keep final output separate from the trace.
- **Why:** Users supervising long, costly runs need to monitor and intervene; mixing plan, action
  and evidence confuses what actually happened; verbose traces bury the result and can create
  unwarranted confidence.
- **Build:** Two regions (trace/instructions vs output), trace collapses to a summary when done;
  step labels in user language explaining why a step happens ("Searching your calendar to find
  free slots"); link outputs back to the step that produced them.
- **Review check:** Raw tool-call JSON as the primary display; trace expanded by default and
  pushing output out of view; no step states; "Searching websites" with no reason; plan items
  indistinguishable from completed actions. Impact hint: major for agents, minor for chat.
- **Evidence:** NN/g: [The New Siri's Biggest Strength…](https://www.nngroup.com/articles/ai-assistant-context/)
  (2026) — explain progress labels and answer sources. NN/g: [Initial Impressions of ChatGPT's
  Agent](https://www.nngroup.com/articles/impressions-chatgpt-agent/) (2025) — narrated steps,
  inconsistent source links. NN/g: [Explainable AI in Chat Interfaces](https://www.nngroup.com/articles/explainable-ai/)
  (2025) — `caution` on reasoning narratives. Cross-check: [Shape of AI: Stream of Thought](https://www.shapeof.ai/patterns/stream-of-thought)
  — `agrees` (collapse by default, steps as states, keep plan/execution/evidence distinct);
  [Microsoft Design: UX design for agents](https://microsoft.design/articles/ux-design-for-agents/)
  — `agrees` (current activity always visible); [Luke Wroblewski: Many Agents, Many Views](https://www.lukew.com/ff/2165/many-agents-many-views)
  (2026) — `agrees` (dedicated views over threads).
- **Confidence:** `contested` (showing *actions/steps* is consensus; showing *model reasoning
  text* is disputed — see Conflicts)

### AI-29 Preview the plan before costly or consequential agent runs
- **Rule:** Before an agent spends significant compute/time or changes external state, show a
  short plain-language plan (steps, scope, cost, permissions needed) that the user can approve,
  edit in place, or take over.
- **Why:** The cheapest moment to stop a wrong run is before it starts; agents given vague prompts
  proceed on wrong assumptions; plan review gives informed consent.
- **Build:** 3-way choice: Approve / Edit / Do it myself; edit individual steps instead of
  regenerating; collapse/skip option for experienced users on low-risk tasks; if execution
  deviates from the plan, update the plan and say why; show cost estimate for expensive runs.
- **Review check:** Long or external-effect agent task starts immediately from a vague prompt; plan
  shown as technical calls; plan cannot be edited; silent divergence between plan and execution.
  Impact hint: major.
- **Evidence:** NN/g: [Initial Impressions of ChatGPT's Agent](https://www.nngroup.com/articles/impressions-chatgpt-agent/)
  (2025) — agent should clarify before research; booking took 11 min vs ~2 min manually.
  NN/g: [A Concrete Definition of an AI Agent](https://www.nngroup.com/articles/definition-ai-agent/)
  (2026) — agents may need to ask before acting; oversight trades off against value. Cross-check:
  [Shape of AI: Action Plan](https://www.shapeof.ai/patterns/action-plan) — `agrees` (advisory vs
  contractual plans; edit in place; follow the plan); [Smashing: Designing For Agentic AI](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/)
  — `agrees` (Intent Preview with approve/edit/handle-myself); [Luke Wroblewski: Many Agents,
  Many Views](https://www.lukew.com/ff/2165/many-agents-many-views) — `agrees` (review plans
  visually before agents spend tokens).
- **Confidence:** `consensus`
- **Exceptions:** Quick, cheap, reversible actions (a search, a draft) — run directly.

### AI-30 Gate consequential agent actions with specific, risk-scaled confirmation
- **Rule:** Require explicit user approval before an agent performs an irreversible, external-
  facing, financial, data-sharing or overwrite action; scale friction to risk, and write the
  confirmation with the specific object, recipient, amount and consequence.
- **Why:** Errors in these actions cause real harm and often cannot be undone; but frequent,
  vague confirmations get rubber-stamped and add delay without oversight.
- **Build:** Confirmation listing exactly what will happen ("Send to 14 recipients", "Charge
  $42.10 incl. fees"), outcome-named buttons ("Send invitation" / "Keep editing"), no default on
  the dangerous option; lighter checks or after-the-fact review for reversible tasks; let users
  approve repeat actions ("don't ask again for this type") with that state visible and reversible;
  hand control to the user for payment and personal-data entry; notify via existing channels when
  an approval is pending so runs don't stall.
- **Review check:** Agent sends/buys/deletes/publishes without a gate; generic "Are you sure?";
  confirmation on every trivial step (habituation); approvals disabled with no visible indicator.
  Impact hint: critical (missing gate on irreversible/financial actions), major otherwise.
- **Evidence:** NN/g: [The New Siri's Biggest Strength…](https://www.nngroup.com/articles/ai-assistant-context/)
  (2026) — confirm high-cost actions such as sending a message even when usually right.
  NN/g: [Artificial Intelligence: Glossary](https://www.nngroup.com/articles/artificial-intelligence-glossary/)
  (2026) — human-in-the-loop counts only if the reviewer has information, time, expertise and
  authority; click-through confirmation is not oversight. NN/g: [Confirmation Dialogs Can Prevent
  User Errors](https://www.nngroup.com/articles/confirmation-dialog/) (2018, reviewed 2026) —
  reserve for serious consequences, specific wording, outcome-named buttons. NN/g: [The 3 Roles
  of Context for AI Agents](https://www.nngroup.com/articles/3-agent-context-roles/) (2026) —
  power users required approval for public-facing actions. Cross-check: [Apple HIG: Generative
  AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (don't automate destructive/hard-to-undo actions; confirm first); [Shape of AI:
  Verification](https://www.shapeof.ai/patterns/verification) — `agrees` (scale friction to risk,
  opt-outs, visible skipped verification, prompt notification).
- **Confidence:** `consensus`

### AI-31 Surface decision-critical facts before the agent commits
- **Rule:** Before an agent completes a purchase, booking or submission, show the full total
  (fees, minimums), key constraints (baggage, cancellation) and any substitution it made relative
  to the user's request.
- **Why:** Efficiency does not build trust when the information people normally use to decide is
  missing; users abandon the agent for a traditional app to get it.
- **Build:** Review step with itemized total and constraints in the same view as the approve
  button; explicit "Changed: 12:00 unavailable → 12:15" substitution notices; result counts when
  showing a subset of options (avoid one-at-a-time carousels for large sets).
- **Review check:** Unit price shown, total only after commit; substitutions not called out;
  carousel hides how many options exist. Impact hint: critical for money-moving flows, major
  otherwise.
- **Evidence:** NN/g: [Designing AI Agents: Qwen](https://www.nngroup.com/articles/designing-ai-agents/)
  (2026) — ¥1.6 item became ¥10.2 at checkout; missing baggage info caused abandonment; carousel
  hid availability. NN/g: [Initial Impressions of ChatGPT's Agent](https://www.nngroup.com/articles/impressions-chatgpt-agent/)
  (2025) — agent booked 12:15 instead of noon and warned the user; should surface menu and price.
  Cross-check: [Shape of AI: Verification](https://www.shapeof.ai/patterns/verification) —
  `agrees` (verify cost before costly runs); [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (confirm before purchases).
- **Confidence:** `consensus`

### AI-32 Keep agent actions auditable and undoable
- **Rule:** Record every agent action in a user-visible chronological log with status, and provide
  undo for each reversible action, stating the undo window when one exists.
- **Why:** Undo catches errors confirmations miss and reduces the anxiety that blocks delegation;
  background agents are otherwise invisible.
- **Build:** Activity timeline (successful / in progress / undone / failed); per-item Undo; "Undo
  available for N minutes" where actions become permanent; link each entry to its result and its
  "because" rationale (AI-21).
- **Review check:** Agent acts in the background with no log; no undo on reversible changes
  (edits, moves, drafts); undo exists but its expiry is not stated. Impact hint: major.
- **Evidence:** NN/g: [Confirmation Dialogs Can Prevent User Errors](https://www.nngroup.com/articles/confirmation-dialog/)
  (2018, reviewed 2026) — provide undo instead of or with confirmations. NN/g: [Agent Harness:
  Definition](https://www.nngroup.com/articles/agent-harness/) (2026) — harness can pause for
  human review before changes. Cross-check: [Smashing: Designing For Agentic AI](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/)
  — `agrees` (Action Audit & Undo; example "Undo available for 15 minutes"); [Microsoft Design:
  UX design for agents](https://microsoft.design/articles/ux-design-for-agents/) — `agrees`
  (background actions reviewable via dashboards/logs); [HAX G9](https://www.microsoft.com/en-us/haxtoolkit/library/)
  — `agrees`; [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (dismiss, revert, retry).
- **Confidence:** `consensus`

### AI-33 Let users stop, pause, redirect or take over at any point — with context on handoff
- **Rule:** During any agent run, provide stop, pause/resume (for long runs), the ability to add
  instructions mid-run, and a take-over path; when handing control to the user, show where the
  task stands and what to do next.
- **Why:** Users must be able to intervene when they see the agent going wrong; a handoff without
  situational awareness leaves users unable to continue.
- **Build:** Persistent Stop; Pause keeps progress; message queue for redirecting without
  stopping; "Take over" opens the live state (resizable browser/editor view) with a summary of
  completed and remaining steps; agent returns control for credentials, payment and personal data.
- **Review check:** No way to interrupt a running agent; stop discards all progress with no
  warning; takeover view unresizable or without status. Impact hint: major (critical if the run
  cannot be stopped).
- **Evidence:** NN/g: [Response Times: The 3 Important Limits](https://www.nngroup.com/articles/response-times-3-important-limits/)
  (1993/2014) — long operations need a clearly marked way to interrupt. NN/g: [Initial
  Impressions of ChatGPT's Agent](https://www.nngroup.com/articles/impressions-chatgpt-agent/)
  (2025) — handoff for personal details simple but view low-resolution, not resizable.
  Cross-check: [Shape of AI: Controls](https://www.shapeof.ai/patterns/controls) — `agrees`
  (stop, pause, queue); [PAIR: Errors + Graceful Failure](https://pair.withgoogle.com/chapter/errors-failing/)
  — `agrees` (handoff must give situational awareness and next steps; override options).
- **Confidence:** `consensus`

### AI-34 Let users set agent autonomy per task type, starting conservative
- **Rule:** Provide explicit autonomy levels (e.g., suggest only → propose plan → act with
  confirmation → act autonomously on pre-approved tasks) configurable per action type, defaulting
  to the lower levels for consequential actions, and show the current level.
- **Why:** Trust is built incrementally and differs by task (scheduling vs sending messages);
  all-or-nothing autonomy either over-burdens or over-exposes users.
- **Build:** Per-category settings in agent preferences; inline "Always allow for this type"
  on approvals; visible indicator when an agent is in autonomous mode; easy downgrade.
- **Review check:** Single global on/off for an agent that both drafts and sends; autonomy raised
  silently; no indicator of current mode. Impact hint: major for agents with external effects.
- **Evidence:** NN/g: [A Concrete Definition of an AI Agent](https://www.nngroup.com/articles/definition-ai-agent/)
  (2026) — designers must decide how much autonomy users have; heavy review reduces benefit.
  NN/g: [How Service Design Will Evolve with AI Agents](https://www.nngroup.com/articles/service-design-evolve-ai-agents/)
  (2025) — interactive assistants that seek approval keep users in control. Cross-check:
  [Smashing: Designing For Agentic AI](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/)
  — `agrees` (Autonomy Dial with four levels, per task type); [Shape of AI: Verification](https://www.shapeof.ai/patterns/verification)
  — `agrees` (opt-outs with visible state); [PAIR: Feedback + Control](https://pair.withgoogle.com/chapter/feedback-controls/)
  — `agrees` (people keep control of high-stakes/enjoyed tasks, delegate tedious ones);
  [HAX G17 Provide global controls](https://www.microsoft.com/en-us/haxtoolkit/library/) —
  `agrees`.
- **Confidence:** `consensus` (pattern converging; exact level taxonomy unsettled)

### AI-35 Request minimum data access, explain why before using it, and show what was searched
- **Rule:** Connect only the data sources a task needs, with active user permission; explain why
  personal data is used before displaying or using it; show which sources the AI searched, which
  it could not access, and how to fix gaps.
- **Why:** Users assume broader access than granted and abandon when personal data appears
  unexpectedly; a "not found" with no source list looks like the information doesn't exist.
- **Build:** Permission prompt naming the data and purpose with an active acknowledgment (not
  small grey text); reveal only the data needed per step (e.g., mask full address until
  checkout); "Searched: Calendar, Gmail · Not connected: Signal" line on answers with a
  connect/paste action.
- **Review check:** Full personal data displayed immediately after authorization; consent text
  that is easily scrolled past; answers with no indication of sources searched; no recovery path
  when a source is unavailable. Impact hint: major (critical for unconsented data use).
- **Evidence:** NN/g: [Designing AI Agents: Qwen](https://www.nngroup.com/articles/designing-ai-agents/)
  (2026) — full home address shown after authorization drove two participants away; require
  active acknowledgment, minimum data per step. NN/g: [The New Siri's Biggest Strength…](https://www.nngroup.com/articles/ai-assistant-context/)
  (2026) — show sources searched, explain gaps, offer fixes, connect deliberately. Cross-check:
  [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (minimum data, permission first, say what is sent to servers); [PAIR:
  Explainability + Trust](https://pair.withgoogle.com/chapter/explainability-trust/) — `agrees`
  (explain data scope, disclose gaps).
- **Confidence:** `consensus`

### AI-36 Carry confirmed context through the whole task and remember recent interactions
- **Rule:** Once the user has stated or confirmed a detail (location, recipient, constraint,
  preference), apply it to every later step and turn without asking again, and let users refer
  back to earlier turns easily.
- **Why:** Forgetting stated context forces repetition and produces wrong actions; in tests a
  confirmed route origin was lost before the final app.
- **Build:** Session state object for confirmed slots passed to every tool call; show active
  constraints as chips in the composer; check final action payload against confirmed details
  before execution.
- **Review check:** Agent's final action uses a default instead of a confirmed value; user has to
  restate preferences in the same session; saved preferences not passed to the model. Impact
  hint: major.
- **Evidence:** NN/g: [The New Siri's Biggest Strength…](https://www.nngroup.com/articles/ai-assistant-context/)
  (2026) — carry confirmed details through the task. NN/g: [Information Foraging with Generative
  AI](https://www.nngroup.com/articles/generative-ai-diary/) (2023) — bots forgot earlier context
  and location. NN/g: [Agent Harness: Definition](https://www.nngroup.com/articles/agent-harness/)
  (2026) — saved preferences help only if passed to the model. Cross-check: [HAX G12 Remember
  recent interactions](https://www.microsoft.com/en-us/haxtoolkit/library/) — `agrees`.
- **Confidence:** `consensus`

### AI-37 Make long-term memory visible, editable, scoped and erasable
- **Rule:** If the product remembers across sessions, show what is stored and how it is used,
  notify when something new is saved, let users edit/delete items and reset all memory in one
  step, scope memory to project/workspace where appropriate, and offer a memory-off mode.
- **Why:** Invisible memory erodes trust and can leak context between domains (personal into
  work); misremembered or overgeneralized facts distort later answers unless users can correct
  them.
- **Build:** "Memory updated" inline notice with a review link; memory manager listing items with
  edit/delete; "Reset memory"; per-project memory; incognito/temporary chat with an indicator that
  the session won't be saved; separate preferences (style) from facts about the user; retention
  rules per data type.
- **Review check:** Personalization based on past sessions with no visible memory store; no way to
  delete one remembered item; memory shared across unrelated workspaces by default; no ephemeral
  mode. Impact hint: major.
- **Evidence:** NN/g: [Context Architecture](https://www.nngroup.com/articles/context-architecture/)
  (2026) — make memory rules visible; scope session vs persistent memory; decide what to forget.
  NN/g: [The 3 Roles of Context for AI Agents](https://www.nngroup.com/articles/3-agent-context-roles/)
  (2026) — saved details carried across unrelated sessions. Cross-check: [Shape of AI:
  Memory](https://www.shapeof.ai/patterns/memory) — `agrees` (visibility, edit, one-step reset,
  scope, incognito); [PAIR: Feedback + Control](https://pair.withgoogle.com/chapter/feedback-controls/)
  — `agrees` (edit/erase past choices, reset to non-personalized); [Microsoft Design: UX design
  for agents](https://microsoft.design/articles/ux-design-for-agents/) — `agrees` (see and
  customize agent knowledge).
- **Confidence:** `consensus` (NN/g's own article stresses visibility more than edit controls;
  edit/delete detail comes from cross-checks)

### AI-38 Keep personalized and generated interfaces predictable
- **Rule:** When AI personalizes or generates UI, keep layout, navigation and control positions
  stable across sessions, compose from approved components within defined guardrails, and explain
  which user actions drive personalization.
- **Why:** Interfaces that change per session must be relearned; users cannot tell what inputs
  train the system and feel out of control or suspect intrusiveness.
- **Build:** Generated content in fixed slots ("must show / should show / never show" rules);
  approved component set; "Because you…" labels; announce significant behaviour changes and new
  capabilities; easy controls to sort, hide or give feedback on recommendations.
- **Review check:** Navigation order or control positions change between visits; generated
  screens using off-system components; no explanation of why items appear. Impact hint: major.
- **Evidence:** NN/g: [Generative UI and Outcome-Oriented Design](https://www.nngroup.com/articles/generative-ui/)
  (2024) — consistency and learnability risks; define guardrails. NN/g: [Can Users Understand …
  Machine Learning?](https://www.nngroup.com/articles/machine-learning-ux/) (2018, reviewed 2024)
  — 14-participant diary study; unclear inputs, be cautious changing UI between sessions.
  Cross-check: [HAX G14 Update and adapt cautiously, G16 Convey consequences, G18 Notify users
  about changes](https://www.microsoft.com/en-us/haxtoolkit/library/) — `agrees`; [NN/g
  Glossary](https://www.nngroup.com/articles/artificial-intelligence-glossary/) — genUI usually
  from approved components.
- **Confidence:** `consensus`

### AI-39 Collect lightweight, in-context feedback and say what it changes
- **Rule:** Provide optional thumbs up/down (and a path to detailed feedback) on AI outputs
  without interrupting the task, label options by their consequence where feedback steers
  behaviour, and acknowledge feedback by stating its scope and timing of effect.
- **Why:** Many AI errors are only fixable through user feedback; vague "dislike" gives users no
  sense of effect, and modal feedback requests are dismissed.
- **Build:** Inline rating controls under outputs; consequence-labelled options ("Suggest fewer
  like this"); confirmation "Thanks — you'll see fewer of these starting now"; never a pop-up
  explaining feedback buttons; ask for feedback when users repeatedly reject results.
- **Review check:** No feedback mechanism on AI output; feedback in a modal; feedback with no
  acknowledgment; promises of learning the system cannot keep. Impact hint: minor.
- **Evidence:** NN/g: [New Users Need Support…](https://www.nngroup.com/articles/new-AI-users-onboarding/)
  (2024) — pop-up explaining thumbs feedback dismissed by most. NN/g: [Can Users Understand …
  Machine Learning?](https://www.nngroup.com/articles/machine-learning-ux/) — the costlier a bad
  recommendation, the easier feedback should be. Cross-check: [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (voluntary, non-interrupting thumbs + detailed report); [Apple HIG: Machine
  learning](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/machine-learning.json)
  — `agrees` (consequence-labelled options, act immediately); [PAIR: Feedback + Control](https://pair.withgoogle.com/chapter/feedback-controls/)
  — `agrees` (acknowledge, communicate scope/timing); [HAX G15, G16](https://www.microsoft.com/en-us/haxtoolkit/library/)
  — `agrees`.
- **Confidence:** `consensus`

### AI-40 Recover from failures with a reason, a better request and an alternative
- **Rule:** When the AI cannot answer, blocks a request, or fails, state that plainly first, give
  a brief reason when it helps, suggest a reworded/narrower request or relaxed constraints, and
  offer an alternative path (manual flow, different source, human).
- **Why:** Dead-end refusals and empty results stall the task; users need a path forward, and
  lengthy workarounds before admitting inability waste time.
- **Build:** Failure template: "Can't X" → why (non-exploitable) → "Try: …" chips → fallback;
  example requests on blocked prompts; relaxed-constraint follow-ups when nothing matches; error
  states in plain language with a retry that preserves input.
- **Review check:** Generic "Something went wrong"; refusal with no next step; empty result set
  with no suggestions; failed generation that clears the user's prompt. Impact hint: major.
- **Evidence:** NN/g: [Less Chat, More Answer](https://www.nngroup.com/articles/less-chat-more-answer/)
  (2026) — state inability upfront, skip lengthy workarounds. NN/g: [The 6 Types of
  Conversations](https://www.nngroup.com/articles/AI-conversation-types/) (2023) — offer
  follow-ups that relax criteria. NN/g: [The 5 Qualities…](https://www.nngroup.com/articles/dimensions-of-ai-chatbots/)
  (2026) — explain limit, suggest what it can do. Cross-check: [Apple HIG: Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (explain how to get better results, suggest example requests, next step on
  failure); [PAIR: Errors + Graceful Failure](https://pair.withgoogle.com/chapter/errors-failing/)
  — `agrees` (explain why, suggest next step, safe alternatives, don't over-explain weaknesses).
- **Confidence:** `consensus`

### AI-41 Offer a human handoff on request and on signs of failure
- **Rule:** In support/service AI, connect to a human immediately when asked, and proactively
  offer escalation when the bot cannot answer, repair fails, or the user rephrases the same
  question repeatedly; carry the conversation to the human.
- **Why:** Users don't see bots as equal to human agents; blocked escalation damages trust more
  than over-eager escalation.
- **Build:** Always-available "Talk to a person"; frustration triggers (repeated rephrasing,
  explicit dissatisfaction); handoff message that states wait/channel; transcript passed to the
  agent; AI and human identities labelled.
- **Review check:** Bot loops or deflects when the user asks for a human; escalation hidden behind
  several turns; user must re-explain after handoff. Impact hint: critical (no path to human in
  support contexts), major otherwise.
- **Evidence:** NN/g: [The 5 Qualities of Site-Specific AI Chatbots](https://www.nngroup.com/articles/dimensions-of-ai-chatbots/)
  (2026) — handoff willingness. NN/g: [10 Guidelines for … AI Chatbots](https://www.nngroup.com/articles/ai-chatbots-design-guidelines/)
  (2026) — one entry point that hands off to humans. Cross-check: [Smashing: Designing For
  Agentic AI](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/)
  — `agrees` (Escalation Pathway to human review); [Shape of AI: Disclosure](https://www.shapeof.ai/patterns/disclosure)
  — `agrees` (make it easy to reach a person in sensitive areas).
- **Confidence:** `consensus`
- **Exceptions:** Personal productivity agents without a human service behind them — escalate to
  the user instead (AI-33).

### AI-42 Evaluate AI features on task success, trust calibration and correction effort
- **Rule:** Before and after launch, evaluate AI features with realistic task-based usability
  testing plus repeatable evals, measuring discoverability, task completion vs a non-AI baseline,
  over-trust (unverified errors accepted), correction/intervention effort, and abandonment points
  — not engagement alone.
- **Why:** AI quality varies by input and changes with model updates; engagement can rise while
  accuracy and usefulness fall (humanized, sycophantic models); users quietly revert to the old
  path.
- **Build:** Test with real participant tasks (not demo prompts) including failure conditions
  (disconnected tools, ambiguous requests, failed searches); log where users step in, correct,
  or give up; define success/failure thresholds in advance; regression evals on model swaps;
  check equity across user groups; analytics on suggestion clicks with randomized order.
- **Review check:** Launch criteria only "model works in demo"; metrics only DAU/messages sent;
  no eval suite; no comparison to the non-AI workflow. Impact hint: major.
- **Evidence:** NN/g: [A Concrete Definition of an AI Agent](https://www.nngroup.com/articles/definition-ai-agent/)
  (2026) — test whether agentic workflow beats nonagentic; watch for trust loss, intervention,
  giving up. NN/g: [Agent Harness: Definition](https://www.nngroup.com/articles/agent-harness/)
  (2026) — evaluate whole task incl. failure conditions; record correction effort. NN/g:
  [Humanizing AI Is a Trap](https://www.nngroup.com/articles/humanizing-ai/) (2026) — evaluate
  on accuracy/usefulness, not engagement. NN/g: [Sycophancy in Generative-AI Chatbots](https://www.nngroup.com/articles/sycophancy-generative-ai-chatbots/)
  (2024) — models reverse correct answers under "Are you sure?". NN/g: [When Should We Trust
  AI?](https://www.nngroup.com/articles/ai-magic-8-ball/) (2024) — research over-trust risk.
  Cross-check: [PAIR: User Needs + Defining Success](https://pair.withgoogle.com/chapter/user-needs/)
  — `agrees` (avoid narrow metrics, thresholds, second-order effects, equity); [Apple HIG:
  Generative AI](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json)
  — `agrees` (test out-of-scope/adversarial requests, retest on model change); [Smashing:
  Designing For Agentic AI](https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/)
  — `nuance: proposes concrete thresholds (plan acceptance >85%, reversion <5%, escalation 5–15%) that are the author's benchmarks, not empirical findings`.
- **Confidence:** `consensus`

## Conflicts and nuances
- **Visible reasoning traces (AI-21, AI-28).** NN/g (Explainable AI, 2025; Glossary, 2026) warns
  that step-by-step reasoning shown to users is often post-hoc and inflates trust, and recommends
  sources and limitation statements instead. Shape of AI (Stream of Thought), Luke Wroblewski
  (2025–26) and Microsoft Design (2025) endorse visible process traces for agents. Resolution
  used here: show *actions, tool calls, sources and step states* (verifiable events); collapse by
  default; do not frame model reasoning text as justification. Still unsettled.
- **First-person and human tone (AI-22).** NN/g's hallucination article (2025) recommends
  first-person uncertainty ("I'm not sure") as more effective than impersonal hedges; NN/g's
  Explainable AI (2025) and Humanizing AI (2026) push for neutral, non-anthropomorphic wording;
  PAIR advises a humble, human tone when admitting errors; NN/g's 5 Qualities (2026) wants
  emotional responsiveness by acknowledging the situation. Workable reading: first-person plain
  statements of capability and uncertainty are fine; personas, feelings, pleasantries are not.
- **Numeric confidence (AI-20).** NN/g, PAIR and Apple all caution against single numeric scores;
  Smashing (Yocco, 2026) recommends a confidence percentage on agent plans. Treat the Smashing
  advice as practitioner opinion; require calibration evidence before showing numbers.
- **Clarifying questions (AI-08).** 2023 diary data: users expected bots to ask (only 3.76% of
  conversations did); 2026 site-chatbot data: ask sparingly, users want answers. Both converge
  on "ask only when the answer changes the outcome"; agents should front-load questions before
  long runs (ChatGPT agent case).
- **Broad vs specific example prompts (AI-05).** NN/g 2024 (New Users) found broad prompts such
  as "Help me generate text" more useful than niche ones for novices; NN/g 2025 (Designing
  Use-Case Prompt Suggestions) says broad, generic prompts are rarely effective and specificity
  helps users judge relevance. Context flip: for first-run novices, broad capability categories;
  for active users and in-context suggestions, specific prompts.
- **Streaming (AI-15, AI-16).** Streaming reduces time-to-first-output (Glossary), yet NN/g 2026
  found long streamed answers overwhelming and autoscroll harmful. Stream, but anchor the scroll
  and keep answers short.
- **Oversight vs value (AI-29–AI-34).** NN/g (Definition of an AI Agent, 2026; ChatGPT Agent,
  2025) notes that heavy human review erodes the agent's benefit; the Glossary notes
  click-through confirmations are not real oversight. Hence risk-scaled gates and per-task
  autonomy, not blanket confirmations.
- **Chat vs GUI.** NN/g repeatedly argues chat is not the default (2024–2026) and genUI in chat is
  progressing via buttons/checkboxes (2026); Luke Wroblewski (2026) keeps chat for kicking off and
  redirecting work but moves oversight to dedicated views. Consensus: hybrid, with chat as one
  input among structured views.
- **Disclosure trust penalty (AI-27).** NN/g PACED (2026) reports no consistent trust penalty from
  disclosure across 10 isolating studies but strong negative reactions to platform-applied labels;
  Apple requires disclosure unconditionally. Disclosure is consensus; *how prominently* depends
  on context.
- **Sparkles (AI-26).** NN/g (2024) accepts sparkles "for now" with labels and predicts the need to
  flag AI will fade; Shape of AI recommends using sparkles sparingly and action-specific icons.
- **Site chatbots vs search.** For e-commerce and content sites, NN/g 2026 found chatbots slower
  than search/filters for browsing but valuable as expert guides for complex, personal questions
  — scope them to that role.
- **Practitioner metrics.** Smashing's numeric targets (e.g., reversion rate <5% disables a task's
  automation) are useful starting thresholds but are not research findings.

## Outdated or superseded advice
- **Users must learn to prompt better → system must elicit context.** NN/g 2023–2024 (Accordion
  Editing; Response Outlining, 2024) advised users to specify format/length in the first prompt.
  NN/g 2026 (GenUI Buttons and Checkboxes) shifts the burden to the system via inline structured
  questions. Build for elicitation; treat user-side prompt advice as education only.
- **Citations as the trust fix → citations can create false trust.** NN/g 2023 (Information
  Foraging) noted only Bing cited sources and recommended making verification easy; NN/g 2025
  (AI Hallucinations; Explainable AI) found source links can reduce verification and citations
  may be hallucinated or unsupportive. Citations must be claim-level, previewable and flagged when
  unsupported.
- **Generic "AI may make mistakes" disclaimers → contextual caveats.** Industry-standard footer
  disclaimers are judged ineffective by NN/g (2025) and Shape of AI (Caveat).
- **Show the chain of thought for transparency → caution.** Reasoning displays popularised in
  2024–2025 products are challenged by NN/g's Explainable AI (2025) and Glossary (2026), which
  note chain-of-thought is not guaranteed faithful.
- **Friendly personas → neutral tools.** Persona/character-led chatbots (2023 Chinese bots in
  NN/g's New Users study) are superseded by NN/g's Humanizing AI Is a Trap (2026).
- **"About half the population can't articulate prompts" (NN/g AI Paradigm, 2023)** rests on an
  unnamed literacy source; do not cite it as a measured figure.
- **Response-time limits (NN/g 1993/2014)** remain the basis but predate token streaming; NN/g's
  2026 Glossary adds the first-output vs complete-response distinction, and Apple's 2026 HIG
  update adds interaction during generation.
- **ML personalization study (NN/g 2018, reviewed 2024)** is pre-LLM but still the NN/g basis for
  explainable personalization; its findings align with Apple's 2023–2026 ML guidance.
- **HAX guidelines (2019)** predate LLM agents; they still map cleanly (G1, G2, G7–G12, G14–G18)
  but say nothing about plan preview, autonomy levels or audit logs, which come from 2025–2026
  sources.

## Review checklist (condensed)
1. Is the AI feature tied to a named user problem and labelled by its benefit, not "AI"? (AI-01)
2. Is the AI scoped to a task with structured inputs/outputs rather than a generic chat box? (AI-02)
3. Can the task still be completed without AI, and are search/filters untouched? (AI-03)
4. Are key parameters (scope, format, style) settable via controls beside the prompt? (AI-04)
5. Does the empty state show specific, curated, clickable suggestions that the system can fulfil? (AI-05, AI-06)
6. Do follow-up suggestions differ from each other and from the question? (AI-07)
7. Are clarifying questions asked only when needed, via inline choices with skip and write-in? (AI-08)
8. Do all AI controls have text labels/tooltips and descriptive names? (AI-09, AI-26)
9. Does each answer lead with the answer, without filler, and state inability first? (AI-10, AI-40)
10. Are long answers formatted (short paragraphs, lists, bold, tables) and short ones kept short? (AI-11)
11. Can users edit output directly and act on a selected part? (AI-13)
12. Does regenerate keep previous versions reachable? (AI-14)
13. Is there submit feedback within 0.1 s, specific progress text, and a fixed Stop control? (AI-15)
14. Does streaming leave the scroll anchored at the start of the new message? (AI-16)
15. Are caveats contextual and next to outputs rather than only a footer disclaimer? (AI-17)
16. Are citations attached to claims, distinct, descriptive, and deep-linked/previewable? (AI-18)
17. Are unsupported claims flagged and verification prompted for high-stakes outputs? (AI-19)
18. Is any confidence display calibrated, categorical or N-best, never a lone high number? (AI-20)
19. Do recommendations/agent actions carry a factual "because" attribution? (AI-21)
20. Is the AI free of persona/feelings language and clearly identified as AI throughout? (AI-22, AI-27)
21. Is the AI entry point in a standard place with a text label and present across pages? (AI-23)
22. Does the first message state concrete capabilities, limits and visible context? (AI-24)
23. Is agent progress shown as collapsible, state-labelled steps separate from output? (AI-28)
24. Is a plan shown for approval/edit/takeover before costly or external-effect runs? (AI-29)
25. Do irreversible, financial, sharing and sending actions require specific confirmation, scaled to risk? (AI-30)
26. Are totals, fees, constraints and substitutions shown before the agent commits? (AI-31)
27. Is there an action log with undo and stated undo windows? (AI-32)
28. Can users stop, pause, redirect and take over with a status summary? (AI-33)
29. Can autonomy be set per task type, with the current level visible? (AI-34)
30. Is data access minimal, consented, explained, and are searched/missing sources shown? (AI-35)
31. Are confirmed details carried through to the final action? (AI-36)
32. Is memory visible, editable, resettable, scoped, with a memory-off mode? (AI-37)
33. Is personalized/generated UI stable across sessions and built from approved components? (AI-38)
34. Is there inline, non-modal feedback whose effect is acknowledged? (AI-39)
35. In support contexts, is a human reachable on request and on repeated failure? (AI-41)
36. Are there task-based usability tests and evals measuring over-trust and correction effort? (AI-42)

## Sources
NN/g
1. NN/g topic page: Artificial Intelligence — https://www.nngroup.com/topic/ai/ (index, 2026)
2. Designing AI Products and Features: Study Guide — https://www.nngroup.com/articles/designing-ai-study-guide/ (2026)
3. How AI Works and How Users Think About It: Study Guide — https://www.nngroup.com/articles/ai-functionality-study-guide/ (2026)
4. Overcoming the Articulation Barrier in Generative AI Using Hybrid Interfaces — https://www.nngroup.com/articles/ai-articulation-barrier/ (2023)
5. AI: First New UI Paradigm in 60 Years — https://www.nngroup.com/articles/ai-paradigm/ (2023)
6. Prompt Suggestions — https://www.nngroup.com/articles/prompt-suggestions/ (2025)
7. Designing Use-Case Prompt Suggestions — https://www.nngroup.com/articles/designing-use-case-prompt-suggestions/ (2025)
8. Prompt Controls in GenAI Chatbots: 4 Main Uses and Best Practices — https://www.nngroup.com/articles/prompt-controls-genai/ (2024)
9. Accordion Editing and Apple Picking: Early Generative-AI User Behaviors — https://www.nngroup.com/articles/accordion-editing-apple-picking/ (2023)
10. Generative UI and Outcome-Oriented Design — https://www.nngroup.com/articles/generative-ui/ (2024)
11. The Most Exciting Development in GenUI: Buttons and Checkboxes — https://www.nngroup.com/articles/genui-buttons-and-checkboxes/ (2026)
12. AI Chat Is Not (Always) the Answer — https://www.nngroup.com/articles/ai-chat-not-the-answer/ (2024)
13. AI Hallucinations: What Designers Need to Know — https://www.nngroup.com/articles/ai-hallucinations/ (2025)
14. AI Chatbots Discourage Error Checking — https://www.nngroup.com/articles/ai-chatbots-discourage-error-checking/ (2025)
15. Explainable AI in Chat Interfaces — https://www.nngroup.com/articles/explainable-ai/ (2025)
16. The Proliferation and Problem of the Sparkles Icon — https://www.nngroup.com/articles/ai-sparkles-icon-problem/ (2024)
17. AI Discoverability: Amazon's Mistakes — https://www.nngroup.com/articles/discoverability-ai-amazon/ (2025)
18. Less Chat, More Answer: Site AI Chatbots Need to Get to the Point — https://www.nngroup.com/articles/less-chat-more-answer/ (2026)
19. 10 Guidelines for Designing Your Site's AI Chatbots — https://www.nngroup.com/articles/ai-chatbots-design-guidelines/ (2026)
20. A Concrete Definition of an AI Agent — https://www.nngroup.com/articles/definition-ai-agent/ (2026)
21. Initial Impressions of ChatGPT's Agent: Successful, Shaky, and Slow — https://www.nngroup.com/articles/impressions-chatgpt-agent/ (2025)
22. Designing AI Agents: 4 Lessons from China's Qwen Agent — https://www.nngroup.com/articles/designing-ai-agents/ (2026)
23. Response Outlining with Generative-AI Chatbots — https://www.nngroup.com/articles/response-outlining/ (2024)
24. Sycophancy in Generative-AI Chatbots — https://www.nngroup.com/articles/sycophancy-generative-ai-chatbots/ (2024)
25. Humanizing AI Is a Trap — https://www.nngroup.com/articles/humanizing-ai/ (2026)
26. New Users Need Support with Generative-AI Tools — https://www.nngroup.com/articles/new-AI-users-onboarding/ (2024)
27. When Should You Disclose AI Use? The PACED Framework — https://www.nngroup.com/articles/disclose-ai-paced/ (2026)
28. The New Siri's Biggest Strength Is Not Intelligence — https://www.nngroup.com/articles/ai-assistant-context/ (2026)
29. Context Architecture — https://www.nngroup.com/articles/context-architecture/ (2026)
30. Can Users Understand Recommendations and Personalization Driven by Machine Learning? — https://www.nngroup.com/articles/machine-learning-ux/ (2018, reviewed 2024)
31. AI Features Must Solve Real User Problems — https://www.nngroup.com/articles/ai-user-value/ (2024)
32. The 3 Roles of Context for AI Agents — https://www.nngroup.com/articles/3-agent-context-roles/ (2026)
33. Information Foraging with Generative AI: A Study of 3 Chatbots — https://www.nngroup.com/articles/generative-ai-diary/ (2023)
34. Artificial Intelligence: Glossary — https://www.nngroup.com/articles/artificial-intelligence-glossary/ (2026)
35. Response Times: The 3 Important Limits — https://www.nngroup.com/articles/response-times-3-important-limits/ (1993, updated 2014)
36. Progress Indicators Make a Slow System Less Insufferable — https://www.nngroup.com/articles/progress-indicators/ (2014)
37. Confirmation Dialogs Can Prevent User Errors — If Not Overused — https://www.nngroup.com/articles/confirmation-dialog/ (2018, reviewed 2026)
38. How Service Design Will Evolve with AI Agents — https://www.nngroup.com/articles/service-design-evolve-ai-agents/ (2025)
39. The UX of AI: Lessons from Perplexity — https://www.nngroup.com/articles/perplexity-henry-modisett/ (2024)
40. Scope in Generative AI Features — https://www.nngroup.com/articles/scope-ai-features/ (2025)
41. When Should We Trust AI? Magic-8-Ball Thinking and AI Hallucinations — https://www.nngroup.com/articles/ai-magic-8-ball/ (2024)
42. What Is Your Site's AI Chatbot for? Users Can't Tell — https://www.nngroup.com/articles/site-ai-chatbot/ (2026)
43. Agent Harness: Definition — https://www.nngroup.com/articles/agent-harness/ (2026)
44. The 6 Types of Conversations with Generative AI — https://www.nngroup.com/articles/AI-conversation-types/ (2023)
45. The 5 Qualities of Site-Specific AI Chatbots — https://www.nngroup.com/articles/dimensions-of-ai-chatbots/ (2026)

Cross-check sources
46. Microsoft HAX Toolkit: Design Library (18 Guidelines for Human-AI Interaction) — https://www.microsoft.com/en-us/haxtoolkit/library/ (guidelines from Amershi et al., CHI 2019)
47. Microsoft Research: Guidelines for Human-AI Interaction (project page) — https://www.microsoft.com/en-us/research/project/guidelines-for-human-ai-interaction/ (2019)
48. Microsoft HAX Toolkit: AI Guidelines overview — https://www.microsoft.com/en-us/haxtoolkit/ai-guidelines/ (fetched; page did not list the guidelines, used only for phase names)
49. Google PAIR Guidebook: Explainability + Trust — https://pair.withgoogle.com/chapter/explainability-trust/ (undated)
50. Google PAIR Guidebook: Errors + Graceful Failure — https://pair.withgoogle.com/chapter/errors-failing/ (undated)
51. Google PAIR Guidebook: Feedback + Control — https://pair.withgoogle.com/chapter/feedback-controls/ (undated)
52. Google PAIR Guidebook: Mental Models — https://pair.withgoogle.com/chapter/mental-models/ (undated)
53. Google PAIR Guidebook: User Needs + Defining Success — https://pair.withgoogle.com/chapter/user-needs/ (undated)
54. Apple HIG: Generative AI (page data) — https://developer.apple.com/tutorials/data/design/human-interface-guidelines/generative-ai.json (2025, updated June 2026)
55. Apple HIG: Machine learning (page data) — https://developer.apple.com/tutorials/data/design/human-interface-guidelines/machine-learning.json (2023, updated June 2026)
56. The Shape of AI (Emily Campbell), pattern index — https://www.shapeof.ai/ (2025)
57. Shape of AI: Action Plan — https://www.shapeof.ai/patterns/action-plan
58. Shape of AI: Memory — https://www.shapeof.ai/patterns/memory
59. Shape of AI: Citations — https://www.shapeof.ai/patterns/citations
60. Shape of AI: Stream of Thought — https://www.shapeof.ai/patterns/stream-of-thought
61. Shape of AI: Controls — https://www.shapeof.ai/patterns/controls
62. Shape of AI: Regenerate — https://www.shapeof.ai/patterns/regenerate
63. Shape of AI: Caveat — https://www.shapeof.ai/patterns/caveat
64. Shape of AI: Iconography — https://www.shapeof.ai/patterns/iconography
65. Shape of AI: Verification — https://www.shapeof.ai/patterns/verification
66. Shape of AI: Disclosure — https://www.shapeof.ai/patterns/disclosure
67. Smashing Magazine: Designing For Agentic AI: Practical UX Patterns For Control, Consent, And Accountability (Victor Yocco) — https://www.smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/ (2026)
68. Microsoft Design: UX design for agents — https://microsoft.design/articles/ux-design-for-agents/ (2025)
69. Luke Wroblewski: Agent Orchestration UI — https://www.lukew.com/ff/2141/agent-orchestration-ui (2026)
70. Luke Wroblewski: Many Agents, Many Views — https://www.lukew.com/ff/2165/many-agents-many-views (2026)

Not fetched / no usable content
71. Google PAIR Guidebook index — https://pair.withgoogle.com/guidebook/ — not fetched (page returned only its title; chapter pages used instead)
72. Apple HIG: Generative AI (HTML) — https://developer.apple.com/design/human-interface-guidelines/generative-ai — not fetched (JavaScript-rendered; JSON data endpoint used instead)
