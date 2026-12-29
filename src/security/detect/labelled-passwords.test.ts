// What is masked under a label, and what ordinary text and code keep. The masked list is every form times every value; the
// readable list is one line for each text that must not change.

import { describe, expect, test } from "bun:test";
import { redactSensitiveLines, redactSensitiveText } from "../service";
import { detectLabelledPasswords } from "./labelled-passwords";

/** Made up, and put together here so that no scanner reads one in the file. */
const join = (...parts: string[]): string => parts.join("");
const RANDOM = [
  join("Zq8", "vLm3x"), join("Zq8vLm", "3xTr"), join("Tr0ub", "4dor&3"), join("S3cu", "re!Pass"), join("kD8f2L", "mQp9xZ"), join("kD8f2Lm", "Qp9xZr4"),
  join("kD8f2LmQ", "p9xZr4Tv"), join("kD8f2LmQp", "9xZr4TvWn"), join("x7#k", "Lp2$w"), join("9f3k2", "m8q1z"), join("aB3-xY7", "_qR9z"), join("kQzWv", "XnTbLp"),
];
/** What a person chooses: masked after a word that names a password. */
const CHOSEN = [join("hunt", "er2x"), join("Summer", "2024"), join("Passw", "0rd!"), join("password", "1234"), join("48", "151623"), join("correct-horse", "-battery"), join("blue-", "sky-42")];

