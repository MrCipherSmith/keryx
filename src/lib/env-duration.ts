// A length of time in an environment variable whose name ends in `_MS`: a plain number of milliseconds, or a number
// with a unit (`90s`, `30m`, `2h`). The whole value must be one: `Number.parseInt` read `30m` as 30 ms.

const UNIT_MS: Readonly<Record<string, number>> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 };

/** `raw` in milliseconds, or undefined when it is not a length of time. */
export function parseEnvDurationMs(raw: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/i.exec(raw.trim());
  if (match === null) return undefined;
  const ms = Math.round(Number(match[1]) * (UNIT_MS[(match[2] ?? "ms").toLowerCase()] ?? 1));
  return Number.isSafeInteger(ms) ? ms : undefined;
}

/** What the operator is told when the value of `name` cannot be used. */
export function envDurationIgnored(name: string, raw: string, least: string, fallback: string): string {
  return `${name}="${raw.trim().slice(0, 40)}" is not used: give a time such as 90s, 30m or 2h, or a number of milliseconds, ${least}. The default of ${fallback} applies.`;
}
