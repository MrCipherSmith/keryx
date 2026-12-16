# UX Evaluation and Review Methodology — UX Research Reference
Version: 0.1.0

Scope: How an agent should plan, run, and report a UX evaluation: choosing between inspection
(heuristic evaluation, expert review, cognitive walkthrough), user testing (qualitative,
think-aloud, task-based) and measurement (success rate, time on task, errors, SUS, SEQ,
benchmarking, competitive evaluation); how to rate severity; how to write actionable findings
(positive ones included); how to run an accessibility audit as a method; and what an
AI or agent-only review can and cannot conclude. In this file **Build** means "how to run the
method" and **Review check** means "how to judge whether a review was itself done well";
the impact hint rates the defect in the review, not in the product. The usability rules
themselves (heuristic content, WCAG criteria, forms, navigation, etc.) live in sibling files.
Corpus: 32 NN/g articles read, cross-checks: Baymard Institute (AI heuristic evaluations;
research methodology), GOV.UK Service Manual (moderated usability testing; analysing a research
session), W3C WAI (WCAG-EM; involving users; selecting evaluation tools), digital.gov
(usability), IxDF (cognitive walkthrough), Human Factors International (Straub 2004, five
users), Hertzum, Molich and Jacobsen 2014 (evaluator effect, IDEAS abstract), arXiv:
Guerino et al. 2025 (GPT-4o heuristic evaluation), Campos et al. 2025 (GenAI vs inspectors),
Zhong et al. 2025 (synthetic heuristic evaluation), Platt et al. 2025 (LLM reliability from
code), Seshadri et al. 2026 (LLM-simulated users), Speicher 2015 (ISO 9241-11 abstract only).
MeasuringU and the ISO 9241-11 text could not be fetched (403); their numbers appear here only
where an NN/g page reports them.
Researched: 2026-12

## Guidelines