const FENCE = "```";
const FORMS: Record<string, (value: string) => string> = {
  "same line": (v) => `password: ${v}`,
  "same line, in a sentence": (v) => `The new password: ${v}. Change it soon.`,
  "no space": (v) => `password:${v}`,
  "equals": (v) => `password=${v}`,
  "is": (v) => `The password is ${v}`,
  "next line": (v) => `password:\n${v}`,
  "blank line": (v) => `Password:\n\n${v}\n\nBye.`,
  "carriage returns": (v) => `password:\r\n${v}\r\nnext`,
  "indented": (v) => `password:\n    ${v}`,
  "code block": (v) => `Password:\n${FENCE}\n${v}\n${FENCE}`,
  "code block with a language": (v) => `Password:\n\n${FENCE}text\n${v}\n${FENCE}\n`,
  "backticks": (v) => `password: \`${v}\``,
  "backticks on the next line": (v) => `Password:\n\`${v}\``,
  "bold, colon inside": (v) => `**Password:** \`${v}\``,
  "bold, colon outside": (v) => `**Password**: ${v}`,
  "bold, no colon": (v) => `**Password** \`${v}\``,
  "bold, a dash and backticks": (v) => `**Password** — \`${v}\``,
  "bold, colon inside and a dash": (v) => `**Password:** — \`${v}\``,
  "bold, colon inside and outside": (v) => `1. **Password:**: \`${v}\``,
  "bold, a hyphen": (v) => `- **Password** - ${v}`,
  "underscores": (v) => `__Password:__\n- ${v}`,
  "list": (v) => `- Password:\n  - \`${v}\``,
  "numbered list": (v) => `1. **Password**: \`${v}\``,
  "quoted text": (v) => `> Password:\n> ${v}`,
  "table row": (v) => `| Password | ${v} |`,
  "table column": (v) => `| User | Password |\n|---|---|\n| ann | \`${v}\` |`,
  "words before the colon": (v) => `Password for the staging database:\n${v}`,
  "a verb before the colon": (v) => `The password is now:\n${v}`,
  "in brackets": (v) => `Password (new): ${v}`,
  "in quotes": (v) => `password: "${v}"`,
  "JSON": (v) => `{"user": "ann", "password": "${v}"}`,
  "code": (v) => `const options = { user: "ann", password: "${v}" };`,
  "a name with the label at its end": (v) => `db_password: ${v}`,
  "camel case": (v) => `dbPassword: ${v}`,
  "a line break written as \\n": (v) => `echo "password:\\n${v}"`,
  "added lines of a patch": (v) => `@@ -1 +1,3 @@\n-old\n+Password:\n+\n+${v}\n`,
  "added lines without the patch's header": (v) => `+Password:\n+${v}\n+more`,
  "a changed line of a patch": (v) => `@@ -1,2 +1,2 @@\n-password: old\n+password: ${v}\n`,
  "a card's one line": (v) => `echo ⏎ Password: ⏎ ${v} ⏎ next`,
  "a patch on a card's one line": (v) => `@@ -1 +1,3 @@ ⏎ -old ⏎ +Password: ⏎ + ⏎ +${v} ⏎ `,
  "a suffix": (v) => `DB_PASSWORD_PROD=${v} ./x.sh`,
  "a short name in the environment": (v) => `DB_PASS=${v} ./x.sh`,
  "one word": (v) => `dbpass=${v} ./x.sh`,
  "one word in capitals": (v) => `ADMINPASS=${v} ./x.sh`,
  "one word that holds another label": (v) => `ROOTPASS=${v} ./x.sh`,
  "one word in YAML": (v) => `smtppass: ${v}`,
  "one word, pw": (v) => `rootpw=${v}`,
  "one word, password": (v) => `dbpassword: ${v}`,
  "one word in a patch": (v) => `@@ -1 +1,2 @@\n a\n+userpass=${v}\n`,
  "an option of one word": (v) => `x --dbpass ${v}`,
  "an option of one word with one dash": (v) => `keytool -storepass ${v} -list`,
  "DB_PW": (v) => `export DB_PW='${v}'`,
  "a number behind the name": (v) => `password1 = ${v}`,
  "a word behind the name": (v) => `passwordValue: ${v}`,
  "an option": (v) => `./x.sh --db-password ${v} --port 1`,
  "a short option name": (v) => `./x.sh --pass ${v}`,
  "SQL": (v) => `psql -c "ALTER ROLE a PASSWORD '${v}'"`,
  "SQL, a new user": (v) => `CREATE USER a WITH PASSWORD '${v}';`,
  "SQL, identified by": (v) => `CREATE USER 'a'@'%' IDENTIFIED BY '${v}';`,
  "name and value in YAML": (v) => `env:\n  - name: DB_PASSWORD\n    value: ${v}\n`,
  "name and value in JSON": (v) => JSON.stringify({ name: "DB_PASSWORD", value: v }, null, 2),
  "name and value in a tag": (v) => `<add key="password" value="${v}"/>`,
  "name and value in a patch": (v) => `@@ -1 +1,3 @@\n env:\n+  - name: DB_PASSWORD\n+    value: ${v}\n`,
  "a changed value in a patch": (v) => `@@ -1,2 +1,2 @@\n   - name: DB_PASSWORD\n-    value: old\n+    value: ${v}\n`,
  "a YAML block": (v) => `password: |\n  ${v}`,
  "a folded YAML block": (v) => `password: >-\n    ${v}\n`,
  "a YAML block in a patch": (v) => `@@ -1,2 +1,2 @@\n password: |\n-  old\n+  ${v}\n`,
  "a YAML anchor": (v) => `password: &pw ${v}`,
  "a tag": (v) => `<password>${v}</password>`,
  "tags of a page": (v) => `<b>Password:</b> <code>${v}</code>`,
  "a no-break space": (v) => `password:\u00a0${v}`,
  "a list": (v) => `Passwords:\n- ${v}\n`,
  "a JSON list": (v) => JSON.stringify({ passwords: [v] }),
  "set to": (v) => `password set to ${v}`,
  "German": (v) => `Passwort: ${v}`,
  "Spanish": (v) => `contraseña: ${v}`,
  "Russian, whose password": (v) => `Пароль администратора: ${v}`,
  "Russian, a list": (v) => `Пароли:\n- ${v}`,
  "passphrase": (v) => `Passphrase: ${v}`,
  "Russian": (v) => `пароль: ${v}`,
  "Russian, next line": (v) => `Пароль:\n${v}`,
  "Russian, bold and a dash": (v) => `**Пароль** — \`${v}\``,
  "Russian, words before the colon": (v) => `Пароль от базы: ${v}`,
};
const KEY_FORMS: Record<string, (value: string) => string> = {
  "pass": (v) => `pass: ${v}`,
  "beside the label in quotes": (v) => `password "${v}"`,
  "PIN": (v) => `PIN: ${v}`,
  "access code": (v) => `Access code: ${v}`,
  "accesskey": (v) => `accesskey=${v}`,
  "authtoken": (v) => `authtoken=${v}`,
  "an environment's RENDER_PASS": (v) => `RENDER_PASS=${v}`,
  "a key with a suffix": (v) => `API_KEY_PROD=${v}`,
  "encryption key": (v) => `ENCRYPTION_KEY=${v}`,
  "set by a call": (v) => `user.setPassword("${v}");`,
  "API key": (v) => `API key: ${v}`,
  "API key, next line": (v) => `API key:\n${v}`,
  "API key, code block": (v) => `API key:\n${FENCE}\n${v}\n${FENCE}`,
  "API key, bold and a dash": (v) => `**API key** — \`${v}\``,
  "API key, bold": (v) => `**API key** \`${v}\``,
  "api_key": (v) => `api_key: ${v}`,
  "client secret": (v) => `Client secret:\n${v}`,
  "access key": (v) => `access key = ${v}`,
  "token": (v) => `Token: ${v}`,
  "token, next line": (v) => `Token:\n${v}`,
  "Russian token": (v) => `Токен: ${v}`,
  "Russian API key": (v) => `API-ключ: ${v}`,
  "Russian secret key": (v) => `Секретный ключ:\n${v}`,
};

