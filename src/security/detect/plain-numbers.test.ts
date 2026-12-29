// Plain numbers of a patch or of code are not shown masked as phone or card numbers; a phone number still is.

import { describe, expect, test } from "bun:test";
import { detectPii, redactSensitiveLines, redactSensitiveText } from "../service";

/** The same pseudo-random numbers on every run. */
function numbers(seed: number): () => number {
  let state = seed;
  return () => (state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0) >>> 16;
}

const same = (text: string): void => {
  expect(redactSensitiveText(text)).toBe(text);
  expect(redactSensitiveLines(text)).toBe(text);
};

const PHONES = ["5550123456", "+1 555 012 3456", "(555) 012-3456", "555-012-3456", "+79161234567"];

describe("git's index line", () => {
  test("no pair of object names is read as personal data", () => {
    const next = numbers(7);
    const wrong: string[] = [];
    let seenByTheDetector = 0;
    for (let round = 0; round < 3_000; round += 1) {
      // Half of the pairs are digits alone, the form the phone and card rules take for their own.
      const base = round % 2 === 0 ? 10 : 16;
      const length = [7, 9, 40][round % 3]!;
      const name = (): string => Array.from({ length }, () => (next() % base).toString(16)).join("");
      const zero = "0".repeat(length);
      const pair = [`${zero}..${name()}`, `${name()}..${zero}`, `${name()}..${name()}`, `${name()}..${name()}`][Math.floor(round / 6) % 4]!;
      const patch = `diff --git a/x.ts b/x.ts\nindex ${pair} 100644\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new\n`;
      if (detectPii(patch).length > 0) seenByTheDetector += 1;
      if (redactSensitiveLines(patch) !== patch || redactSensitiveText(patch) !== patch) wrong.push(pair);
    }
    expect(wrong).toEqual([]);
    expect(seenByTheDetector).toBeGreaterThan(200);
  });

  test("also where a card writes the patch on one line", () => {
    same("diff --git a/x b/x ⏎ index 5626123..1234567 100644 ⏎ --- a/x ⏎ +++ b/x");
  });
});

describe("numbers in code", () => {
  test.each([
    "const startedAt = 1798160066123;",
    "+const ALLOWED_ID = 5550123456;",
    "@@ -1,2 +1,2 @@\n-  id: 5550123455,\n+  id: 5550123456,",
    "setTimeout(done, 1798160066);",
    "if (row.id === 5550123456) return;",
    '{"createdAt": 1798160066123, "id": 5550123456}',
  ])("stay: %s", (text) => {
    same(text);
  });
});

describe("a phone number is still masked", () => {
  test.each(PHONES)("in ordinary text: %s", (phone) => {
    for (const text of [`Call ${phone} now.`, `My number is ${phone}`, `телефон ${phone}`, `write to ${phone}, please`]) {
      expect(redactSensitiveText(text)).toContain("[REDACTED:phone]");
      expect(redactSensitiveLines(text)).toContain("[REDACTED:phone]");
    }
  });

  test("in code, where the line speaks of phones or the number is written as one", () => {
    for (const text of ["const phone = 5550123456;", '+  phone: "+1 555 012 3456",', 'const p = "555-012-3456";']) expect(redactSensitiveLines(text)).toContain("[REDACTED:phone]");
  });

  test("on the line below an index line", () => {
    expect(redactSensitiveLines("index 5626123..1234567 100644\nCall 5550123456 now.")).toBe("index 5626123..1234567 100644\nCall [REDACTED:phone] now.");
  });
});

test("a long number under a secret's name is masked, whatever else it looks like", () => {
  for (const text of [
    '{"password": 5550123456}',
    "password = 1798160066123;",
    "const api_key = 5550123456;",
    "--token 5550123456",
    "@@ -1 +1 @@\n+pin: 5550123456",
    "пароль: 5550123456",
  ]) {
    expect(redactSensitiveText(text)).not.toContain("5550123456");
    expect(redactSensitiveText(text)).not.toContain("1798160066123");
  }
  same('{"max_tokens": 5550123456, "monkey": 5550123456}');
});

