import { expect, test } from "bun:test";
import { playwrightTest, testName, usesRefs, type RunStep } from "./playwrightTest";

const body = (...steps: RunStep[]) => {
  const code = playwrightTest(steps);
  return code.split("\n").filter((l) => l.startsWith("  ") && !l.startsWith("  field")).map((l) => l.trim());
};

test("a run becomes a test that does the same", () => {
  expect(playwrightTest([
    { action: "navigate", url: "http://localhost:3000/login" },
    { action: "fill", target: { label: "Email" }, text: "a@b.test" },
    { action: "fill", target: { label: "Password" }, text_env: "KERYX_TEST_PASSWORD", submit: true },
    { action: "expect", text: "Welcome" },
  ])).toBe(`import { expect, test } from "@playwright/test";

test("login Welcome", async ({ page }) => {
  await page.goto("http://localhost:3000/login");
  await page.getByLabel("Email").fill("a@b.test");
  await page.getByLabel("Password").fill(process.env.KERYX_TEST_PASSWORD ?? "");
  await page.getByLabel("Password").press("Enter");
  await expect(page.getByText("Welcome").first()).toBeVisible();
});
`);
});

test("each way to name an element and each action has its counterpart", () => {
  const css = { css: "#a" };
  expect(body(
    { action: "click", target: { role: "button", name: "Save \"it\"", exact: true, nth: 1 }, accept_dialog: true },
    { action: "double_click", target: { testid: "row" } },
    { action: "press", key: "Mod+Shift+K" },
    { action: "press", key: "Enter", target: { placeholder: "Find" } },
    { action: "drag", target: css, onto: { text: "Bin" } },
    { action: "scroll", to: "bottom" },
    { action: "scroll", target: css },
    { action: "resize", width: 390, height: 844 },
    { action: "upload", target: css, files: ["fixtures/a.png"] },
    { action: "select", target: css, options: ["Pro"] },
  )).toEqual([
    `page.once("dialog", (dialog) => dialog.accept());`,
    `await page.getByRole("button", { name: "Save \\"it\\"", exact: true }).nth(1).click();`,
    `await page.getByTestId("row").dblclick();`,
    `await page.keyboard.press("ControlOrMeta+Shift+K");`,
    `await page.getByPlaceholder("Find").press("Enter");`,
    `await page.locator("#a").dragTo(page.getByText("Bin"));`,
    `await page.evaluate((y) => window.scrollTo(0, y), 100000);`,
    `await page.locator("#a").scrollIntoViewIfNeeded();`,
    `await page.setViewportSize({ width: 390, height: 844 });`,
    `await page.locator("#a").setInputFiles(["fixtures/a.png"]);`,
    `await page.locator("#a").selectOption(["Pro"]);`,
  ]);
});

test("expectations keep their meaning", () => {
  const css = { css: "li" };
  expect(body(
    { action: "expect", target: css, count: 0 },
    { action: "expect", target: css, count: 3, text: "One" },
    { action: "expect", target: css, state: "hidden", timeout_ms: 900 },
    { action: "expect", target: css, state: "unchecked" },
    { action: "expect", target: css, value: "Pro" },
    { action: "expect", url: "/done?a=1" },
  )).toEqual([
    `await expect(page.locator("li")).toHaveCount(0);`,
    `await expect(page.locator("li")).toHaveCount(3);`,
    `await expect(page.locator("li").first()).toContainText("One", { ignoreCase: true });`,
    `await expect(page.locator("li").first()).toBeHidden({ timeout: 900 });`,
    `await expect(page.locator("li")).not.toBeChecked();`,
    `await expect.poll(() => shownValue(page.locator("li"))).toBe("Pro");`,
    `await expect(page).toHaveURL(new RegExp("/done\\\\?a=1"));`,
  ]);
  const watched = playwrightTest([{ action: "expect", no_console_errors: true, no_failed_requests: true }]);
  expect(watched.indexOf(`page.on("pageerror"`) < watched.indexOf("expect(consoleErrors)")).toBe(true);
  expect(watched).toContain("expect(failedRequests).toEqual([]);");
});

test("a name for the file, and refs that end with their page", () => {
  expect(testName([])).toBe("browser test");
  expect(testName([{ action: "navigate", url: "localhost:3000/a/b" }, { action: "expect", target: { role: "button", name: "Pay" } }])).toBe("a b Pay");
  expect(usesRefs([{ action: "click", target: { ref: "e1" } }])).toBe(true);
  expect(usesRefs([{ action: "click", target: { label: "x" } }])).toBe(false);
});
