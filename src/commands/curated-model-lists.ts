// The curated model-id lists live in `src/lib/curated-model-lists.ts` (a
// dependency-free data leaf the lib registry reads without importing
// `commands/`; flow 542 ARC-R3-W5-F-002). This file re-exports them so every
// existing `commands/` and `harness/` importer keeps its path.
export { ANTHROPIC_MODELS, OPENAI_MODELS, GEMINI_MODELS } from "../lib/curated-model-lists";