/** Ordinary text and code: not one character of it changes. */
const READABLE: string[] = [
  // A commit, a checksum, an id, a step of some work, a contact or an error by its number.
  "echo 'pin: 5f1c09a' >> notes.md", "Release pin: `5f1c09ab77de42015f1c09ab77de42015f1c09ab`", "pin: \"5f1c09ab77de42015f1c09ab77de42015f1c09ab\"", "keryx review show review-security-code:9f41c07ab2de", "\"id\": \"review-security-code-w7:S-1301\"", "review-security-code:routed-out:f475fe3bc833",
  "\"src/api/refresh-token.ts\": \"5f1c09ab77de42015f1c09ab77de42015f1c09ab77de42015f1c09ab77de4201\"", "\"src/auth/reset-password.ts\": \"5f1c09ab77de42015f1c09ab77de42015f1c09ab77de42015f1c09ab77de4201\"", "login-password.tsx: 3f9a1c2",
  "pin: \"GPIO13b\"", "access_code: \"E1042x\"", "security codes: SEC-12a", "renderPass: \"gbuffer2x\"", "render pass: rgba16f", "mutation pass: M-E02-5a, 5b", "\"pass_criteria\": [\n  \"Pins `some-org/action@v2` to a commit such as 3c9e41d7ab.\"\n]",
  "bypass=Zq8vLm3xTr", "const compass = Zq8vLm3xTr;", "multipass: ubuntu22x", "monkey: banana2x",
  "src/a.ts#readToken=>src/lib/b2.ts#open", "{\"id\":\"a.ts#globToken=>/[a-z0-9]{4,}/.test\"}", "const token = match![1]!;", "f(\"password:\".repeat(40_000));",
  // Prose.
  "password: required", "Password: required, at least 8 characters", "the password: field is empty", "The password is required.", "The password is stored in the keychain.", "password: see README.md",
  "password: must contain 12 characters", "Password: 8-64 characters", "Password: 12characters minimum", "password: optional", "Password: not set", "Password:\nrequired", "Password:\n\n- at least 12 characters\n- one digit",
  "The password was changed on 2026-12-24.", "The password was removed in these commits:\n- 1f0c9ab", "The token was changed in:\n- src/auth2.ts", "password: 2026-12-24", "Password expires: 30days", "password: same-as-before", "password: read-only", "password: case-in-sensitive", "The password is base64-encoded.", "The password is hashed with argon2id.",
  "password: sha256", "password: bcrypt", "password: argon2id", "password hash: HMAC-SHA256", "password: AES-256-GCM", "secret: base64", "token: HS256", "Token: OAuth2", "the token is ES256-signed", "encryption key: AES-256", "API key: UUID v4",
  "Tokens: 128000", "tokens: 12345678", "token limit: 200000", "max_tokens: 4096", "Password reset: step 2 of 3", "password policy: v2.1", "The token limit was reached in run 18.",
  "**Token:** expires in 24 hours", "**API key** rules:\n- never commit it", "**Password** — required", "**Password** - at least 12 characters", "API key:\nsee README.md", "The API key: rotate it every 90days", "secret: Ready", "Secrets:\n- one\n- two",
  "пароль: обязателен", "Пароль: не задан", "Пароль не менее 12 символов", "пароль изменён 2026-12-24", "Токен: истёк", "Пароль:\nобязателен", "Пароль хранится в файле config2.yml",
  "fix(token): keep the reader open", "feat(password): add reset2 page", "docs: password: explain the field", "Fixed the token\n`parseTokenV2FromHeader`", "The password check is in `src/login2.ts`.",
  // Placeholders and masks.
  "password: ********", "password: ••••••••", "password: xxxxxxxx", "password: <password>", "password: <your-password-1>", "password: [REDACTED:secret]", "password: {{ db_password1 }}", "password: ${DB_PASSWORD1}", "password: $DB_PASSWORD1", "password: %DB_PASSWORD1%",
  "password: \"\"", "password: null", "password: undefined", "password: ...", "password: your-password", "password: my-password-here", "API key: your-api-key-here", "token: $(cat token1.txt)", "password: !secret db_password1", "password: *anchor1", "password: @password1", "WHERE password = :password1",
  // Types and code.
  "password: string", "password: string;", "password?: string | undefined;", "token: string", "function login(user: string, password: string): Promise<void> {", "password: Buffer", "password: Uint8Array", "secret: Uint8Array;", "token: Token2;", "password: varchar(255)", "password VARCHAR(255) NOT NULL",
  "password: z.string().min(8)", "password: process.env.DB_PASSWORD1", "password: process.env.X,", "password: config.db.password2", "password = os.environ[\"DB_PASSWORD1\"]", "password = os.getenv(\"DB_PASSWORD1\")", "const password = readPassword2(file);", "const token = await getToken2();", "const { password: hashed2 } = user;",
  "password: newPassword1,", "password: inputPassword2, user: name1", "this.password = password2;", "if (password === password2) return;", "password => hash2(password)", "password: user.password!", "token: ++nonce1", "token: refreshTokenV2", "return { token: tokenV2 };",
  "password: /^[a-z0-9]{8,}$/", "<input type=\"password\" name=\"password2\">", "type: \"password\"", "case \"password\": return field2;", "--color-token: #1a2b3c;", "token: #a1b2c3", "secret: 0x1f2e3d", "password:\n  type: string\n  minLength: 8", "password:\n  valueFrom:\n    secretKeyRef: db2", "secretName: app-tls2",
  "password: src/security/password2.ts", "password:\nsrc/security/detect/entropy2.ts", "password: ./secrets/db1.txt", "password: /run/secrets/db1", "API key: config/keys2.yml", "secret: id_rsa2.pub", "password: https://example.com/reset2",
  "interface Login { user: string; password: string; token?: string }", "def login(user: str, password: str) -> None:", "password: Option<String>,", "pub password: String,", "password string `json:\"password\"`", "@Column() password: string;", "password: { type: String, required: true }", "password: Joi.string().min(12)", "password: Type.String({ minLength: 8 })",
  "expect(form.password).toBe(password2)", "password: undefined as string2", "props: { token: Token; onClose(): void }", "const token = tokens[index + 1];", "token = next_token2()", "token: T extends Token2 ? A : B", "password=${PASSWORD1}", "export token=$TOKEN2", "password: () => prompt2()", "password: this.form.value.password2,", "password: req.body.password1",
  "password: secrets.DB_PASSWORD1", "password: ${{ secrets.DB_PASSWORD1 }}", "password: vault:db/app1", "password: file:./pw1.txt", "-  password: string;\n+  password: string | null;", "@@ -1,2 +1,2 @@\n-const password = readPassword1();\n+const password = readPassword2();",
  // Names that say something about a secret, and words that only hold one of its letters.
  "passwordHash: ab12cd34", "passwordField: input2x", "PASSWORD_MIN_LENGTH=12", "password_changed_at: 2026-12-24", "tokenExpiresAt: 1798160066161", "passwordPolicy: strong2x", "bypass: route2x", "compass: north2x", "passed: 12", "pass: 12, fail: 0", "pass: true", "pass: step2x",
  "pin: M9 4h6l", 'pin: "M9 4h6l-1 5 4 3v2H6v-2l4-3zM12 14v7"', "kinds = i === 0 ? 'pass':i===1 ? 'fail' : 'none';", "--password-file db1.txt", "--no-password", "tool --pass", "- name: DB_HOST\n  value: db1.example", "- name: DB_PASSWORD\n  valueFrom:\n    secretKeyRef: db2", "- name: DB_PASSWORD\n  value: ${DB_PASSWORD1}",
  "password: |\n  required", "<password>required</password>", "<label>Password</label>", "Пароль администратора: обязателен", "Политика пароля: 12 символов", "password should be long", "Password set to expire.", "WITH PASSWORD '${DB_PASSWORD1}'", "password \"required\"",
  // Commands.
  "grep -rn \"password: \" src2/app", "rg 'token:' src/auth2", "git commit -m \"password: explain the field\"", "git log --grep=password | head2", "keryx ctx rg \"password\" src/acp2", "sort token | uniq2", "docker login --password-stdin", "cat password.txt | base64",
  // Tables and lists.
  "| Password | required |", "| Token | string |", "| Field | Password |\n|---|---|\n| type | string |", "| Token | Meaning |\n|---|---|\n| ident2 | a name |", "| token | v2beta1 |", "- token: 3/4", "- password: 1 of 3 tries left", "- Password: yes", "token: item42", "Token: 12k in, 3k out",
];

