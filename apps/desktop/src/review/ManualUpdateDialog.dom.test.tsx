import { expect, test } from "bun:test";
import { registerDom, unregisterDom } from "../test/dom";

test("legacy Auto update requires an explicit Manual choice", async () => {
  registerDom();
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ManualUpdateDialog } = await import("./ManualUpdateDialog");
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const choices: boolean[] = [];
  try {
    await React.act(async () => root.render(<ManualUpdateDialog review={{ repo: "org/repo", repositoryId: "r", viewer: "v", number: 42 }} onChoice={value => choices.push(value)} />));
    expect(document.body.textContent).toContain("org/repo #42");
    expect(document.body.textContent).toContain("token limits");
    expect(choices).toEqual([]);
    const buttons = [...document.querySelectorAll("button")];
    const manual = buttons.find(button => button.textContent === "Update in Manual mode");
    expect(manual).not.toBeUndefined();
    await React.act(async () => manual?.click());
    expect(choices).toEqual([true]);
    const cancel = buttons.find(button => button.textContent === "Cancel");
    await React.act(async () => cancel?.click());
    expect(choices).toEqual([true, false]);
  } finally {
    await React.act(async () => root.unmount());
    await unregisterDom();
  }
});
