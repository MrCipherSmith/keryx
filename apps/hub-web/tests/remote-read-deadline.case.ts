// Review r6 (architecture F-002): READ_ANSWER_MS is a copy of the Hub's delivery deadline for a session command, which the
// browser cannot import. This case fails when the two drift, so nobody changes one and forgets the other.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { READ_ANSWER_MS } from '../src/features/remote/reasoning-in-force';

test('the panel\'s read deadline equals the Hub\'s delivery deadline for a session command', () => {
  const source = readFileSync(resolve(process.cwd(), '../../src/hub/remote-v2/commands.ts'), 'utf8');
  const body = source.slice(source.indexOf('export function sessionCommand'), source.indexOf('export function runCommand'));
  const deadlines = [...body.matchAll(/expiresAt:\s*iso\(Date\.now\(\)\s*\+\s*([^)]+)\)/g)].map((match) => match[1]!.replace(/[_\s]/g, ''));
  // One deadline, written as a number. A named constant or a second deadline needs this case (and READ_ANSWER_MS) read again.
  expect(deadlines).toHaveLength(1);
  expect(Number(deadlines[0])).toBe(READ_ANSWER_MS);
});
