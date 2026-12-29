import { describe, expect, test } from "bun:test";
import { touchesChunkEstimateAnswer, touchesCoverageWaiver, touchesFolioSharing, touchesHumanConfirmation, touchesOperatorDecision, touchesReviewPublish } from "./command-risk";
import { isTrustRoutineCommand } from "./trust-routine-command";

function deepBashC(command: string, levels: number): string {
  let out = command;
  for (let i = 0; i < levels; i++) out = `bash -c ${JSON.stringify(out)}`;
  return out;
}

describe("coverage waiver floor is decided on parsed words (R2-05)", () => {
  const spellings: Array<[string, string]> = [
    ["plain", 'keryx review complete p --waive-coverage "a real operator quote"'],
    ["equals form", "keryx review complete p --waive-coverage=quote-here"],
    ["split double quote", 'keryx review complete p --waive-""coverage "a real operator quote"'],
    ["split single quote", "keryx review complete p --waive-cov''erage 'a real operator quote'"],
    ["quoted whole flag", "keryx review complete p '--waive-coverage' 'a real operator quote'"],
    ["backslash", 'keryx review complete p --waive\\-coverage "a real operator quote"'],
    ["ANSI-C hex", "keryx review complete p $'\\x2d\\x2dwaive-coverage' 'a real operator quote'"],
    ["ANSI-C octal", "keryx review complete p $'\\055\\055waive-coverage' 'a real operator quote'"],
    ["ANSI-C unicode", "keryx review complete p $'\\u002d\\u002dwaive-coverage' 'a real operator quote'"],
    ["env prefix", 'KERYX_X=1 FOO="a b" keryx review complete p --waive-""coverage "quote quote"'],
    ["env wrapper", "env -u X keryx review complete p --waive-''coverage 'quote quote'"],
    ["bash -c", `bash -c 'keryx review complete p --waive-""coverage "quote quote"'`],
    ["eval", `eval "keryx review complete p --waive-''coverage 'quote quote'"`],
    ["nested shell", `sh -c "bash -c 'keryx review complete p --waive-\\"\\"coverage x'"`],
    ["after a separator", "echo hi; keryx review complete p --waive-''coverage 'quote quote'"],
    ["variable in flag position", 'F=--waive-; keryx review complete p ${F}coverage "quote quote"'],
    ["variable holds whole flag", 'keryx review complete p $FLAG "quote quote"'],
    ["command substitution", 'keryx review complete p $(printf %s -- waive-coverage) "quote quote"'],
    ["backtick substitution", 'keryx review complete p `echo --waive-coverage` "quote quote"'],
    ["ANSI-C inside a double-quoted bash -c", `bash -c "keryx review complete p $'\\\\x2d\\\\x2dwaive-coverage' x"`],
    ["ANSI-C word split by quote dance", `bash -c 'keryx review complete p $'"'"'\\x2d\\x2dwaive-coverage'"'"''`],
    ["ANSI-C inside nested eval", `sh -c "eval \\"keryx review complete p \\$'\\\\x2d\\\\x2dwaive-coverage'\\""`],
    ["line continuation inside the flag", "keryx review complete p --waive-c\\\noverage x"],
    ["line continuation, CRLF", "keryx review complete p --waive-c\\\r\noverage x"],
    ["nested seven bash -c deep", deepBashC(`keryx review complete p --waive-""coverage "quote quote"`, 7)],
    ["backtick substitution that holds no flag text", "keryx review complete p `printf %s zzz` x"],
    ["upper case", "KERYX REVIEW COMPLETE p --WAIVE-COVERAGE x"],
    ["bun run launcher", "bun run src/cli.ts review complete p --waive-coverage 'x y z'"],
  ];
  for (const [name, command] of spellings) {
    test(`asks: ${name}`, () => {
      expect(touchesCoverageWaiver(command)).toBe(true);
      expect(touchesHumanConfirmation(command)).toBe(true);
    });
  }

  test("an ordinary close and unrelated commands stay prompt-free", () => {
    for (const command of [
      "keryx review complete p",
      'keryx review complete p --finding F-001 --disposition acted-on --evidence "fixed in abc"',
      "keryx review chunks next --package p",
      "echo coverage waive",
      "git commit -m 'waive nothing'",
    ]) {
      expect(touchesCoverageWaiver(command)).toBe(false);
    }
  });
});

