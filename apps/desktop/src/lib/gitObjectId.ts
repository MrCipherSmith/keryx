/** Porcelain v2 reports complete SHA-1 or SHA-256 object names. */
export function gitObjectId(value: unknown): string | null {
  return typeof value === "string" && (value.length === 40 || value.length === 64) && !/[^0-9a-f]/i.test(value)
    ? value : null;
}