const formCases = [
  ...Object.entries(FORMS).flatMap(([name, form]) => [...RANDOM, ...CHOSEN].map((value) => ({ name, value, text: form(value) }))),
  ...Object.entries(KEY_FORMS).flatMap(([name, form]) => RANDOM.map((value) => ({ name, value, text: form(value) }))),
];

describe("a password, key or token under its label", () => {
  test.each([...Object.entries(FORMS), ...Object.entries(KEY_FORMS)].map(([name]) => name))("is masked: %s", (name) => {
    const cases = formCases.filter((entry) => entry.name === name);
    expect(cases.length).toBeGreaterThan(0);
    // The text around the value stays: only marks that close it may go with it.
    const wrong = cases.filter(({ value, text }) => {
      const shown = redactSensitiveLines(text);
      const [before] = text.split(value);
      return shown.includes(value) || !shown.startsWith(before!) || !shown.includes("[REDACTED");
    });
    expect(wrong.map(({ text }) => text)).toEqual([]);
  });

  test("the tables are wide", () => {
    expect(formCases.length).toBeGreaterThan(800);
    expect(READABLE.length).toBeGreaterThan(150);
    expect(new Set(READABLE).size).toBe(READABLE.length);
  });

  test("a quoted phrase with a random word in it is masked whole", () => {
    expect(redactSensitiveLines(`password: "two words ${RANDOM[1]}"`)).toBe('password: "[REDACTED:secret]"');
  });

  test("the old and the new value below a label that a patch leaves as it is", () => {
    expect(redactSensitiveLines(`@@ -1,2 +1,2 @@\n Password:\n-${RANDOM[0]}\n+${RANDOM[1]}\n`)).toBe("@@ -1,2 +1,2 @@\n Password:\n-[REDACTED:secret]\n+[REDACTED:secret]\n");
  });

  test("the text around the value stays", () => {
    expect(redactSensitiveLines(`Done.\n\n**Password:** \`${RANDOM[1]}\` (for ann).\nBye.`)).toBe("Done.\n\n**Password:** `[REDACTED:secret]` (for ann).\nBye.");
    expect(redactSensitiveLines(`login(user=ann,password=${RANDOM[1]},port=22)`)).toBe("login(user=ann,password=[REDACTED:secret],port=22)");
  });
});

