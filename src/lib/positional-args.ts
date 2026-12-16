// A generic argv helper shared by `keryx providers` and `keryx auth`. It lives in
// lib so `src/commands/auth.ts` need not import `src/commands/providers.ts`,
// which imports `./auth` back (review finding ARC-W2-F-007). A candidate to
// fold into `./args`, next to `optionValue` and `rejectUnknownFlags`.

/** Positional words of `args`: flags are dropped, and so is the value that follows a value flag. */
export function positionalArgs(args: readonly string[], valueFlags: readonly string[] = []): string[] {
  const words: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    if (argument.startsWith("--")) {
      if (valueFlags.includes(argument)) index += 1;
      continue;
    }
    words.push(argument);
  }
  return words;
}
