// A browser test the agent did (`browser_run`) as a Playwright test: what the project runs without Keryx, in CI too.

/** How a step names an element (`chromium/agent.rs`, `Locator`). */
interface Target {
  ref?: string;
  role?: string;
  name?: string;
  text?: string;
  label?: string;
  placeholder?: string;
  testid?: string;
  css?: string;
  exact?: boolean;
  nth?: number;
}

/** A step of `browser_run` (`chromium/scenario.rs`, `Step`). */
export interface RunStep {
  action: string;
  target?: Target;
  onto?: Target;
  text?: string;
  text_env?: string;
  submit?: boolean;
  options?: string[];
  key?: string;
  url?: string;
  files?: string[];
  to?: "top" | "bottom";
  dx?: number;
  dy?: number;
  width?: number;
  height?: number;
  full_page?: boolean;
  accept_dialog?: boolean;
  dialog_text?: string;
  state?: "visible" | "hidden" | "enabled" | "disabled" | "checked" | "unchecked";
  value?: string;
  count?: number;
  no_console_errors?: boolean;
  no_failed_requests?: boolean;
  timeout_ms?: number;
}

const str = (s: string) => JSON.stringify(s);
const address = (url: string) => (/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `http://${url}`);
/** Far enough to reach the end of any page. */
const FAR = 100_000;

/** A `ref` lasts only while its page is open, so a test with one can be neither repeated nor saved. */
export const usesRefs = (steps: readonly RunStep[]) => steps.some((s) => s.target?.ref !== undefined || s.onto?.ref !== undefined);

function find(t: Target): string {
  const options = (name?: string) => {
    const parts = [...(name === undefined ? [] : [`name: ${str(name)}`]), ...(t.exact ? ["exact: true"] : [])];
    return parts.length ? `, { ${parts.join(", ")} }` : "";
  };
  const found =
    t.role !== undefined ? `getByRole(${str(t.role)}${options(t.name)})`
    : t.text !== undefined ? `getByText(${str(t.text)}${options()})`
    : t.label !== undefined ? `getByLabel(${str(t.label)}${options()})`
    : t.placeholder !== undefined ? `getByPlaceholder(${str(t.placeholder)}${options()})`
    : t.testid !== undefined ? `getByTestId(${str(t.testid)})`
    : `locator(${str(t.css ?? "")})`;
  return `page.${found}${t.nth === undefined ? "" : `.nth(${t.nth})`}`;
}

function expectations(s: RunStep): string[] {
  const at = s.timeout_ms === undefined ? "" : `timeout: ${s.timeout_ms}`;
  const only = at && `{ ${at} }`;
  const more = at && `, { ${at} }`;
  const lines: string[] = [];
  if (s.no_console_errors || s.no_failed_requests) lines.push(`await page.waitForLoadState("networkidle");`);
  if (s.no_console_errors) lines.push("expect(consoleErrors).toEqual([]);");
  if (s.no_failed_requests) lines.push("expect(failedRequests).toEqual([]);");
  if (s.url !== undefined) lines.push(`await expect(page).toHaveURL(new RegExp(${str(s.url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))})${more});`);
  const target = s.target ? find(s.target) : s.text === undefined ? null : find({ text: s.text });
  if (target === null) return lines;
  if (s.count !== undefined) lines.push(`await expect(${target}).toHaveCount(${s.count}${more});`);
  if (s.count === 0) return lines;
  // Of several matches the first is judged.
  const one = s.count !== undefined || !s.target ? `${target}.first()` : target;
  const state = { hidden: "toBeHidden", enabled: "toBeEnabled", disabled: "toBeDisabled", checked: "toBeChecked", unchecked: "not.toBeChecked", visible: "toBeVisible" }[s.state ?? "visible"];
  const said = s.value !== undefined || (s.target !== undefined && s.text !== undefined);
  if (s.state !== undefined || (s.count === undefined && !said)) lines.push(`await expect(${s.state === "hidden" ? `${target}.first()` : one}).${state}(${only});`);
  if (s.state === "hidden") return lines;
  if (s.value !== undefined) lines.push(`await expect.poll(() => shownValue(${one})${more}).toBe(${str(s.value)});`);
  if (s.target && s.text !== undefined) lines.push(`await expect(${one}).toContainText(${str(s.text)}, { ignoreCase: true${at && `, ${at}`} });`);
  return lines;
}

function scroll(s: RunStep): string[] {
  const dy = s.to === "top" ? -FAR : s.to === "bottom" ? FAR : (s.dy ?? 0);
  const wheel = `await page.mouse.wheel(${s.dx ?? 0}, ${dy});`;
  if (!s.target) return s.to ? [`await page.evaluate((y) => window.scrollTo(0, y), ${s.to === "top" ? 0 : FAR});`] : [wheel];
  return s.to || s.dx || s.dy ? [`await ${find(s.target)}.hover();`, wheel] : [`await ${find(s.target)}.scrollIntoViewIfNeeded();`];
}