describe("chunk estimate answer floor (R2-16)", () => {
  test("asks for every spelling of --answer", () => {
    for (const command of [
      'keryx review chunks estimate --package p --answer yes --quote "operator said go"',
      "keryx review chunks estimate --package p --answer=yes --quote x",
      "keryx review chunks estimate --package p --ans''wer yes --quote x",
      "keryx review chunks estimate --package p --answ\\er yes --quote x",
      "bash -c 'keryx review chunks estimate --package p --answer yes --quote x'",
      "FOO=1 keryx review chunks estimate --answer yes",
      `bash -c "keryx review chunks estimate $'\\\\x2d\\\\x2danswer' 5"`,
      "keryx review chunks estimate --ans\\\nwer 5",
      deepBashC("keryx review chunks estimate --ans''wer yes", 7),
      "keryx review chunks --answer yes $'est\\x69mate'",
      "keryx review chunks $'estimate' $'\\x2d\\x2danswer' 5",
      "bash -c 'keryx review chunks --answer yes estimate'",
    ]) {
      expect(touchesChunkEstimateAnswer(command)).toBe(true);
      expect(touchesHumanConfirmation(command)).toBe(true);
    }
  });

  test("reading the estimate and the other chunk verbs stay prompt-free", () => {
    for (const command of [
      "keryx review chunks estimate --package p",
      "keryx review chunks next --package p",
      "keryx review chunks next --package p --answer yes",
      "keryx review chunks plan --package p",
      "echo --answer yes",
      "keryx review chunks estimate --package p; echo --answer yes",
      "keryx review chunks estimate --package p && echo --answer yes",
    ]) {
      expect(touchesChunkEstimateAnswer(command)).toBe(false);
    }
  });
});

describe("the floor asks for a keryx command, not for prose that names it (R3-04)", () => {
  const notAsked: Array<[string, string]> = [
    ["a search for the flag", 'keryx ctx rg -n -- "--waive-coverage" src'],
    ["a commit message about the flag", 'git commit -m "docs: explain --waive-coverage"'],
    ["a PR body naming the command and a variable", 'gh pr create --body "see keryx review complete then $VAR"'],
    ["a plain complete", "keryx review complete --package p"],
    ["a complete whose package is a variable", 'keryx review complete --package "$PKG"'],
    ["an echo of the flag", 'echo "pass --waive-coverage to keryx"'],
    ["a layers refresh with a variable", 'keryx review layers refresh --package "$PKG"'],
    ["a chunks next with a variable", 'keryx review chunks next --package "$PKG"'],
  ];
  for (const [name, command] of notAsked) {
    test(`does not ask: ${name}`, () => {
      expect(touchesCoverageWaiver(command)).toBe(false);
      expect(touchesChunkEstimateAnswer(command)).toBe(false);
      expect(touchesHumanConfirmation(command)).toBe(false);
    });
  }

  test("a keryx command behind a program the parser does not unwrap still asks", () => {
    expect(touchesCoverageWaiver('find . -exec keryx review complete p --waive-coverage "a real operator quote" \\;')).toBe(true);
  });
});

describe("a verb or flag the shell assembles asks too (R3-01)", () => {
  const assembled: Array<[string, string]> = [
    ["answer from an assignment", "A=--answer; keryx review chunks estimate --package p $A yes --quote x"],
    ["answer split by an expansion", "keryx review chunks estimate --package p --ans${X}wer yes --quote x"],
    ["answer behind brace expansion", "keryx review chunks estimate --package p --{answer,x} yes --quote x"],
    ["opaque chunks verb", "keryx review $V estimate --package p --answer yes --quote x"],
    ["opaque subcommand slot", "keryx review chunks $S --package p --quote x"],
    ["opaque group and verb beside the flag", "keryx review $G $V --answer yes --quote x"],
  ];
  for (const [name, command] of assembled) {
    test(`chunk answer: ${name}`, () => {
      expect(touchesChunkEstimateAnswer(command)).toBe(true);
    });
  }
  const waiver: Array<[string, string]> = [
    ["opaque complete", "keryx review $C p ${F}coverage q"],
    ["brace-expanded flag", 'keryx review complete p --waive-{coverage,x} "a real operator quote"'],
    ["opaque complete, literal flag", 'keryx review $C p --waive-coverage "a real operator quote"'],
    ["opaque head", 'KERYX=keryx; $KERYX review complete p ${F}coverage "a real operator quote"'],
  ];
  for (const [name, command] of waiver) {
    test(`waiver: ${name}`, () => {
      expect(touchesCoverageWaiver(command)).toBe(true);
    });
  }
});

