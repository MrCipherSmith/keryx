/**
 * The type id of the ChatGPT subscription provider, and so the id of its first
 * account (flow 542: the first account of a type is the one named by the type;
 * a further account is any other id). The one literal: the command layer, the
 * account layer and the grant store import it (review finding ARC-R3-W6-F-001).
 */
export const OPENAI_CODEX_TYPE = "openai-codex";