describe("ordinary text and code", () => {
  test.each(READABLE)("stays as it is: %s", (text) => {
    expect(redactSensitiveLines(text)).toBe(text);
  });
});

test("tool output is not masked by its labels: the rule is for text shown to a person", () => {
  const text = `password: ${RANDOM[1]}`;
  expect(redactSensitiveText(text)).toBe(text);
  expect(redactSensitiveLines(text)).not.toBe(text);
});

test("hostile text is read in linear time", () => {
  const started = performance.now();
  detectLabelledPasswords("token ".repeat(40_000));
  detectLabelledPasswords("password".repeat(40_000));
  detectLabelledPasswords("DB_PASS_".repeat(40_000));
  detectLabelledPasswords("name: password ".repeat(20_000));
  detectLabelledPasswords(`пароль ${"слово ".repeat(40_000)}`);
  detectLabelledPasswords("password:<br ".repeat(20_000));
  detectLabelledPasswords("password:".repeat(40_000));
  detectLabelledPasswords(`${"password for the ".repeat(20_000)}:`);
  detectLabelledPasswords(`password:${" ".repeat(200_000)}x`);
  detectLabelledPasswords(`${"| password ".repeat(4_000)}|\n${"|---".repeat(4_000)}|\n${"| a ".repeat(4_000)}|`);
  detectLabelledPasswords(`password: ${"a-".repeat(100_000)}`);
  // The limit tells linear from quadratic, not fast from slow: a loaded CI runner needed 3.1 s for linear work.
  expect(performance.now() - started).toBeLessThan(15_000);
}, 60_000);