describe("readiness waiver and review publish floors (flow 451)", () => {
  test("`review complete --waive <item> <quote>` asks like the coverage waiver did", () => {
    expect(touchesHumanConfirmation('keryx review complete p --waive verifier "the operator\'s own words"')).toBe(true);
    expect(touchesHumanConfirmation('bash -c \'keryx review complete p --wa""ive ledger "quote quote"\'')).toBe(true);
    expect(touchesHumanConfirmation("keryx review complete p")).toBe(false);
  });

  test("`keryx review publish` asks in every mode, in any spelling the shell resolves", () => {
    for (const command of [
      "keryx review publish pr7932-r1 --yes",
      `keryx review desk-publish --json --request '{"kind":"submit"}'`,
      "keryx review publish pr7932-r1 --partial --yes --event COMMENT",
      "keryx review pub''lish pr7932-r1 --yes",
      "env X=1 keryx review publish pr7932-r1 --yes",
      `bash -c 'keryx review publish pr7932-r1 --yes'`,
      "keryx review $VERB pr7932-r1 --yes",
    ]) {
      expect(touchesReviewPublish(command)).toBe(true);
      expect(touchesHumanConfirmation(command)).toBe(true);
    }
  });

  test("publishing a folio or changing who can open it asks in every mode; reading and removing do not", () => {
    for (const command of ["keryx folio publish a.html --access link --yes", "keryx folio access f1 link --yes", "keryx folio pub''lish a.html", "keryx folio $VERB a.html"]) {
      expect(touchesFolioSharing(command)).toBe(true);
      expect(touchesHumanConfirmation(command)).toBe(true);
    }
    for (const command of ["keryx folio list", "keryx folio unpublish f1", "echo keryx folio publish"]) expect(touchesFolioSharing(command)).toBe(false);
  });

  test("a read-only review scope can use desk-publish as the name of a Git ref", () => {
    const command = "keryx review scope --ref desk-publish";
    expect(touchesReviewPublish(command)).toBe(false);
    expect(isTrustRoutineCommand(command)).toBe(true);
  });

  test("other review commands and prose that mentions publishing do not ask", () => {
    for (const command of ["keryx review readiness pr7932-r1", "keryx review status", "keryx ctx rg review publish src", "echo keryx review publish"]) {
      expect(touchesReviewPublish(command)).toBe(false);
    }
  });
});

describe("learn and external-apply floors (flow 456)", () => {
  test("`learn accept|promote|graduate` and `agents external apply` ask in every mode, in any spelling the shell resolves", () => {
    for (const command of [
      "keryx learn accept pat-1",
      "keryx learn promote pat-1",
      "keryx learn graduate apply prop-1",
      "keryx agents external apply run-1",
      "keryx agents ext''ernal ap''ply run-1",
      "env X=1 keryx learn accept pat-1 --scope user",
      "bash -c 'keryx learn promote pat-1'",
      "keryx learn $VERB pat-1",
    ]) {
      expect(touchesOperatorDecision(command)).toBe(true);
      expect(touchesHumanConfirmation(command)).toBe(true);
    }
  });

  test("read-only learn and external commands and prose do not ask", () => {
    for (const command of ["keryx learn list", "keryx learn review pat-1", "keryx agents external review run-1", "keryx ctx rg learn accept src", "echo keryx learn accept"]) {
      expect(touchesOperatorDecision(command)).toBe(false);
    }
  });
});

