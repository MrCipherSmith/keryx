# Context Collector — detail

The output template and the conditional parts of `orchestration/context-collector`, moved
out of `SKILL.md`: the context document structure, the optional Greptile source, update
mode, and the dispatch prompt an orchestrator uses. `SKILL.md` names the section to read
and when; a section here is as binding as if it were still there. Phase and section
numbers are shared with `SKILL.md`.

## Contents

- 4.1 Context Document Structure
- 2.6 Greptile Codebase Context (when available)
- 1.3 For ACTION=update
- 4.3 For ACTION=update
- Update Protocol
  - When to trigger an update
  - Update flow
- Prompt Template for Orchestrator

## 4.1 Context Document Structure

```markdown
# Context: <Job Title / Task Description>

## Task Overview
<2-3 sentences: what we're doing and why>

## Key Decisions & Constraints
<!-- From docs, rules, and previous jobs -->
- <decision or constraint 1>
- <decision or constraint 2>
- ...

## Applicable Rules & Conventions
<!-- From rules/core/ — only task-relevant extracts -->

### Code Style
- <convention 1>
- <convention 2>

### Architecture Patterns
- <pattern 1>
- <pattern 2>

### Testing Requirements
- <requirement 1>
- <requirement 2>

## Codebase Patterns
<!-- How similar code is written in this project -->

### File Structure
- <pattern>

### Component Patterns
- <pattern with brief code example>

### Store Patterns
- <pattern with brief code example>

## Libraries & APIs
<!-- External library documentation relevant to this task -->

### <Library Name> (v<version>)
- **Relevant APIs:** <list>
- **Key patterns:**
  - <pattern>
- **Gotchas:**
  - <gotcha>

### <Another Library>
- ...

## Best Practices
<!-- Researched best practices for the specific patterns we're using -->

### <Topic>
- DO: <practice>
- DON'T: <anti-pattern>
- Example:
  ```typescript
  // brief code example if helpful
  ```

## References
<!-- Links to source documentation -->
| Source | URL | Relevance |
|--------|-----|-----------|
| <title> | <url> | <HIGH/MEDIUM> |

## Previous Related Work
<!-- From previous jobs, if any -->
- <Job name>: <what was learned, what to reuse>

---

<!-- Document Metadata -->
| Key | Value |
|-----|-------|
| Created | <ISO 8601 UTC timestamp> |
| Updated | <ISO 8601 UTC timestamp> |
| Agent | context-collector |
| Task | <task description> |
| Job | <JOB_NAME> |
| Version | 1.0 |
| Status | final |
```

---

## 2.6 Greptile Codebase Context (when available)

Greptile indexes the full repository and stores codebase-level context. If Greptile MCP is available in the session, query it as an additional local source — it can surface cross-file patterns that a manual scan would miss.

```
1. Try fetching stored custom context:
   mcp__greptile__get_custom_context({})
   or
   mcp__greptile__search_custom_context({ query: "<task_description>" })

2. If Greptile context is returned:
   - Extract: documented patterns, known exceptions, team conventions
   - Note: "Source: Greptile codebase index"

3. Check for relevant past review comments (signals about recurring issues):
   mcp__greptile__search_greptile_comments({ query: "<focus_area>", limit: 5 })
   - Extract recurring findings → add to "Known Issues / Watch Areas" section

4. If Greptile MCP is not available or returns empty: skip it, proceed normally, and say in the document's sources that Greptile was unavailable — a reader cannot tell a skipped source from one that found nothing.
```

Greptile context is additive — it supplements local context, never replaces it.

**Output of Phase 2:**
```
LOCAL_CONTEXT:
  docs_summary:      [{source, key_points: [string]}]
  related_jobs:      [{job_name, relevance, key_findings}]
  applicable_rules:  [{rule, key_conventions: [string]}]
  codebase_patterns: [{area, patterns: [string], example_files: [path]}]
  test_framework:    {framework, import_style, file_pattern, file_location, mock_library, run_command, example_test_file}
  greptile_context:  {available: bool, patterns: [string], known_issues: [string]}
```

---

## 1.3 For ACTION=update

If this is an update:
1. Read the existing `context.md` from `.metaproject/jobs/<JOB_NAME>/ai/context.md`
2. Identify what sections need refreshing based on UPDATE_REASON
3. Preserve unchanged sections, only update/add relevant ones
4. Increment version in metadata

## 4.3 For ACTION=update

When updating an existing context:

1. Read existing `context.md`
2. Identify sections affected by UPDATE_REASON
3. Research only the new/changed areas (Phases 2-3, scoped)
4. Merge new findings into existing document:
   - Update affected sections in place
   - Add new sections if needed
   - Do NOT remove existing sections unless explicitly outdated
5. Increment Version in metadata (e.g., `1.0` -> `1.1`)
6. Update the `Updated` timestamp
7. Add update note to metadata or end of document:
   ```
   ## Update Log
   - v1.1 (<timestamp>): Added <library> documentation per <reason>. Agent: context-collector.
   - v1.0 (<timestamp>): Initial context. Agent: context-collector.
   ```

## Update Protocol

The context-collector is designed to be called **multiple times** during a job:

### When to trigger an update

| Trigger | Who Calls | What Happens |
|---------|-----------|--------------|
| New library discovered during implementation | Orchestrator or task-implementer (via orchestrator) | ACTION=update with FOCUS_AREAS=<new library> |
| Review finding suggests different pattern | Orchestrator after review step | ACTION=update with UPDATE_REASON=<review finding> |
| Sub-agent reports insufficient context | Orchestrator | ACTION=update with UPDATE_REASON=<what's missing> |
| User requests context refresh | User directly | ACTION=update with UPDATE_REASON=<user request> |

### Update flow

```
1. Read existing context.md
2. Parse UPDATE_REASON to determine scope
3. Run Phases 2-3 (LOCAL + EXTERNAL) with narrowed scope
4. Merge new findings into existing document (Phase 4.3)
5. Save updated document (Phase 5) with incremented version
6. Return CONTEXT_RESULT with updated section counts
```

---

## Prompt Template for Orchestrator

When the orchestrator dispatches this skill as a sub-agent:

```
You are the context-collector agent. Your task is to research and build
a context document for the current job.

Load the skill from: .metaproject/skills/gdskills/orchestration/context-collector/SKILL.md

ACTION: collect
JOB_NAME: <job-name>
JOBS_ROOT: <JOBS_ROOT>
PROJECT_DIR: <project path>

DATA:
  TASK_DESCRIPTION: <description from issue or user>
  FOCUS_AREAS: <areas to research>
  ANALYSIS_RESULT: <output from issue-analyzer, if available>
  KNOWN_LIBRARIES: <libraries already identified>

Execute all phases and return a CONTEXT_RESULT block.
```

For updates:

```
You are the context-collector agent. Your task is to update the existing
context document for this job.

Load the skill from: .metaproject/skills/gdskills/orchestration/context-collector/SKILL.md

ACTION: update
JOB_NAME: <job-name>
JOBS_ROOT: <JOBS_ROOT>
PROJECT_DIR: <project path>

DATA:
  TASK_DESCRIPTION: <original task description>
  UPDATE_REASON: <why context needs updating>
  FOCUS_AREAS: <new areas to research>

Execute update flow and return a CONTEXT_RESULT block.
```
