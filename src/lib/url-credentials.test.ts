import { expect, test } from "bun:test";
import { maskUserInfo, redactCredentials } from "./url-credentials";

test("an address is shown with its user only when that is git", () => {
  for (const [text, shown] of [
    ["git+s3cret-value@example.invalid:acme.git#abc:skills/x/SKILL.md", "git+***@example.invalid:acme.git#abc:skills/x/SKILL.md"],
    ["git+git@example.invalid:acme.git#abc:x", "git+git@example.invalid:acme.git#abc:x"],
    ["fatal: 's3cret-value@example.invalid:acme.git' is gone", "fatal: '***@example.invalid:acme.git' is gone"],
    ["(ssh://s3cret-value@example.invalid/a, path x)", "(ssh://***@example.invalid/a, path x)"],
    ["ssh://git@example.invalid/a.git", "ssh://git@example.invalid/a.git"],
    ["skills/house@2: not read", "skills/house@2: not read"],
  ] as const) {
    expect(maskUserInfo(text)).toBe(shown);
  }
});

test("redactCredentials masks a password, a token used as a user, and a query as well", () => {
  for (const [text, shown] of [
    ["https://user:s3cret-value@example.invalid/a.git", "https://***@example.invalid/a.git"],
    ["user:s3cret-value@example.invalid", "***@example.invalid"],
    ["https://example.invalid/a.git?token=s3cret-value", "https://example.invalid/a.git?***"],
    ["https://example.invalid/a.git", "https://example.invalid/a.git"],
  ] as const) {
    expect(redactCredentials(text)).toBe(shown);
  }
});