describe("a number under a secret's name, near it or in its place", () => {
  const forms: ((n: string) => string)[] = [
    (n) => `DB_PASSWORD_PROD=${n} ./x.sh`, (n) => `ENCRYPTION_KEY=${n} ./x.sh`, (n) => `DB_PW=${n}`, (n) => `dbpass=${n} ./x.sh`, (n) => `ADMINPASS=${n}`, (n) => `ROOTPASS=${n}`, (n) => `userpass=${n}`, (n) => `keypass=${n}`, (n) => `storepass=${n}`, (n) => `smtppass: ${n}`, (n) => `rootpw=${n}`, (n) => `accesskey=${n}`, (n) => `x --dbpass ${n}`, (n) => `keytool -storepass ${n}`, (n) => `@@ -1 +1,2 @@\n a\n+dbpass=${n}\n`, (n) => `ACCESS_CODE=${n}`, (n) => `password1 = ${n}`, (n) => `passwordValue = ${n}`, (n) => `const password: number = ${n};`,
    (n) => `password === ${n}`, (n) => `setPassword(${n})`, (n) => `tool --otp ${n}`, (n) => `<password>${n}</password>`, (n) => `secretKey: ${n}`, (n) => `signingKey: ${n}`, (n) => `userPin: ${n}`, (n) => `OTP: ${n}`, (n) => `Passwort: ${n}`,
    (n) => `password = [${n}]`, (n) => `password[0] = ${n}`, (n) => `password["db"] = ${n}`, (n) => `Verification code: ${n}`, (n) => `Encryption key: ${n}`, (n) => `- name: DB_PASSWORD\n  value: ${n}`, (n) => `password: |\n  ${n}`, (n) => `user,password\nann,${n}`,
    (n) => `echo 'me:${n}' | chpasswd`, (n) => `echo ${n} | sudo -S ls`, (n) => `use ${n} as the password`, (n) => `password changed to ${n}`, (n) => `redis-cli -u redis://:${n}@h:6379`,
    (n) => `@@ -1 +1 @@\n-DB_PASSWORD_PROD=1\n+DB_PASSWORD_PROD=${n}\n`, (n) => `@@ -1 +1,2 @@\n env:\n+  - name: DB_PASSWORD\n+    value: ${n}\n`, (n) => `@@ -1 +1 @@\n-a\n+  login("admin", "${n}");\n`,
  ];
  // 11 digits, a time in milliseconds, and 13 digits that are none.
  test.each(["84720163112", "1798160066161", "8472016311254"])("is masked: %s", (number) => {
    expect(forms.map((form) => form(number)).filter((text) => redactSensitiveText(text).includes(number) || redactSensitiveLines(text).includes(number))).toEqual([]);
  });

  test("a name that says something about a secret, or only sounds like one, is no reason", () => {
    for (const text of ["tokenExpiresAt: 1798160066161", "password_changed_at = 1798160066161;", "const bypass = 1798160066161;", "compass: 1798160066161", "renderPass: 1798160066161", "trespass = 1798160066161;", "const token = read();\nconst at = 1798160066161;", '{"maxTokens": 5550123456}']) same(text);
  });
});

describe("what is nobody's personal data", () => {
  test("the index line of a merge", () => {
    const next = numbers(11);
    const name = (): string => Array.from({ length: 7 }, () => (next() % 10).toString()).join("");
    for (let round = 0; round < 500; round += 1) same(`diff --cc a.ts\nindex ${name()},${name()}..${name()}\n--- a/a.ts\n+++ b/a.ts\n@@@ -1,1 -1,1 +1,1 @@@\n--x\n++y\n`);
  });

  test("an address of this machine itself; another one is masked", () => {
    for (const text of ["curl http://127.0.0.1:3000/x", "curl http://[::1]:3000/x", "serve --host 0.0.0.0"]) same(text);
    expect(redactSensitiveText("ssh 203.0.113.5")).toBe("ssh [REDACTED:ip]");
  });

  test("a password that a command prints; one that is written in the command is masked", () => {
    for (const text of ['PASSWORD="$(pass show db)" ./x.sh', "export TOKEN=$(gh auth token)"]) same(text);
    expect(redactSensitiveText('PASSWORD="$(echo hunter2x)" ./x.sh')).not.toContain("hunter2x");
  });
});

test("the detector itself, which `keryx security scan` reads, reports as before", () => {
  expect(detectPii("id = 5550123456").some((match) => match.policyId === "pii.phone")).toBe(true);
});

test("hostile text is read in linear time", () => {
  const started = performance.now();
  redactSensitiveText("index 5626123..1234567 100644\n".repeat(20_000));
  redactSensitiveText("id = 5550123456; ".repeat(20_000));
  redactSensitiveText(`@@ -1 +1 @@\n${"+5550123456 ".repeat(20_000)}`);
  redactSensitiveText(`password ${"a=1798160066161,".repeat(6_000)}`);
  redactSensitiveText("password 1798160066161 ".repeat(5_000));
  // The limit tells linear from quadratic, not fast from slow: a loaded CI runner needed 3.1 s for linear work.
  expect(performance.now() - started).toBeLessThan(15_000);
}, 60_000);
