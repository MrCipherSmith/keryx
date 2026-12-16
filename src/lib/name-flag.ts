import { optionValue } from "./args";

/**
 * Whether `args` names `flag` as its own token with no value after it: a
 * trailing `--name`, or one followed by another `--flag`. `optionValue` answers
 * `undefined` for both, the same as for an absent flag, so a command that reads
 * the name through it would drop the spelling and carry on without it (review
 * findings LOG-R3-W7-F-001, LOG-R2-W7-F-002). A caller refuses instead.
 */
export function flagWithoutValue(args: readonly string[], flag: string): boolean {
  return args.includes(flag) && optionValue([...args], flag) === undefined;
}
