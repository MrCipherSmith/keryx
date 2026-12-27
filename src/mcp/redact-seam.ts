// Mandatory deterministic output floor. Advisory settings never authorize
// disclosure of detected secrets. Keep all MCP security imports at this seam.
import { validateOutputForTransport, type OutputRedaction } from "../security/guard";
import type { JsonSchema } from "./types";

export type { OutputRedaction };
export function validateToolOutput(value: unknown, schema?: JsonSchema) {
  return validateOutputForTransport({ value, format: "json", ...(schema === undefined ? {} : { schema }) });
}
export function validateTextOutput(value: string) {
  return validateOutputForTransport({ value, format: "text" });
}