function code(s: RunStep, index: number): string[] {
  const on = find(s.target ?? {});
  switch (s.action) {
    case "navigate": return [`await page.goto(${str(address(s.url ?? ""))});`];
    case "back": return ["await page.goBack();"];
    case "forward": return ["await page.goForward();"];
    case "reload": return ["await page.reload();"];
    case "click": return [`await ${on}.click();`];
    case "double_click": return [`await ${on}.dblclick();`];
    case "hover": return [`await ${on}.hover();`];
    case "fill": return [
      `await ${on}.fill(${s.text_env === undefined ? str(s.text ?? "") : `process.env.${s.text_env} ?? ""`});`,
      ...(s.submit ? [`await ${on}.press("Enter");`] : []),
    ];
    case "check": return [`await ${on}.check();`];
    case "uncheck": return [`await ${on}.uncheck();`];
    case "select": return [`await ${on}.selectOption(${JSON.stringify(s.options ?? [])});`];
    case "press": return [`await ${s.target ? on : "page.keyboard"}.press(${str((s.key ?? "").replace(/^Mod\+|(?<=\+)Mod\+/g, "ControlOrMeta+"))});`];
    case "scroll": return scroll(s);
    case "drag": return [`await ${on}.dragTo(${find(s.onto ?? {})});`];
    case "upload": return [`await ${on}.setInputFiles(${JSON.stringify(s.files ?? [])});`];
    case "resize": return [`await page.setViewportSize({ width: ${s.width ?? 1280}, height: ${s.height ?? 720} });`];
    case "expect": return expectations(s);
    case "screenshot": {
      const path = `path: test.info().outputPath("step-${index + 1}.png")`;
      return [s.target ? `await ${on}.screenshot({ ${path} });` : `await page.screenshot({ ${path}${s.full_page ? ", fullPage: true" : ""} });`];
    }
    default: return [`// Step ${index + 1} (${s.action.replace(/\W/g, " ")}) has no Playwright counterpart.`];
  }
}

/** A short name for the test: where it begins and what it last looks for. */
export function testName(steps: readonly RunStep[]): string {
  const url = steps.find((s) => s.action === "navigate")?.url;
  const path = url && URL.canParse(address(url)) ? new URL(address(url)).pathname : "";
  const last = steps.filter((s) => s.action === "expect" && (s.text ?? s.target?.name ?? s.target?.text)).at(-1);
  const words = `${path.replace(/[^\p{L}\p{N}]+/gu, " ")} ${last ? (last.text ?? last.target?.name ?? last.target?.text ?? "") : ""}`;
  return words.replace(/\s+/g, " ").trim().slice(0, 80) || "browser test";
}

export function playwrightTest(steps: readonly RunStep[]): string {
  const body = steps.flatMap((s, i) => {
    const dialog = s.accept_dialog ?? s.dialog_text !== undefined;
    return [
      // Without this Playwright dismisses a dialog, as the step did.
      ...(dialog ? [`page.once("dialog", (dialog) => dialog.accept(${s.dialog_text === undefined ? "" : str(s.dialog_text)}));`] : []),
      ...code(s, i),
    ];
  });
  const any = (key: "no_console_errors" | "no_failed_requests" | "value") => steps.some((s) => s.action === "expect" && s[key] !== undefined && s[key] !== false);
  const watch = [
    ...(any("no_console_errors") ? [
      "const consoleErrors: string[] = [];",
      `page.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });`,
      `page.on("pageerror", (error) => consoleErrors.push(error.message));`,
    ] : []),
    ...(any("no_failed_requests") ? [
      "const failedRequests: string[] = [];",
      `page.on("requestfailed", (request) => failedRequests.push(request.url()));`,
      "page.on(\"response\", (response) => { if (response.status() >= 400) failedRequests.push(`${response.status()} ${response.url()}`); });",
    ] : []),
  ];
  const value = any("value") ? `
/** What a field shows: of a select, the chosen option's label. */
const shownValue = (field: Locator) =>
  field.evaluate((el) => (el instanceof HTMLSelectElement ? el.selectedOptions[0]?.label.trim() : (el as HTMLInputElement).value));
` : "";
  return `import { expect, test${value ? ", type Locator" : ""} } from "@playwright/test";
${value}
test(${str(testName(steps))}, async ({ page }) => {
${[...watch, ...body].map((l) => `  ${l}`).join("\n")}
});
`;
}