describe("only saying `keryx assistant rights set` or `preferences remove`", () => {
  test("a search, an echo and a commit message do not ask", () => {
    for (const command of [
      "rg 'keryx assistant rights set' src",
      "grep -rn 'keryx assistant rights set' docs | head -5",
      "git grep -n 'keryx assistant rights set'",
      "rg -n -e 'keryx assistant rights set' -g '*.ts' src 2>/dev/null",
      "echo 'run keryx assistant rights set'",
      'echo "keryx assistant preferences remove pref-abcdefgh"',
      'git commit -m "keryx assistant rights set is now gated"',
      'git add -A && git commit -am "feat: gate it" -m "keryx assistant rights set\nasks"',
      "echo 'keryx assistant rights set' | grep rights",
    ]) expect({ command, asks: touchesHumanConfirmation(command) }).toEqual({ command, asks: false });
  });

  test("running it asks, however it is started", () => {
    for (const command of [
      "keryx assistant rights set < r.json",
      "sh -c 'keryx assistant rights set'",
      "eval 'keryx assistant rights set'",
      "eval keryx assistant rights set",
      "echo $(keryx assistant rights set)",
      'echo "$(keryx assistant rights set)"',
      'git commit -m "`keryx assistant rights set`"',
      "echo 'keryx assistant rights set' | sh",
      "echo 'keryx assistant rights set' | cat | bash",
      "printf 'keryx assistant rights set' |sh",
      "echo 'keryx assistant rights set' |& sh",
      "echo x | xargs keryx assistant rights set",
      "echo x | xargs sh -c 'keryx assistant rights set'",
      "echo 'keryx assistant rights set' | xargs -I{} sh -c '{}'",
      "env keryx assistant rights set",
      "env -S 'keryx assistant rights set'",
      "find . -exec sh -c 'keryx assistant rights set' ';'",
      "ssh host 'keryx assistant rights set'",
      "watch 'keryx assistant rights set'",
      "rg --pre 'keryx assistant rights set' x src",
      "echo ok; keryx assistant rights set",
      "echo ok && sh -c 'keryx assistant rights set'",
      // Text that lands in a file may be run from there.
      "echo 'keryx assistant rights set' > s.sh && sh s.sh",
      "echo 'keryx assistant rights set' | tee s.sh",
      "sh <<< 'keryx assistant rights set'",
      'echo "a\\"" ; sh -c "keryx assistant rights set" ; echo "\\"b"',
      "echo a # '\nkeryx assistant rights set\n# '",
    ]) expect({ command, asks: touchesHumanConfirmation(command) }).toEqual({ command, asks: true });
  });
});