### EVAL-01 Match the method to the question before evaluating
- **Rule:** State the question the evaluation answers (find problems, explain why, measure how much, compare) and pick the method that can answer it: inspection or qualitative testing to find and explain problems, quantitative testing or analytics to measure.
- **Why:** Each method produces a different kind of evidence. Inspection predicts problems; qualitative testing observes them and their causes; only quantitative studies estimate how many users are affected.
- **Build:** Qualitative (formative): about 5–8 users, insights rather than numbers. Quantitative (summative): usually 30 or more users, metrics such as completion rate, time, errors and satisfaction. Heuristic evaluation and accessibility evaluation sit in the "Test" phase next to usability testing and complement it.
- **Review check:** The report names its method and its question in the first lines. Flag any claim the method cannot support (prevalence from an inspection, a percentage from 5 users). Impact hint: major.
- **Evidence:** NN/g: [Quantitative vs. Qualitative Usability Testing](https://www.nngroup.com/articles/quant-vs-qual/) (2017) — qual explains why, quant answers how many and how much, with different sample sizes; NN/g: [UX Research Cheat Sheet](https://www.nngroup.com/articles/ux-research-cheat-sheet/) (2026) — methods by phase; heuristic evaluation complements testing. Cross-check: [GOV.UK: Using moderated usability testing](https://www.gov.uk/service-manual/user-research/using-moderated-usability-testing) — `agrees` (testing is for seeing whether people understand and complete tasks).
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-02 Label an agent-only review as an inspection, never as user research
- **Rule:** Present every finding from a review without real participants as a predicted problem from inspection, and never as observed user behavior, a user quote, or a user preference.
- **Why:** Inspection and AI-simulated "users" cannot produce behavioral data. Synthetic users have been shown to be over-optimistic and shallow, and they report experiences they never had.
- **Build:** Put a method line at the top of the report, for example: "Method: heuristic inspection by an AI agent of the running build and source; no participants." Use verbs such as "likely", "risk" and "may" for predicted impact. Reserve "users did" for observed sessions.
- **Review check:** Search the report for "users struggled", "users prefer", "participants", invented quotes, or persona narratives presented as data. Any of these in an agent-only review is a critical, because it misleads the decision-maker. Impact hint: critical.
- **Evidence:** NN/g: [Synthetic Users: If, When, and How to Use AI-Generated "Research"](https://www.nngroup.com/articles/synthetic-users/) (2024) — synthetic responses diverged sharply from real users; never present them as real findings; "UX without real-user research isn't UX." Cross-check: [Seshadri et al., Lost in Simulation](https://arxiv.org/abs/2601.17087) (2026) — `agrees`: LLM-simulated users shifted measured success by up to 9 percentage points depending on the model, miscalibrated difficulty, and were worst as proxies for AAVE and Indian English speakers.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-03 Scope the evaluation to a user group, top tasks and a device
- **Rule:** Before evaluating, write down the target user group, 3–10 top tasks, the platform or viewport, and what is out of scope.
- **Why:** Severity and relevance depend on who is doing what. Without a scope, evaluators drift into taste-based comments and miss task-blocking problems.
- **Build:** NN/g suggests narrowing heuristic evaluation to one task, section, user group or device type. For benchmarking, choose roughly 5–10 top tasks. State the build, URL or commit evaluated.
- **Review check:** Does the report state user group, tasks, device and build? Findings outside the stated scope, or a scope that is just "the whole app", reduce reliability. Impact hint: major.
- **Evidence:** NN/g: [How to Conduct a Heuristic Evaluation](https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/) (2023) — narrow the scope; NN/g: [7 Steps to Benchmark Your Product's UX](https://www.nngroup.com/articles/product-ux-benchmarks/) (2020) — 5–10 top tasks. Cross-check: [W3C WCAG-EM](https://www.w3.org/WAI/test-evaluate/conformance/wcag-em/) — `agrees`: step 1 is defining scope and goal.
- **Confidence:** consensus
- **Exceptions:** A quick sanity pass on a single new component can scope to that component's states.

### EVAL-04 Evaluate against a named heuristic set and cite the heuristic per finding
- **Rule:** Use an explicit, named set of heuristics (default: Nielsen's 10, plus domain guidelines) and tag every problem with the heuristic or guideline it violates.
- **Why:** A shared reference turns opinions into checkable claims and lets findings from different evaluators be merged.
- **Build:** Default set: visibility of system status; match with the real world; user control and freedom; consistency and standards; error prevention; recognition rather than recall; flexibility and efficiency; aesthetic and minimalist design; error recognition and recovery; help and documentation. Add domain sets (for example ecommerce or accessibility) when relevant.
- **Review check:** Each finding names a heuristic or guideline ID. Flag findings that say only "looks bad" or "I don't like". Impact hint: minor (major if most findings are untagged).
- **Evidence:** NN/g: [10 Usability Heuristics for User Interface Design](https://www.nngroup.com/articles/ten-usability-heuristics/) (1994, reviewed 2024) — broad rules of thumb; NN/g: [UX Expert Reviews](https://www.nngroup.com/articles/ux-expert-reviews/) (2018) — criticism must rest on principles, not taste. Cross-check: [Baymard research methodology](https://baymard.com/research/methodology) — `agrees`: its benchmark reviews score sites against weighted, research-derived standards used as review heuristics.
- **Confidence:** consensus
- **Exceptions:** Expert reviews may also draw on cognitive-psychology principles and the reviewer's experience (EVAL-11).

### EVAL-05 Walk the task as a user first, then judge
- **Rule:** Do a first pass that only completes the scoped tasks, then a second pass that inspects each step for violations.
- **Why:** Judging while learning the product mixes up "I don't know this product yet" with real problems, and it skips the flow-level view.
- **Build:** Time-box each evaluator to about 1–2 hours. Pass 1: complete tasks, note where you hesitated. Pass 2: per screen and step, record violations with location and an optional fix. For an agent: actually drive the running UI (click, type, submit, trigger errors, resize). Do not stop at reading source or one static screenshot.
- **Review check:** Does the report show that the evaluator exercised the flows (steps, states reached, error paths triggered)? A review built only from static screenshots or code reading should say so. Impact hint: major.
- **Evidence:** NN/g: [How to Conduct a Heuristic Evaluation](https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/) (2023) — two passes, 1–2 hours each. Cross-check: [Guerino et al. 2025](https://arxiv.org/html/2506.16345v1) — `agrees`: 9 of GPT-4o's 27 false positives were assumptions that a static screenshot cannot verify; the authors recommend supplying interaction context.
- **Confidence:** consensus
- **Exceptions:** Design-stage reviews of mockups, which must then mark interaction findings as unverified.

### EVAL-06 Use several independent evaluators, then aggregate
- **Rule:** Have 3–5 evaluators (or independent agent runs or lenses) find problems separately, without seeing each other's lists, then merge, deduplicate and discuss.
- **Why:** Any single evaluator finds only about a third of the problems, and different evaluators find different ones (the evaluator effect). Pooling raises coverage.
- **Build:** NN/g: a single evaluator found about 35% of problems on average. Use about 5 evaluators, never fewer than 3. In NN/g's cost model the benefit-to-cost ratio peaked at 4. Merge with an affinity diagram, then discuss agreement, disagreement and business impact. For an agent: run separate passes (for example per heuristic group, or per lens such as accessibility, content and flow), then merge and remove duplicates.
- **Review check:** Does the report say how many evaluators or passes, whether they were independent, and how duplicates were merged? A single-pass list presented as complete is a defect. Impact hint: major.
- **Evidence:** NN/g: [Theory of Heuristic Evaluations](https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/theory-heuristic-evaluations/) (1994, older than 2015) — 35% per evaluator, 3–5 evaluators; NN/g: [How to Conduct a Heuristic Evaluation](https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/) (2023) — independent work, then aggregation. Cross-check: [Hertzum, Molich, Jacobsen 2014](https://ideas.repec.org/a/taf/tbitxx/v33y2014i2p144-162.html) — `agrees`: 19 professionals each found about 32–33% of all problems from the same videos, and only 40–50% even of severe ones.
- **Confidence:** consensus
- **Exceptions:** None; when only one evaluator is available, say so and lower the stated confidence.

### EVAL-07 Treat a heuristic violation as a candidate, not a verdict
- **Rule:** Before reporting a violation, check whether the context or a deliberate trade-off justifies it, and drop or downgrade it if so.
- **Why:** Heuristics are guidelines, not laws. Some violations are the best available trade-off, for example a hamburger menu on small screens.
- **Build:** For each candidate, ask whether this hurts the scoped user on the scoped task, and whether there is a constraint (screen size, platform convention, regulation) that explains it. Record justified deviations as "accepted trade-off" rather than defects.
- **Review check:** Look for findings that are pure rule-matching (for example "no undo" on an idempotent action). A high count of context-free violations signals a mechanical review. Impact hint: minor.
- **Evidence:** NN/g: [How to Conduct a Heuristic Evaluation](https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/) (2023) — violations are not always problems. Cross-check: [Guerino et al. 2025](https://arxiv.org/html/2506.16345v1) — `agrees`: 15 of GPT-4o's false positives were "problem disagreements" and 3 were over-generalized.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-08 Rate severity on frequency, impact and persistence, using the 0–4 scale
- **Rule:** Give every finding a severity from 0–4 that combines frequency (how often it occurs), impact (how hard it is to overcome) and persistence (one-time or recurring), plus market impact where relevant.
- **Why:** Severity drives prioritization and release decisions. Ratings without stated factors are gut feel.
- **Build:** 0 = not a problem; 1 = cosmetic, fix if time allows; 2 = minor, low priority; 3 = major, high priority; 4 = catastrophe, fix before release. In keryx the 0–4 rating is recorded as the finding's user impact (4 → critical, 3 → major, 1–2 → minor); it does not set the review severity, which comes from the project's own rubric (specification §4.4). NN/g recommends fixing 3s and 4s before release.
- **Review check:** Does each finding carry a severity and a one-line reason naming the factors? Are critical actually task-stopping? Impact hint: major.
- **Evidence:** NN/g: [Severity Ratings for Usability Problems](https://www.nngroup.com/articles/how-to-rate-the-severity-of-usability-problems/) (1994, older than 2015) — factors and 0–4 scale. Cross-check: [Baymard methodology](https://baymard.com/research/methodology) — `nuance:` Baymard rates severity (Interruption, Disruptive, Harmful) and frequency (A Few to All) separately and combines them into importance (Detail, Impactful, Essential).
- **Confidence:** consensus
- **Exceptions:** Frequency cannot be measured in an inspection (EVAL-30). Estimate it and label it as an estimate.

### EVAL-09 Rate severity after discovery, and do not trust one rater
- **Rule:** Assign severity in a separate step after all problems are collected, ideally as the mean of several independent raters, and mark single-rater severities as low-confidence.
- **Why:** Evaluators hunting for problems rate badly. Individual severity judgments disagree widely, even among professionals.
- **Build:** Collect the merged problem list with enough description (and screenshots) for raters who did not find a problem. Each rater scores independently, in about 30 minutes. A mean of 3 raters is adequate for most purposes. For an agent: a separate severity pass over the merged list, repeated across runs, reporting disagreement.
- **Review check:** Was severity assigned during discovery by the same single pass? Are there findings where runs or raters disagreed, and are they flagged? Impact hint: minor.
- **Evidence:** NN/g: [Severity Ratings for Usability Problems](https://www.nngroup.com/articles/how-to-rate-the-severity-of-usability-problems/) (1994) — single-rater ratings are unreliable; mean of 3 is satisfactory. Cross-check: [Hertzum, Molich, Jacobsen 2014](https://ideas.repec.org/a/taf/tbitxx/v33y2014i2p144-162.html) — `agrees`: 24–30% of shared problems were rated critical by one professional and minor by another; [Platt et al. 2025](https://arxiv.org/html/2512.04262v1) — `agrees`: GPT-4o's severity matched exactly across its own repeated runs only 55.6–57% of the time.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-10 Use a cognitive walkthrough for learnability of new or unfamiliar flows
- **Rule:** For a first-time user flow that uses new or unconventional patterns, step through each action and answer the four walkthrough questions, and record any "no" as a failure point.
- **Why:** Heuristic evaluation is broad and analyst-centered. The walkthrough takes a novice's view and targets learnability step by step.
- **Build:** Define persona and task up front. At each step ask: (1) Will the user know this step moves them toward their goal? (2) Can they see or find the control? (3) Will they link the control's label or look to the outcome they want? (4) After acting, will they see progress? Summarize failure points at the end.
- **Review check:** Does a walkthrough report show all four answers per step, with the persona stated? Walkthroughs of conventional patterns (standard checkout) are low value. Impact hint: minor.
- **Evidence:** NN/g: [Evaluate Interface Learnability with Cognitive Walkthroughs](https://www.nngroup.com/articles/cognitive-walkthroughs/) (2022) — four questions, best for new or complex systems, not a substitute for testing. Cross-check: [IxDF: Cognitive Walkthrough](https://ixdf.org/literature/topics/cognitive-walkthrough) — `agrees` on the four questions; `nuance:` it covers only the tasks walked through, and evaluators familiar with the product miss issues.
- **Confidence:** consensus
- **Exceptions:** Familiar, convention-following flows.

### EVAL-11 Run an expert review as heuristics plus guidelines plus strengths
- **Rule:** In an expert review, check beyond the 10 heuristics (pattern guidelines, cognitive principles, platform conventions) and include a list of strengths with brief reasons.
- **Why:** An expert review is the more general form of heuristic evaluation. Its value is breadth, and the strengths list keeps teams from "fixing" what works.
- **Build:** Use a reviewer who did not create the design. Deliver a written report with problems ranked by severity or frequency, a recommendation per problem, and a strengths section.
- **Review check:** Is the reviewer independent of the design? Is there a strengths section? Impact hint: minor.
- **Evidence:** NN/g: [UX Expert Reviews](https://www.nngroup.com/articles/ux-expert-reviews/) (2018) — broader than heuristic evaluation, includes strengths, reviewer ideally not the designer. Cross-check: [Baymard methodology](https://baymard.com/research/methodology) — `agrees` in substance: guideline-based expert benchmarking against 815 standards.
- **Confidence:** consensus
- **Exceptions:** An agent reviewing code it just wrote is not independent; say so in the report.

### EVAL-12 Write each finding about the design, specifically, with its cause
- **Rule:** Each finding names the exact element and location, what in the design causes the problem, and the predicted user consequence; it never blames the user.
- **Why:** Vague findings ("registration was hard") are ignored or misfixed. Findings framed as user failure invite "that user was atypical".
- **Build:** Template: `[ID] [screen/route › element/selector] — [design cause] → [user consequence]. Heuristic: […]. Severity: n (reason). Evidence: […]. Recommendation: […].` Example from NN/g: "The register button had poor contrast and faded into the background" rather than "Registration was hard".
- **Review check:** Can a developer locate the element from the finding alone? Does it state a cause? Impact hint: major.
- **Evidence:** NN/g: [Making Usability Findings Actionable](https://www.nngroup.com/articles/actionable-usability-findings/) (2013, older than 2015) — be specific, focus on design, state cause. Cross-check: [NN/g: AI-Powered Tools for UX Research in 2023](https://www.nngroup.com/articles/ai-powered-tools-limitations/) — `agrees` (vague AI outputs such as "make information easily accessible" were not actionable). Independent cross-check: [GOV.UK: Analysing a research session](https://www.gov.uk/service-manual/user-research/analyse-a-research-session) — `agrees`: findings are short statements derived from grouped observations.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-13 Attach verifiable evidence and keep observation apart from interpretation
- **Rule:** Every finding carries evidence a reader can check (screenshot, selector, reproduction steps, session timestamp or clip), and the report separates what was seen from what it is taken to mean.
- **Why:** Unverifiable findings cannot be triaged and may drive costly wrong changes. Mixing interpretation into observation hides bias.
- **Build:** Store raw observations verbatim (what happened, the exact text). Write the interpretation as a separate field. For an agent: include the route or URL, viewport, state and steps, and a screenshot path or DOM selector.
- **Review check:** Pick 3 findings at random. Can each be reproduced from the evidence given? Impact hint: major.
- **Evidence:** NN/g: [AI-Powered Tools for UX Research in 2023](https://www.nngroup.com/articles/ai-powered-tools-limitations/) (2023) — tools that did not attribute findings to a session or timestamp were unverifiable. Cross-check: [GOV.UK: Analysing a research session](https://www.gov.uk/service-manual/user-research/analyse-a-research-session) — `agrees`: note what was seen or heard, not what it means; interpret later.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-14 Pair each problem with a suggested fix, or with "investigate"
- **Rule:** Give every problem a recommendation labeled as a suggestion. Where the fix is unclear, recommend the research that would resolve it.
- **Why:** Problems without direction stall. Mandated full redesigns distract from the finding.
- **Build:** One to three concrete options (move, rename, add state, change default). Small mockups are acceptable; full redesigns are not. "Unclear — test with 5 users on task X" is a valid recommendation.
- **Review check:** Does every finding at severity 2 or higher have a recommendation? Are recommendations specific (which element, which page) rather than generic? Impact hint: minor.
- **Evidence:** NN/g: [Making Usability Findings Actionable](https://www.nngroup.com/articles/actionable-usability-findings/) (2013) — recommendations as suggestions, no full redesigns. Cross-check: [GOV.UK: Analysing a research session](https://www.gov.uk/service-manual/user-research/analyse-a-research-session) — `agrees`: each finding group gets next actions (design ideas, new research questions, backlog stories).
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-15 Report positive findings
- **Rule:** Include a short list of what works well and should be kept, each with a reason.
- **Why:** Teams otherwise change working parts while fixing problems, and an all-negative report lowers trust and uptake.
- **Build:** 3–7 strengths tied to tasks or heuristics (for example "Inline validation on the email field prevents submit errors (H5)").
- **Review check:** Is there a strengths section with reasons? Impact hint: minor.
- **Evidence:** NN/g: [Making Usability Findings Actionable](https://www.nngroup.com/articles/actionable-usability-findings/) (2013) — include positive findings; NN/g: [UX Expert Reviews](https://www.nngroup.com/articles/ux-expert-reviews/) (2018) — list strengths; NN/g: [Design Critiques](https://www.nngroup.com/articles/design-critiques/) (2016) — discussing only negatives is a pitfall. Cross-check: none independent found.
- **Confidence:** nngroup-only
- **Exceptions:** A pure defect scan (for example a WCAG conformance audit) may omit them.

### EVAL-16 Group findings by flow or area, and surface the big picture first
- **Rule:** Organize findings by task flow, page or topic, and lead with cross-cutting structural issues before detailed fixes.
- **Why:** Teams own areas, and detail-only reports lead to band-aid fixes that leave a mismatched flow or information architecture in place.
- **Build:** Report order: method and limits (EVAL-30) → top 3–5 issues by severity → structural or flow-level issues → findings grouped by flow or page → strengths → open questions or research needed.
- **Review check:** Can a reader see the top issues within the first screen of the report? Is there at least a statement on flow or structure fit, or an explicit "none found"? Impact hint: minor.
- **Evidence:** NN/g: [Making Usability Findings Actionable](https://www.nngroup.com/articles/actionable-usability-findings/) (2013) — group findings; flag big-picture issues. Cross-check: [GOV.UK: Analysing a research session](https://www.gov.uk/service-manual/user-research/analyse-a-research-session) — `agrees`: cluster observations into themes by topic, journey stage, page or user type.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-17 Test qualitatively with about 5 users per distinct group, and iterate
- **Rule:** For a qualitative usability test, recruit about 5 representative users per distinct user group, run small rounds, and fix between rounds.
- **Why:** Problem discovery has steep diminishing returns. Iteration also checks whether fixes worked and exposes problems hidden behind earlier ones.
- **Build:** Formula from Nielsen and Landauer: problems found = N × (1 − (1 − L)^n), with an average L of 31%, so 5 users find about 85%. Prefer 3 rounds of 5 over 1 round of 15. For clearly different groups use about 5 per group. With overlapping groups, 3–4 per group can suffice. Quantitative studies need more (EVAL-22); card sorting needs at least 15 per group; eyetracking heatmaps need 39.
- **Review check:** Does a test plan or report state the sample per user group and the round number? Impact hint: major.
- **Evidence:** NN/g: [Why You Only Need to Test with 5 Users](https://www.nngroup.com/articles/why-you-only-need-to-test-with-5-users/) (2000, older than 2015) — formula, L = 31%, 85%; NN/g: [How Many Test Users in a Usability Study?](https://www.nngroup.com/articles/how-many-test-users/) (2012) — per-group guidance and exceptions; NN/g: [Usability Testing 101](https://www.nngroup.com/articles/usability-testing-101/) (2026) — about 5 per group for qualitative studies. Cross-check: [Straub, HFI: Enough is enough… but five probably isn't](https://humanfactors.com/newsletters/enough_is_enough.asp) (2004) — `contested` (see EVAL-18).
- **Confidence:** contested
- **Exceptions:** High-stakes or safety-critical products, and heterogeneous audiences (EVAL-18).

### EVAL-18 Do not treat 5 users as "found 85% of everything"
- **Rule:** Report a 5-user study as having found the most common problems for that group, not a stated share of all problems, and add users or rounds when the cost of a missed problem is high.
- **Why:** The 85% is an average that assumes problems affect about 31% of users. Individual 5-user samples vary widely, and rare problems or those that only some segments hit are often missed.
- **Build:** Faulkner's resampling (as reported by HFI): 5 users averaged 85% but ranged from about 100% down to 55%; 10 users averaged 95% with a minimum of 82%. Spool and Schroeder's first 5 users found 35% (as reported by HFI). Baymard sizes for problems hitting at least 14% of users with 20 participants. Use 10 or more per segment, or more rounds, for high-stakes flows.
- **Review check:** Flag reports that claim "we found N% of the issues" or "no issues remain" from one small round. Impact hint: major.
- **Evidence:** NN/g: [How Many Test Users in a Usability Study?](https://www.nngroup.com/articles/how-many-test-users/) (2012) — the answer to big systems is more studies, not more users per study. Cross-check: [Straub, HFI](https://humanfactors.com/newsletters/enough_is_enough.asp) (2004) — `conflicts:` one 5-user test is not enough; HFI's CEO recommends 12 per segment for routine tests; [Baymard methodology](https://baymard.com/research/methodology) — `nuance:` 20 participants to find about 95% of problems that occur for at least 14% of users.
- **Confidence:** contested
- **Exceptions:** None.

### EVAL-19 Write realistic, actionable tasks without interface words
- **Rule:** Phrase test and walkthrough tasks as real user goals that the participant performs, with needed details given and no names of menus, buttons or steps.
- **Why:** Tasks that name UI labels or describe steps turn the test into a scavenger hunt that measures reading, not findability. Asking people to describe what they would do yields inaccurate data.
- **Build:** "Buy a pair of shoes under $40" rather than "Use the Filter menu to set price". Several short tasks in logical order beat one long task. Pilot the tasks.
- **Review check:** Scan task text for exact UI labels, step instructions or leading hints. Impact hint: major (a leading task invalidates the result for that task).
- **Evidence:** NN/g: [Turn User Goals into Task Scenarios](https://www.nngroup.com/articles/task-scenarios-usability-testing/) (2014, older than 2015) — realistic, actionable, no clues. Cross-check: [GOV.UK: Using moderated usability testing](https://www.gov.uk/service-manual/user-research/using-moderated-usability-testing) — `agrees`: clear goal, believable, no hints, several smaller tasks; [NN/g: Methodological Problems Hiding in Your Research Tools](https://www.nngroup.com/articles/research-tool-problems/) (2026) — AI-generated tasks were leading or gave step-by-step navigation.
- **Confidence:** consensus
- **Exceptions:** Benchmark studies may fix exact tasks for comparability, but still without UI clues.

### EVAL-20 Facilitate think-aloud neutrally and sparingly
- **Rule:** Ask participants to think aloud, then stay mostly silent, prompt only to keep them talking, and never lead, help or explain the design.
- **Why:** Think-aloud exposes the user's mental model cheaply, but facilitator prompts bias behavior. Participants also filter what they say to seem competent.
- **Build:** Make clear the product, not the person, is being tested. Use neutral prompts ("What are you thinking?"). Use open questions only when the participant is stuck. Discard segments where the facilitator biased behavior. Think-aloud inflates task time, so do not mix it with timed benchmark tasks.
- **Review check:** In session notes or transcripts, look for facilitator hints, answers to "where is…?", or praise of the design. Impact hint: major.
- **Evidence:** NN/g: [Thinking Aloud: The #1 Usability Tool](https://www.nngroup.com/articles/thinking-aloud-the-1-usability-tool/) (2012, older than 2015) — benefits, biases, prompting; NN/g: [Success Rate](https://www.nngroup.com/articles/success-rate-the-simplest-usability-metric/) (2001, reviewed 2021) — think-aloud inflates task times. Cross-check: [GOV.UK: Using moderated usability testing](https://www.gov.uk/service-manual/user-research/using-moderated-usability-testing) — `agrees`: neutral instructions, think aloud, mostly stay quiet, interrupt sparingly.
- **Confidence:** consensus
- **Exceptions:** Retrospective probing after a timed task is acceptable.

### EVAL-21 Weigh each data point before turning it into a finding
- **Rule:** Before drawing a conclusion from a session observation, check it for authenticity, consistency, repetition, spontaneity, appropriateness and confounds, and weigh behavior above what participants say.
- **Why:** Statements made to please, prompted remarks, unrepresentative participants and task-order effects create false findings.
- **Build:** Tag observations by: behavior or statement; prompted or unprompted; how many participants; participant fit; possible confound (order, fatigue, wording). Prefer findings backed by repeated, unprompted behavior. Analyze soon after each round, with the observers present; GOV.UK budgets about 1 hour of analysis per 2 hours of sessions.
- **Review check:** Are findings that rest on one participant's opinion marked as such? Impact hint: minor.
- **Evidence:** NN/g: [6 Dimensions for Assessing Usability Data in Analysis](https://www.nngroup.com/articles/usability-data-in-analysis/) (2025). Cross-check: [GOV.UK: Analysing a research session](https://www.gov.uk/service-manual/user-research/analyse-a-research-session) — `agrees`: group analysis reduces bias; record observations verbatim first.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-22 Size quantitative studies for a stated margin of error, and report confidence intervals
- **Rule:** For any metric meant to be generalized, choose the sample from a target margin of error and confidence (default about 40 participants), and report every metric with its confidence interval.
- **Why:** Small samples give noisy estimates. Numbers from 5-user qualitative tests will almost never be statistically meaningful.
- **Build:** Binary metrics: 95% confidence and ±15% margin → about 40; ±20% → 21; 90% and ±15% → about 30. Continuous metrics (time, ratings) need about 47 at 95% and ±15% (assuming SD = 52% of the mean). Avoid margins above 20%. Use statistical tests to compare designs.
- **Review check:** Does every percentage or mean show n and an interval? Flag "70% success" from n = 5. Impact hint: major.
- **Evidence:** NN/g: [How Many Participants for Quantitative Usability Studies](https://www.nngroup.com/articles/summary-quant-sample-sizes/) (2021) — sample-size table; NN/g: [Beyond NPS: SUS, NASA-TLX, and the SEQ](https://www.nngroup.com/articles/measuring-perceived-usability/) (2018, reviewed 2026) — numbers from 5 users should not inform decisions. Cross-check: [Baymard methodology](https://baymard.com/research/methodology) — `agrees` in principle: its qualitative rounds explicitly do not aim for statistical conclusions; its surveys use 1,000 or more respondents. MeasuringU sample-size pages not fetched.
- **Confidence:** consensus
- **Exceptions:** Analytics at full population scale needs no sampling, but still needs tests for change over time.

### EVAL-23 Define task success before the session, and do not average success levels
- **Rule:** Write explicit success criteria (and partial-success levels if used) per task before testing, and report the percentage at each level rather than an averaged score.
- **Why:** Success rate is the bottom line of usability, but success defined after the fact is biased. Level codes are ordinal, so averaging them is invalid.
- **Build:** Levels such as complete success / success with minor issue / success with major issue / failure, with word labels. Report each level's percentage with a 95% confidence interval (adjusted Wald). Track error types separately. Collect time on task and errors alongside.
- **Review check:** Are success criteria written per task? Is there an averaged "success score" of 0.66? Impact hint: minor.
- **Evidence:** NN/g: [Success Rate: The Simplest Usability Metric](https://www.nngroup.com/articles/success-rate-the-simplest-usability-metric/) (2001, reviewed 2021); NN/g: [Usability Metrics](https://www.nngroup.com/articles/usability-metrics/) (2001) — success, time, errors, satisfaction. Cross-check: [digital.gov: Usability](https://digital.gov/topics/usability/) — `agrees` that success rate and satisfaction are core usability measures.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-24 Use SUS after the test and SEQ after each task, always next to performance data
- **Rule:** Measure perceived usability with unmodified standard questionnaires (SUS post-test, SEQ post-task), and never report them without behavioral metrics.
- **Why:** Questionnaires capture perception, not performance, and post-test ratings are skewed by the peak-end effect. Altered wording breaks comparability.
- **Build:** SUS: 10 items, score 0–100 (not a percentage). NN/g reports Sauro's average of 68 from about 500 studies; 80 or more is about the top 10%, 73 about the top 30%. SEQ: one 7-point difficulty item after each task, best for comparing tasks within your own product. NASA-TLX only for high-consequence workflows. UMUX-Lite (2-item SUS alternative) exists, but no source for its scoring was fetched this session, so verify before use.
- **Review check:** Was SUS wording or order changed? Is a SUS or SEQ number reported without success or time data, or from fewer than about 20 respondents? Impact hint: minor.
- **Evidence:** NN/g: [Beyond NPS: SUS, NASA-TLX, and the Single Ease Question](https://www.nngroup.com/articles/measuring-perceived-usability/) (2018, reviewed 2026). Cross-check: MeasuringU SUS and SEQ pages `not fetched` (403); [digital.gov: Usability](https://digital.gov/topics/usability/) — `agrees` on satisfaction as a usability measure but gives no benchmark.
- **Confidence:** nngroup-only (benchmarks attributed to Sauro via NN/g, not verified directly)
- **Exceptions:** In formative studies, a single satisfaction question followed by "why?" is enough.

### EVAL-25 Run benchmarking as a repeated program with a baseline
- **Rule:** Benchmark with the same top tasks, user group and 2–4 metrics each time, take a baseline before the redesign, and compare with statistical tests.
- **Why:** Single measurements cannot show change. Comparisons need identical conditions and enough data to tell real differences from noise.
- **Build:** 5–10 top tasks; mix a behavioral metric (success, time) with an attitudinal one (SUS, SEQ). Pilot first and log external factors (campaigns, seasonality). After a redesign, wait about 2–3 weeks for daily-use products and 4–5 weeks for weekly-use ones. Compare against your earlier version, competitors, industry figures or stakeholder targets.
- **Review check:** Are tasks and metrics identical to the baseline? Is a significance test or interval reported? Impact hint: major.
- **Evidence:** NN/g: [7 Steps to Benchmark Your Product's UX](https://www.nngroup.com/articles/product-ux-benchmarks/) (2020). Cross-check: [Baymard methodology](https://baymard.com/research/methodology) — `nuance:` Baymard's expert benchmark is relative to the current industry distribution (50% state-of-the-art definition, 50% site distribution), so scores drift as the field improves.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-26 Run competitive evaluations to learn, not to crown a winner
- **Rule:** Compare your design against 2–4 well-chosen competitors on the same key tasks, rotate order, and turn results into improvements for your own design.
- **Why:** Seeing how others solve the same problem reveals options and gaps. Contests and copying waste the effort.
- **Build:** Screen a wider set, then keep 2–4, including strong performers. In testing, give each participant only 2–3 sites and randomize pairings and order to limit learning effects. End with a direct comparison question. An expert competitive review (strengths, trends, gaps) is the cheaper option.
- **Review check:** Did the study rotate order? Are findings phrased as improvements for your design rather than a scoreboard? Impact hint: minor.
- **Evidence:** NN/g: [Competitive Usability Evaluations](https://www.nngroup.com/articles/competitive-usability-evaluations/) (2024). Cross-check: [NN/g: 7 Steps to Benchmark](https://www.nngroup.com/articles/product-ux-benchmarks/) — same source family; independent cross-check `not found` this session.
- **Confidence:** nngroup-only
- **Exceptions:** None.

### EVAL-27 Run design critiques against stated goals, with roles and scope
- **Rule:** In a critique, agree on scope, goals and user needs first, tie every comment to a goal, and balance strengths with problems.
- **Why:** Without goals, feedback becomes personal taste. Directives shut down discussion and push premature solutions.
- **Build:** Roles: presenter, critiquers (across disciplines), facilitator (rotated), recorder. Share the work in advance and keep sessions short. Use round-robin or quotas (for example two strengths and one improvement). Reframe "too red" as "does the color help the user complete the task?". Close with a summary and action items.
- **Review check:** Does each critique comment reference a goal or user need? Impact hint: minor.
- **Evidence:** NN/g: [Design Critiques: Encourage a Positive Culture](https://www.nngroup.com/articles/design-critiques/) (2016). Cross-check: [GOV.UK: Analysing a research session](https://www.gov.uk/service-manual/user-research/analyse-a-research-session) — `nuance:` it supports collaborative, recorded group sessions, but not critique specifically.
- **Confidence:** nngroup-only
- **Exceptions:** Approval-oriented design reviews follow EVAL-04 to EVAL-16 instead.

### EVAL-28 Audit accessibility with WCAG-EM steps, tools plus manual checks plus assistive technology
- **Rule:** Run an accessibility audit as: define scope and conformance target → explore → sample representative views → evaluate each against WCAG manually and with tools → report. Never report an automated scan as conformance.
- **Why:** Tools find only machine-checkable issues (for example missing alt) and cannot judge meaning (whether the alt text is useful). Conformance itself does not prove the product is usable for disabled people.
- **Build:** Target WCAG AA unless the scope says otherwise. Include structured and random samples of views. Check keyboard-only, screen reader and zoom by hand. Record steps for each failure. Where possible, include 1–2 assistive-technology users within normal test rounds, on their own devices.
- **Review check:** Does the report state the conformance target, the sample, the tools used, and which checks were manual? "0 axe errors = accessible" is a major defect. Impact hint: major.
- **Evidence:** NN/g: [Voodoo Usability](https://www.nngroup.com/articles/voodoo-usability/) (1999, older than 2015) — automated accessibility checks are a checklist, not a verdict; NN/g: [UX Research Cheat Sheet](https://www.nngroup.com/articles/ux-research-cheat-sheet/) (2026) — accessibility evaluation in the Test phase. Cross-check: [W3C WCAG-EM](https://www.w3.org/WAI/test-evaluate/conformance/wcag-em/) — `agrees` (5 steps; WCAG-EM 2 published July 2026 covers apps); [W3C: Selecting Web Accessibility Evaluation Tools](https://www.w3.org/WAI/test-evaluate/tools/selecting/) — `agrees`: tools assist but cannot determine accessibility; [W3C: Involving Users in Evaluating Web Accessibility](https://www.w3.org/WAI/test-evaluate/involving-users/) — `agrees`: conformance alone cannot determine accessibility; [GOV.UK: Using moderated usability testing](https://www.gov.uk/service-manual/user-research/using-moderated-usability-testing) — `agrees`: participants use their own assistive technology setups.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-29 Use AI or LLM evaluation only as a validated pre-screen
- **Rule:** Treat LLM-generated usability findings as candidates that a human (or a verification pass against the running product) must confirm one by one before they are reported or acted on.
- **Why:** Measured LLM evaluators both miss many expert-found problems and invent problems. Errors look as plausible as correct findings, so a reader cannot tell them apart.
- **Build:** Expected error profile from fetched studies: false positives of 17–24% of reports (Campos; Guerino); recall against experts from 21% (Guerino) to 41–43% (Campos). Strongest on visual and aesthetic, layout and wording; weakest on user control, flexibility and efficiency, recognition versus recall, multi-screen flows and IA fit. Combining human and AI findings gave the best coverage (inspectors + Gemini F1 0.861 vs 0.701 for inspectors alone). For each AI finding, reproduce it in the live UI and drop anything unverifiable.
- **Review check:** Was each AI finding verified, and is the verification recorded? Are there findings about behavior that a static view cannot show? Impact hint: major.
- **Evidence:** NN/g: [Demand Accuracy in Your AI Tools: Lessons from Baymard Institute](https://www.nngroup.com/articles/baymard-ai-tool-accuracy/) (2026) — GPT-4 about 20% accurate and found only 14% of real issues; a 2025 Microsoft study found 50–70%; AI catches surface issues (contrast, copy, spacing) and misses deep ones such as IA mismatch. Cross-check: [Baymard: AI Heuristic UX Evaluations with a 95% Accuracy Rate](https://baymard.com/research-articles/ai-heuristic-evaluations) (2025, updated 2026) — `agrees` (reports the Microsoft figures as 50/62/67/75%, where the 75% tool missed 13 of 16 expert issues); [Guerino et al. 2025](https://arxiv.org/html/2506.16345v1) — `agrees`; [Campos et al. 2025](https://arxiv.org/html/2510.17056v1) — `nuance:` each AI found more defects than any single inspector but had lower precision and recall than the inspector group; [Zhong et al. 2025](https://arxiv.org/abs/2507.02306) — `conflicts:` its synthetic evaluation found 73–77% of issues vs 57–63% for five experts, while struggling with multi-screen violations and some conventions.
- **Confidence:** contested
- **Exceptions:** Narrow, classification-style checks validated against human auditors (Baymard limits its tool to heuristics with 95% or higher documented agreement).

### EVAL-30 State what an agent-only review cannot conclude
- **Rule:** End every review without participants with an explicit limits section listing what it cannot establish, and the study that would.
- **Why:** Readers otherwise treat predicted problems as measured facts and skip the research that would catch what inspection misses.
- **Build:** An agent-only review **can** report: heuristic and guideline violations it reproduced in the running UI; missing states (empty, loading, error); inconsistencies; machine-checkable and manually checked WCAG failures; copy problems; predicted learnability failures (walkthrough). It **cannot** conclude: task success rates, time on task, satisfaction or SUS, how many users are affected (the frequency factor of severity), user preferences or priorities, whether a concept is wanted, whether the IA matches users' mental models, or how niche or diverse populations and assistive-technology users actually fare. For each open question, name the method (for example "5-user think-aloud on task X", "tree test", "40-user benchmark").
- **Review check:** Is there a limits section? Does any finding quietly assert one of the "cannot" items? Impact hint: major.
- **Evidence:** NN/g: [Accelerating Research with AI](https://www.nngroup.com/articles/research-with-ai/) (2024, reviewed 2026) — AI cannot observe behavior, so it should not moderate or analyze usability tests; interpretation and quality ownership stay human; NN/g: [Synthetic Users](https://www.nngroup.com/articles/synthetic-users/) (2024) — no behavioral data, cannot validate concepts or represent niche groups; NN/g: [UX Expert Reviews](https://www.nngroup.com/articles/ux-expert-reviews/) (2018) — inspection may miss what testing reveals. Cross-check: [W3C: Involving Users](https://www.w3.org/WAI/test-evaluate/involving-users/) — `agrees` for accessibility; [Seshadri et al. 2026](https://arxiv.org/abs/2601.17087) — `agrees`: simulated users misrepresent real performance across populations.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-31 Check run-to-run consistency of LLM evaluations
- **Rule:** When an LLM produces findings or severities, run it more than once (or use independent lenses), report which findings recur, and treat one-off findings as lower confidence.
- **Why:** LLM outputs are not deterministic. Even when the existence of an issue is moderately stable, severities vary, and consistency does not prove correctness.
- **Build:** At least 2–3 independent passes. Keep findings that recur or that are verified in the UI. Report severity disagreement. Platt et al. measured Fleiss' kappa of 0.50 for issue detection and 55.6–57% exact severity agreement across three GPT-4o runs.
- **Review check:** Does the report say how many passes ran and how findings were reconciled? Impact hint: minor.
- **Evidence:** NN/g: [How to Conduct a Heuristic Evaluation](https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/) (2023) — independent passes, then aggregation (NN/g's article on AI non-determinism was not fetched, so it is not cited). Cross-check: [Platt et al. 2025](https://arxiv.org/html/2512.04262v1) — `agrees`; [Guerino et al. 2025](https://arxiv.org/html/2506.16345v1) — `nuance:` single runs only; the authors call for testing across runs and model versions.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-32 Do not let AI write tasks or analyze sessions unreviewed
- **Rule:** Have a qualified human review every AI-drafted task, screener or interview question, and never analyze a usability session from transcripts alone.
- **Why:** AI tools produced leading tasks (exact site terms, step-by-step navigation) that novices did not catch. Transcripts omit the unnarrated actions where the problems occur.
- **Build:** Use AI for drafting, transcription, redaction, first-pass clustering and copyediting. Check every task against EVAL-19, and every analysis against the recordings or the interaction log.
- **Review check:** Do any tasks contain UI labels or steps? Are findings traceable to observed behavior, not only to spoken comments? Impact hint: major.
- **Evidence:** NN/g: [The Methodological Problems Hiding in Your Research Tools](https://www.nngroup.com/articles/research-tool-problems/) (2026); NN/g: [Accelerating Research with AI](https://www.nngroup.com/articles/research-with-ai/) (2024, reviewed 2026); NN/g: [AI-Powered Tools for UX Research in 2023](https://www.nngroup.com/articles/ai-powered-tools-limitations/) (2023). Cross-check: [Baymard: AI Heuristic UX Evaluations](https://baymard.com/research-articles/ai-heuristic-evaluations) — `agrees`: advises against LLMs as the main source for deciding UX changes.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-33 Use synthetic users only to generate hypotheses, and disclose them
- **Rule:** Use AI-simulated users only for orientation, piloting guides and drafting hypotheses, and label all such output as synthetic.
- **Why:** Synthetic users over-report success, list needs without priorities, cannot use the product, and degrade for niche or non-majority groups.
- **Build:** Allowed: domain orientation, likely topics, proto-personas marked as hypotheses, pilot runs of a study script (UXAgent-style). Not allowed: concept validation, priority ranking, success or satisfaction estimates, or any accessibility claim.
- **Review check:** Does any conclusion rely on synthetic-user output without real-user confirmation? Impact hint: critical if it drives a ship decision, otherwise major.
- **Evidence:** NN/g: [Synthetic Users](https://www.nngroup.com/articles/synthetic-users/) (2024). Cross-check: [Seshadri et al. 2026](https://arxiv.org/abs/2601.17087) — `agrees`.
- **Confidence:** consensus
- **Exceptions:** None.

### EVAL-34 Do not use countable proxies as usability verdicts
- **Rule:** Never conclude that a design is better or worse from automatic counts alone (clicks, steps, page weight, linter or scanner scores).
- **Why:** Counts miss meaning: an extra, clear click can raise success, and a passing scanner cannot judge whether a label makes sense.
- **Build:** Report counts as context next to a judgment grounded in tasks and heuristics. Response-time measurements are a valid automatic check.
- **Review check:** Flag findings like "reduce clicks from 4 to 3" with no task-success rationale. Impact hint: minor.
- **Evidence:** NN/g: [Voodoo Usability](https://www.nngroup.com/articles/voodoo-usability/) (1999, older than 2015) — the extra-click example; automated measures are dangerous as verdicts. Cross-check: [W3C: Selecting Evaluation Tools](https://www.w3.org/WAI/test-evaluate/tools/selecting/) — `agrees` for accessibility tooling.
- **Confidence:** consensus
- **Exceptions:** Efficiency benchmarks for expert, high-frequency tasks, where steps and time are the goal.

### EVAL-35 Do not present inspection as a substitute for testing
- **Rule:** Recommend usability testing (or name the test) for every severity 3–4 finding whose impact rests on a prediction about user behavior, and do not state that an inspected design is "usable".
- **Why:** Inspection and testing find overlapping but different problem sets. Agreement between any two evaluators is low, so inspection alone leaves an unknown remainder.
- **Build:** In the recommendations, mark each top issue "verified in UI" or "needs user validation", and propose the smallest study (for example a 5-user round on the affected task).
- **Review check:** Does the report claim overall usability ("the app is usable/intuitive") from inspection alone? Impact hint: major.
- **Evidence:** NN/g: [How to Conduct a Heuristic Evaluation](https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/) (2023) — cannot replace user research; NN/g: [Cognitive Walkthroughs](https://www.nngroup.com/articles/cognitive-walkthroughs/) (2022) — should not replace testing. Cross-check: [Hertzum, Molich, Jacobsen 2014](https://ideas.repec.org/a/taf/tbitxx/v33y2014i2p144-162.html) — `agrees` (large evaluator effect even with video evidence).
- **Confidence:** consensus
- **Exceptions:** Pure conformance checks (WCAG success criteria) that are directly verifiable.

## Conflicts and nuances
- **How good is LLM heuristic evaluation? Contested.** Low end: Baymard/NN/g report about 20% accuracy for GPT-4, which found only 14% of real issues; Guerino et al. (2025) found GPT-4o matched 21.2% of expert issues with 27 of 111 reports false. Middle: the Microsoft 2025 study (50–70% per NN/g, 50/62/67/75% per Baymard; the two sources disagree on the top figure); Campos et al. (2025) found precision of about 0.82 and recall of 0.41–0.43, with each AI beating any single inspector but not the group. High end: Zhong et al. (2025) report 73–77% coverage vs 57–63% for five experts. Explanations: different baselines (single expert vs expert group), screenshots vs live UI, and prompt design. Agreement across all of them: AI is complementary, needs per-finding validation, and is weak on control and flexibility, cross-screen and IA issues.
- **Five users.** NN/g (2000, 2012): 5 per group per round, then iterate. HFI/Faulkner: an average of 85% hides a range down to 55%; HFI recommends 12 per segment. Baymard uses 20 for problems affecting at least 14% of users. Both sides agree more rounds or segments beat a bigger single round; they disagree on whether one round of 5 is "enough".
- **Single evaluator vs group.** NN/g's 35% per evaluator (1994) is consistent with Hertzum et al. (2014, 32–33%). For an agent, this argues for several independent passes, but a team of agents sharing one model may share blind spots. That is untested in fetched sources.
- **Severity.** NN/g's 0–4 combined scale vs Baymard's separate severity × frequency → importance. In an inspection, frequency is a guess. Rate impact firmly, estimate frequency, and label it.
- **Context flips.** Cognitive walkthrough is high value for novel, first-use flows and low value for conventional patterns. A deviation from a heuristic can be correct on mobile (hamburger menu). SEQ is good for within-product task comparison but has limited external benchmarks.
- **Accessibility.** Conformance audits are necessary but not sufficient (W3C, NN/g). Findings from a few disabled participants cannot be generalized to everyone with that disability (W3C).

## Outdated or superseded advice
- **Quant sample size:** 20 users per design (NN/g Usability Metrics 2001; How Many Test Users 2012) → about 40 for 95% confidence and ±15% (NN/g Summary of Quant Sample Sizes 2021; Usability 101 2026).
- **AI research tools:** NN/g 2023 ("AI-Powered Tools for UX Research in 2023": text-only, no video input, vague) → superseded by "Accelerating Research with AI" (2024, reviewed 2026), which allows AI in planning, drafting and first-pass analysis, but still not in moderating or analyzing usability tests.
- **AI heuristic accuracy:** about 20% (GPT-4, Baymard's earlier test, reported 2025/2026) → 50–75% (Microsoft 2025) → 73–77% coverage in one 2025 study. Results are improving but still unreliable without validation; expect these figures to age quickly.
- **"AI gives only modest support for heuristic evaluation"** (NN/g AI as a UX Assistant, 2023 survey) → newer controlled studies (2025) show substantial recall and complementary value when combined with humans. The survey finding is dated.
- **Usability 101** (Nielsen 2012) replaced by the 2026 version, which keeps the 5-user qualitative baseline and adds the 40-user quantitative figure.
- **Heuristic evaluation how-to:** the 1994 theory article (cost-benefit, 35%) remains the numeric basis. The 2023 article adds the modern process (scope narrowing, practice round, digital whiteboards, affinity aggregation).
- **WCAG-EM 1.0 (2014)** → WCAG-EM 2 (July 2026), which extends the method to apps and other digital products.

## Review checklist (condensed)
1. Does the report state the method, the question, and whether real users were involved? (EVAL-01, EVAL-02)
2. Are the user group, top tasks, device and build stated? (EVAL-03)
3. Does every finding cite a heuristic or guideline? (EVAL-04)
4. Did the evaluator exercise the flows in a running UI, not only screenshots or code? (EVAL-05)
5. Were there 3 or more independent evaluators or passes, merged and deduplicated? (EVAL-06, EVAL-31)
6. Were context-justified deviations dropped or marked as trade-offs? (EVAL-07)
7. Does each finding have a 0–4 severity with a frequency, impact or persistence rationale, recorded as user impact separately from the review severity? (EVAL-08)
8. Was severity rated after discovery, with rater or run disagreement flagged? (EVAL-09)
9. For novel first-use flows, was a four-question walkthrough done? (EVAL-10)
10. Can a developer locate each element from the finding, and is the cause in the design? (EVAL-12)
11. Can 3 randomly chosen findings be reproduced from their evidence? (EVAL-13)
12. Does every severity 2+ finding have a suggested fix or a named follow-up study? (EVAL-14)
13. Is there a strengths section? (EVAL-11, EVAL-15)
14. Are the top issues and structural issues shown first, with the rest grouped by flow? (EVAL-16)
15. Is the sample size per user group stated, with no "N% of all issues found" claims? (EVAL-17, EVAL-18)
16. Are tasks free of UI labels and step hints? (EVAL-19, EVAL-32)
17. Is the facilitation neutral, with biased segments excluded? (EVAL-20)
18. Are findings resting on one prompted opinion marked as weak? (EVAL-21)
19. Does every reported metric show n and a confidence interval, with no metrics from 5-user qualitative rounds? (EVAL-22)
20. Were success criteria defined before the sessions, with no averaged level codes? (EVAL-23)
21. Is SUS or SEQ unmodified and paired with performance metrics? (EVAL-24)
22. Do benchmark rounds reuse identical tasks and metrics against a baseline, with a significance test? (EVAL-25)
23. Did competitive tests rotate order and frame results as improvements? (EVAL-26)
24. Does the accessibility audit state the target level, sample, tools and manual and assistive-technology checks, and avoid claiming conformance from a scan? (EVAL-28)
25. Was every AI-generated finding verified against the live UI? (EVAL-29)
26. Is there a limits section naming what the review cannot conclude and the study that would? (EVAL-30, EVAL-35)
27. Is any synthetic-user output labeled and kept out of validation claims? (EVAL-33)
28. Are click or step counts and scanner scores used as context, not verdicts? (EVAL-34)

## Sources
1. NN/g — How to Conduct a Heuristic Evaluation (2023) — https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/
2. NN/g — Severity Ratings for Usability Problems (1994) — https://www.nngroup.com/articles/how-to-rate-the-severity-of-usability-problems/
3. NN/g — Why You Only Need to Test with 5 Users (2000) — https://www.nngroup.com/articles/why-you-only-need-to-test-with-5-users/
4. NN/g — Thinking Aloud: The #1 Usability Tool (2012) — https://www.nngroup.com/articles/thinking-aloud-the-1-usability-tool/
5. NN/g — Synthetic Users: If, When, and How to Use AI-Generated "Research" (2024) — https://www.nngroup.com/articles/synthetic-users/
6. NN/g — Evaluate Interface Learnability with Cognitive Walkthroughs (2022) — https://www.nngroup.com/articles/cognitive-walkthroughs/
7. NN/g — Usability Testing 101 (2026) — https://www.nngroup.com/articles/usability-testing-101/
8. NN/g — Beyond NPS: SUS, NASA-TLX, and the Single Ease Question (2018, reviewed 2026) — https://www.nngroup.com/articles/measuring-perceived-usability/
9. NN/g — Success Rate: The Simplest Usability Metric (2001, reviewed 2021) — https://www.nngroup.com/articles/success-rate-the-simplest-usability-metric/
10. NN/g — 7 Steps to Benchmark Your Product's UX (2020) — https://www.nngroup.com/articles/product-ux-benchmarks/
11. NN/g — How Many Participants for Quantitative Usability Studies (2021) — https://www.nngroup.com/articles/summary-quant-sample-sizes/
12. NN/g — UX Expert Reviews (2018) — https://www.nngroup.com/articles/ux-expert-reviews/
13. NN/g — Design Critiques: Encourage a Positive Culture (2016) — https://www.nngroup.com/articles/design-critiques/
14. NN/g — AI as a UX Assistant (2023) — https://www.nngroup.com/articles/ai-roles-ux/
15. NN/g — The Methodological Problems Hiding in Your Research Tools (2026) — https://www.nngroup.com/articles/research-tool-problems/
16. NN/g — Demand Accuracy in Your AI Tools: Lessons from Baymard Institute (2026) — https://www.nngroup.com/articles/baymard-ai-tool-accuracy/
17. NN/g — Competitive Usability Evaluations (2024) — https://www.nngroup.com/articles/competitive-usability-evaluations/
18. NN/g — Turn User Goals into Task Scenarios for Usability Testing (2014) — https://www.nngroup.com/articles/task-scenarios-usability-testing/
19. NN/g — Quantitative vs. Qualitative Usability Testing (2017) — https://www.nngroup.com/articles/quant-vs-qual/
20. NN/g — Making Usability Findings Actionable (2013) — https://www.nngroup.com/articles/actionable-usability-findings/
21. NN/g — Prioritize UX Findings by Severity, video page (2022) — https://www.nngroup.com/videos/prioritize-ux-findings-severity/ (page held no scale details; not cited)
22. NN/g — Voodoo Usability (1999) — https://www.nngroup.com/articles/voodoo-usability/
23. NN/g — 10 Usability Heuristics for User Interface Design (1994, reviewed 2024) — https://www.nngroup.com/articles/ten-usability-heuristics/
24. NN/g — Theory of Heuristic Evaluations (1994) — https://www.nngroup.com/articles/how-to-conduct-a-heuristic-evaluation/theory-heuristic-evaluations/
25. NN/g — How Many Test Users in a Usability Study? (2012) — https://www.nngroup.com/articles/how-many-test-users/
26. NN/g — Usability Metrics (2001) — https://www.nngroup.com/articles/usability-metrics/
27. NN/g — Qualitative Usability Testing: Study Guide (2023, reviewed 2024) — https://www.nngroup.com/articles/qual-usability-testing-study-guide/
28. NN/g — 6 Dimensions for Assessing Usability Data in Analysis (2025) — https://www.nngroup.com/articles/usability-data-in-analysis/
29. NN/g — Accelerating Research with AI (2024, reviewed 2026) — https://www.nngroup.com/articles/research-with-ai/
30. NN/g — AI-Powered Tools for UX Research in 2023 (2023) — https://www.nngroup.com/articles/ai-powered-tools-limitations/
31. NN/g — Usability 101: Introduction to Usability (2026) — https://www.nngroup.com/articles/usability-101-introduction-to-usability/
32. NN/g — UX Research Cheat Sheet (2026) — https://www.nngroup.com/articles/ux-research-cheat-sheet/
33. Baymard Institute — AI Heuristic UX Evaluations with a 95% Accuracy Rate (2025, updated 2026) — https://baymard.com/research-articles/ai-heuristic-evaluations
34. Baymard Institute — Research Methodology (undated) — https://baymard.com/research/methodology
35. Guerino et al. — Can GPT-4o Evaluate Usability Like Human Experts? (2025) — https://arxiv.org/abs/2506.16345 and https://arxiv.org/html/2506.16345v1
36. Campos, Marques, Nakamura — Will AI Also Replace Inspectors? (2025) — https://arxiv.org/html/2510.17056v1
37. Platt, Luchs, Nizamani — Catching UX Flaws in Code (2025) — https://arxiv.org/html/2512.04262v1
38. Zhong, McDonald, Hsieh — Synthetic Heuristic Evaluation (2025) — https://arxiv.org/abs/2507.02306
39. Seshadri et al. — Lost in Simulation: LLM-Simulated Users are Unreliable Proxies (2026) — https://arxiv.org/abs/2601.17087
40. GOV.UK Service Manual — Using moderated usability testing (2017) — https://www.gov.uk/service-manual/user-research/using-moderated-usability-testing
41. GOV.UK Service Manual — Analysing a research session (2016) — https://www.gov.uk/service-manual/user-research/analyse-a-research-session
42. W3C WAI — WCAG-EM Overview (updated 2026) — https://www.w3.org/WAI/test-evaluate/conformance/wcag-em/
43. W3C WAI — Involving Users in Evaluating Web Accessibility (2024) — https://www.w3.org/WAI/test-evaluate/involving-users/
44. W3C WAI — Selecting Web Accessibility Evaluation Tools (2024) — https://www.w3.org/WAI/test-evaluate/tools/selecting/
45. digital.gov — Usability topic page (undated) — https://digital.gov/topics/usability/
46. IxDF — Cognitive Walkthrough (2016, modified 2024) — https://ixdf.org/literature/topics/cognitive-walkthrough
47. Straub, Human Factors International — Enough is enough… but five probably isn't (2004) — https://humanfactors.com/newsletters/enough_is_enough.asp
48. Hertzum, Molich, Jacobsen — What you get is what you see: revisiting the evaluator effect (2014), IDEAS abstract — https://ideas.repec.org/a/taf/tbitxx/v33y2014i2p144-162.html
49. Speicher — What is Usability? A Characterization based on ISO 9241-11 and ISO/IEC 25010 (2015), abstract only — https://arxiv.org/abs/1502.06792 (abstract does not state the ISO definition; not cited)
50. not fetched — NN/g AI heuristic evaluation (404) — https://www.nngroup.com/articles/ai-heuristic-evaluation/
51. not fetched — NN/g accessibility testing (404) — https://www.nngroup.com/articles/accessibility-testing/
52. not fetched — NN/g Status Update: AI UX-Design Tools Are Not Ready for Primetime — https://www.nngroup.com/articles/ai-design-tools-not-ready/
53. not fetched — MeasuringU SUS, SEQ, five users, UX-Lite, four UX metrics, blog (all 403) — https://measuringu.com/sus/, https://measuringu.com/seq10/, https://measuringu.com/five-users/, https://measuringu.com/evolution-of-the-ux-lite/, https://measuringu.com/get-comfortable-with-four-ux-metrics/, https://measuringu.com/blog/
54. not fetched — ISO 9241-11:2018 (403) — https://www.iso.org/standard/63500.html and ISO OBP viewer
55. not fetched — Faulkner 2003 PubMed abstract (cookie wall) — https://pubmed.ncbi.nlm.nih.gov/14587545/
56. not fetched — Hertzum & Jacobsen "chilling fact" (403) — https://forskning.ruc.dk/da/publications/the-evaluator-effect-a-chilling-fact-about-usability-evaluation-m/ ; KU research profile (403)
57. not fetched (unreadable binary PDF) — UMUX-LITE paper copy; CHI 2004 PDF (hci.rwth-aachen.de); Speicher PDF
58. not fetched — Bentley UX Center SEQ article (404); Borsci PDF on utwente (404); FCSM PDF (redirect); uxpajournal.org ?p=4243 and ?p=1440 (returned the journal homepage, not the article)