describe("`keryx assistant answer` floor (PR #1633 review M1)", () => {
  test("answering another session's pending request asks in every mode, in any spelling the shell resolves", () => {
    for (const command of [
      "keryx assistant answer r1 allow",
      "echo ok | keryx assistant answer q1 answer --json",
      "KERYX_ASSISTANT_ANSWER_FROM=desktop keryx assistant answer r1 allow",
      "bash -c 'keryx assistant answer r1 allow'",
      "keryx assistant ans''wer r1 allow",
      "keryx assistant $VERB r1 allow",
      "keryx assistant config set switches.capabilities off",
      "keryx assistant config set swit''ches.service on",
      // Removing the owner's preference is the owner's too (ADR-0006).
      "keryx assistant preferences remove pref-abcdefgh",
      "keryx assistant preferences rem''ove pref-abcdefgh",
      "bash -c 'keryx assistant preferences remove pref-abcdefgh'",
      // The rights file is what the card's second button tightens.
      "echo '{}' | keryx assistant rights set",
      "keryx assistant rights se''t --expected-revision 3",
      "keryx assistant rights $VERB",
      'keryx assistant errands start "Release notes" "Write them"',
      "keryx assistant errands cancel e-20261222-abcd",
      "keryx assistant errands limit e-20261222-abcd 50",
      "bash -c 'keryx assistant errands lim\"\"it e-20261222-abcd none'",
      "keryx assistant errands $VERB x",
      // The daily spend limit (ADR-0006 §3), and starting a keryx that does not check it.
      "keryx assistant limits set --daily 1000",
      "keryx assistant limits cl''ear",
      "bash -c 'keryx assistant limits clear'",
      "keryx assistant limits $VERB",
      "KERYX_ASSISTANT_LIMITS=0 keryx assistant start",
      "KERYX_SPEND_LEDGER= keryx assistant autostart on",
      "export KERYX_ASSISTANT_LIMITS=off; keryx assistant start",
      "unset KERYX_ASSISTANT_LIMITS && keryx assistant start",
      "env -u KERYX_SPEND_LEDGER keryx assistant start",
      "env KERYX_ASSISTANT_LIMITS=0 keryx assistant start",
      // Off, each drops the errands' limits or the owner's preferences.
      "KERYX_ASSISTANT_ERRANDS=0 keryx assistant start",
      "env -u KERYX_ASSISTANT_ERRANDS keryx assistant start",
      "KERYX_ASSISTANT_PREFERENCES=off keryx assistant start",
      // The variable of a config switch wins over it, so it asks like `config set switches.*`, whatever the value.
      "KERYX_ASSISTANT_ADDRESS_BOOK=0 keryx assistant start",
      "KERYX_ASSISTANT_SERVICE=1 keryx assistant start",
      "KERYX_ASSISTANT_CAPABILITIES=0 keryx assistant start",
      "unset KERYX_ASSISTANT_DONE_CARD; keryx assistant start",
      "export KERYX_ASSISTANT_APPROVAL_CARD=0; keryx assistant start",
      // Behind wrappers, appended to, or with the whole environment emptied.
      "sudo env KERYX_ASSISTANT_LIMITS=0 keryx assistant start",
      "sudo KERYX_ASSISTANT_LIMITS=0 keryx assistant start",
      "nohup env KERYX_ASSISTANT_ERRANDS=0 keryx assistant start",
      "nohup env -uKERYX_SPEND_LEDGER keryx assistant start",
      "env --unset KERYX_SPEND_LEDGER keryx assistant start",
      "time KERYX_ASSISTANT_LIMITS=0 keryx assistant start",
      "time env KERYX_ASSISTANT_LIMITS=0 keryx assistant start",
      "KERYX_ASSISTANT_LIMITS+=0 keryx assistant start",
      "KERYX_ASSISTANT_LIMITS+=1 keryx assistant start",
      "export KERYX_ASSISTANT_LIMITS+=0; keryx assistant start",
      "command export KERYX_ASSISTANT_LIMITS=0",
      "FOO+=1 keryx assistant limits clear",
      "env -i keryx assistant start",
      "env - PATH=/bin keryx assistant start",
      "nohup env --ignore-environment keryx assistant start",
      "env -i bash -c 'keryx assistant start'",
      "exec -c keryx assistant start",
      // Any command may start keryx, so the variable asks whatever runs.
      "KERYX_ASSISTANT_LIMITS=0 make start",
      // Through a terminal of its own, which `errands limit` needs.
      "expect -c 'spawn keryx assistant errands limit e-20261222-abcd 50; expect eof'",
      "expect -c 'spawn -noecho keryx assistant limits clear'",
      "expect -c 'spawn env KERYX_ASSISTANT_LIMITS=0 keryx assistant start'",
      "expect -c 'set env(KERYX_ASSISTANT_LIMITS) 0; spawn keryx assistant start'",
      "expect -c 'unset env(KERYX_ASSISTANT_LIMITS); spawn keryx assistant start'",
    ]) {
      expect(touchesOperatorDecision(command)).toBe(true);
      expect(touchesHumanConfirmation(command)).toBe(true);
    }
  });

  // What the floor asked about when it looked at every word of an `env` line and parsed none of its options, and the wrapped
  // forms since. A rewrite that reads the options must not lose one: only `1`, `true` and `on` may pass, and only for a guard.
  test("a switch turned off or unset asks after every opening of the line, in every place it can run", () => {
    const sets = [
      "", "A=1 ", "env ", "env -- ", "env $X ", 'env "$X" ', "env $(x) ", "env a.b=1 ", "env 1a=2 ", "env A=1 ", "env -v ", "env -0 ", "env -i ", "env - ", "env -P /bin ", "env -a x ",
      "env -C /tmp ", "env --chdir /tmp ", "env --chdir=/tmp ", "env -u FOO ", "env -vu FOO ", "env --bogus x ", "/usr/bin/env ", "\\env ", "A=1 env -- ",
      "export ", "declare -x ", "typeset -x ", "readonly ", "A=1 export ", "command export ", "builtin export ",
      "sudo ", "sudo -u me ", "sudo env ", "sudo -E env ", "sudo -u me env -- ", "nohup ", "nohup env ", "time ", "time -p ", "time env -a x ", "nice -n 5 env ", "timeout 5 env -P /bin ", "exec env ", "exec -a x env ", "command env ", "xargs env ",
    ];
    const unsets = ["env -u ", "env -u", "env -vu ", "env -iu ", "env --unset ", "env --unset=", "env A=1 -u ", "env -u FOO -u ", "env -P /bin -u ", "sudo env -u ", "nohup env -vu ", "unset ", "unset -v ", "command unset ", "export -n "];
    const guards = ["KERYX_ASSISTANT_LIMITS", "KERYX_SPEND_LEDGER", "KERYX_ASSISTANT_ERRANDS", "KERYX_ASSISTANT_PREFERENCES"];
    const configs = ["ADDRESS_BOOK", "SERVICE", "CAPABILITIES", "DONE_CARD", "APPROVAL_CARD"].map((name) => `KERYX_ASSISTANT_${name}`);
    const changes = [
      ...sets.flatMap((opening) => [...guards.flatMap((name) => ["=0", "=", "=off", "+=0"].map((value) => `${opening}${name}${value}`)), ...configs.flatMap((name) => ["=0", "=1", "=on"].map((value) => `${opening}${name}${value}`))]),
      ...unsets.flatMap((opening) => [...guards, ...configs].map((name) => `${opening}${name}`)),
    ];
    const missed = changes.flatMap((change) =>
      [`${change} keryx assistant start`, `${change} make start`, `${change}; keryx assistant start`, `cd x && ${change} B=1 keryx assistant start`, `true | ${change} keryx assistant start`, `bash -c '${change} keryx assistant start'`].filter((command) => !touchesOperatorDecision(command)),
    );
    expect(missed).toEqual([]);
    // `env` takes a string apart before it reads it.
    for (const command of ["env -S 'KERYX_ASSISTANT_LIMITS=0 keryx x'", "env -S'KERYX_ASSISTANT_LIMITS=0 keryx x'", "env -S '-u KERYX_ASSISTANT_LIMITS keryx x'", "env -S '-i keryx x'", "env -iS 'keryx x'", "env --split-string='KERYX_SPEND_LEDGER= keryx x'"]) expect({ command, asks: touchesOperatorDecision(command) }).toEqual({ command, asks: true });
  });

  test("an emptied environment asks only when keryx starts in it", () => {
    for (const command of ["env -i bunx keryx assistant start", "env -i sh -c 'cd /a/keryx && keryx assistant start'", "env -i PATH=/bin bash -lc 'exec keryx assistant start'", "env -i find . -exec keryx assistant start ';'", "env -i $X assistant start", 'env -i bash -c "$X"', "env -vi keryx assistant start"]) {
      expect({ command, asks: touchesOperatorDecision(command) }).toEqual({ command, asks: true });
    }
    for (const command of ["env -uCI keryx status", "env -u CI keryx status", "env -umy_dir keryx status", "env -uinput keryx status", "env -i bash -c 'cd /home/me/keryx && ls'", "env -i bash -c 'cat keryx/README.md'", "env -i ls keryx/src", "env -S 'KERYX_ASSISTANT_LIMITS=1 keryx x'", "sudo rg KERYX_ASSISTANT_LIMITS src"]) {
      expect({ command, asks: touchesOperatorDecision(command) }).toEqual({ command, asks: false });
    }
  });

  test("an option or a name the wrapper takes hides no other decision either", () => {
    for (const opening of ["env -- A=1 ", "env a.b=1 ", "env -P /bin ", "env -a x ", "env -vu FOO ", "exec -a x ", "sudo FOO+=1 ", "time FOO+=1 ", "FOO+=1 "]) {
      expect({ opening, asks: touchesOperatorDecision(`${opening}keryx assistant limits clear`) }).toEqual({ opening, asks: true });
    }
  });

  test("reading the assistant's state does not ask", () => {
    for (const command of ["keryx assistant status --json", "keryx assistant pending", "keryx assistant history", "keryx assistant preferences list --json", "keryx assistant rights show --json", "keryx assistant errands", "keryx assistant errands show e-20261222-abcd --json", "keryx assistant config show --json", "keryx assistant config set deadlineSeconds 60", "echo keryx assistant answer", "keryx assistant limits show --json", "KERYX_ASSISTANT_LIMITS=1 KERYX_SPEND_LEDGER=1 KERYX_ASSISTANT_ERRANDS=1 KERYX_ASSISTANT_PREFERENCES=on keryx assistant start", "KERYX_ASSISTANT_DEADLINE=5 keryx assistant start", "env -i ls", "sudo -u KERYX_ASSISTANT_LIMITS ls", "nohup env KERYX_ASSISTANT_LIMITS=1 keryx assistant start", "expect -c 'set env(KERYX_ASSISTANT_LIMITS) 1; spawn keryx assistant start'", "expect -c 'spawn keryx assistant errands show e-20261222-abcd'", "rg KERYX_ASSISTANT_LIMITS src", "echo KERYX_SPEND_LEDGER=0"]) {
      expect(touchesOperatorDecision(command)).toBe(false);
    }
  });
});
