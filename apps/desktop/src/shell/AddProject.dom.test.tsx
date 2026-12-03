import { afterAll, beforeAll, expect, test } from "bun:test";
import type { ComponentProps } from "react";
import type { Root } from "react-dom/client";
import type { SshFolders } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";
import type { AddProject } from "./AddProject";
import type { ProjectConfig } from "./projectConfig";

type Props = ComponentProps<typeof AddProject>;
let root: Root;
let act: (task: () => void | Promise<void>) => Promise<void>;
let renderDialog: (options: Partial<Props>) => Promise<ProjectConfig[]>;
beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  const component = (await import("./AddProject")).AddProject;
  const mount = document.createElement("div");
  document.body.append(mount);
  root = (await import("react-dom/client")).createRoot(mount);
  renderDialog = async options => {
    await act(() => root.render(null));
    const opened: ProjectConfig[] = [];
    await act(() => root.render(React.createElement(component, {
      allowSsh: true, onClose: () => {}, onOpen: async project => { opened.push(project); }, ...options,
    })));
    return opened;
  };
});
afterAll(async () => { await act(() => root.unmount()); await unregisterDom(); });

function input(label: string): HTMLInputElement {
  const item = [...document.querySelectorAll("label")].find(node => node.textContent?.trim() === label)?.querySelector("input");
  if (!item) throw new Error("Missing input " + label);
  return item;
}
async function write(label: string, value: string) {
  const item = input(label);
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(item, value);
    item.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function button(label: string): HTMLButtonElement {
  const item = [...document.querySelectorAll("button")].find(node => node.textContent?.trim() === label);
  if (!item) throw new Error("Missing button " + label);
  return item;
}
const click = (label: string) => act(async () => button(label).click());
const toggle = () => act(async () => input("Connect via SSH").click());
const home: SshFolders = { path: "/home/dev", parent: "/home", folders: ["work", "docs"] };
const publicKeyDenied = { code: "publicKeyDenied", message: "SSH public-key authentication was denied." };
const directory = (path: string, parent: string | null = home.path): SshFolders => ({ path, parent, folders: [] });

test("a relative remote folder explains why it cannot be opened and clears the error for an absolute path", async () => {
  await renderDialog({ listFolders: async () => home });
  await toggle();
  await write("SSH host alias", "devbox");
  await click("Connect");
  await write("Remote folder", "work");
  const path = input("Remote folder");
  expect(document.activeElement).toBe(path);
  expect(path.getAttribute("aria-invalid")).toBe("true");
  expect(document.getElementById(path.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Enter an absolute remote folder path.");
  expect(button("Go").disabled).toBe(true);
  expect(button("Open Project").disabled).toBe(true);
  await write("Remote folder", "/home/dev/work");
  expect(path.getAttribute("aria-invalid")).toBeNull();
  expect(path.getAttribute("aria-describedby")).toBeNull();
  expect(button("Go").disabled).toBe(false);
});

test("connects to the home directory, navigates up and down, then opens the chosen remote project with its references", async () => {
  const requests: [string, string | undefined][] = [];
  const opened = await renderDialog({ listFolders: async (host, path) => {
    requests.push([host, path]);
    return !path || path === home.path ? home : directory(path);
  } });
  await toggle();
  expect(button("Connect").disabled).toBe(true);
  await write("SSH host alias", "devbox");
  await click("Connect");
  expect(input("Remote folder").value).toBe(home.path);
  expect(document.activeElement).toBe(input("Remote folder"));
  expect(opened).toHaveLength(0);
  await click("docs");
  expect(document.body.textContent).toContain("No subfolders.");
  await click("Parent folder");
  await click("work");
  await write("Absolute remote reference path", "/srv/shared docs");
  await click("Add reference folder");
  await click("Open Project");
  expect(requests).toEqual([["devbox", undefined], ["devbox", "/home/dev/docs"], ["devbox", "/home/dev"], ["devbox", "/home/dev/work"]]);
  expect(opened).toEqual([{ name: "work", host: "devbox", path: "/home/dev/work", references: ["/srv/shared docs"] }]);
});

test("changing aliases clears the remote selection and references and ignores delayed folder responses", async () => {
  let finish!: (result: SshFolders) => void;
  const opened = await renderDialog({ listFolders: async (host, path) => {
    if (host === "first" && path) return await new Promise(resolve => { finish = resolve; });
    return host === "first" ? home : directory("/second/home", "/second");
  } });
  await toggle();
  await write("SSH host alias", "first");
  await click("Connect");
  await write("Absolute remote reference path", "/first/private");
  await click("Add reference folder");
  await click("work");
  expect(button("Open Project").disabled).toBe(true);
  await write("SSH host alias", "second");
  expect(button("Open Project").disabled).toBe(true);
  expect(document.querySelector('[aria-label="Remote project folder"]')).toBeNull();
  await click("Connect");
  await act(async () => finish(directory("/first/stale")));
  expect(input("Remote folder").value).toBe("/second/home");
  await click("Open Project");
  expect(opened).toEqual([{ name: "home", host: "second", path: "/second/home", references: [] }]);
});

test("the latest navigation wins and a failed connection or folder load can be retried", async () => {
  let tries = 0;
  let denied = true;
  let finish!: (result: SshFolders) => void;
  const opened = await renderDialog({ listFolders: async (_host, path) => {
    if (++tries === 1) throw new Error("Could not resolve host");
    if (!path) return home;
    if (path.endsWith("/work")) return await new Promise(resolve => { finish = resolve; });
    if (denied) throw new Error("Permission denied");
    return directory(path);
  } });
  await toggle();
  await write("SSH host alias", "some host");
  expect(button("Connect").disabled).toBe(true);
  await write("SSH host alias", "devbox");
  await click("Connect");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Could not resolve host");
  await click("Retry connection");
  await click("work");
  await click("docs");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Permission denied");
  expect(button("Open Project").disabled).toBe(true);
  denied = false;
  await click("Retry folder");
  await act(async () => finish(directory("/obsolete")));
  expect(input("Remote folder").value).toBe("/home/dev/docs");
  await write("Remote folder", "/absolute path");
  expect(button("Open Project").disabled).toBe(true);
  await click("Go");
  await click("Open Project");
  expect(opened[0]?.path).toBe("/absolute path");
});

test("local project and reference folder selections survive a visit to SSH settings", async () => {
  const opened = await renderDialog({ chooseFolder: async title => title?.includes("reference") ? "/docs" : "/project" });
  await click("Choose project folder…");
  await click("Add reference folder");
  await toggle();
  await toggle();
  await click("Open Project");
  expect(opened).toEqual([{ name: "project", path: "/project", references: ["/docs"] }]);
});

test("the local folder browser can confirm a temporary project and a reference with the system picker unavailable", async () => {
  const browseRequests: Array<string | undefined> = [];
  const opened = await renderDialog({
    chooseFolder: async () => { throw new Error("System chooser unavailable"); },
    listLocalFolders: async path => {
      browseRequests.push(path);
      return path ? directory(path, "/private/tmp") : home;
    },
  });
  await click("Choose project folder…");
  expect(input("Local folder").value).toBe(home.path);
  await write("Local folder", "/private/tmp/Project QA");
  expect(button("Choose Folder").disabled).toBe(true);
  await click("Go");
  await click("Choose Folder");
  expect(input("Project folder").value).toBe("/private/tmp/Project QA");
  expect(document.activeElement === input("Project folder")).toBe(true);
  await click("Add reference folder");
  await click("docs");
  await click("Choose Folder");
  await click("Open Project");
  expect(browseRequests).toEqual([undefined, "/private/tmp/Project QA", undefined, "/home/dev/docs"]);
  expect(opened).toEqual([{ name: "Project QA", path: "/private/tmp/Project QA", references: ["/home/dev/docs"] }]);
});

test("the local folder browser can cancel and discard a failed browse without changing the project path", async () => {
  const opened = await renderDialog({
    listLocalFolders: async path => {
      if (path === "/private/denied") throw new Error("Permission denied");
      return path ? directory(path) : home;
    },
  });
  await write("Project folder", "/project");
  await click("Choose project folder…");
  await write("Local folder", "/private/denied");
  await click("Go");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Permission denied");
  expect(button("Choose Folder").disabled).toBe(true);
  await act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  expect(document.activeElement === input("Project folder")).toBe(true);
  expect(input("Project folder").value).toBe("/project");
  await click("Choose project folder…");
  expect(input("Local folder").value).toBe("/project");
  await click("Choose Folder");
  await click("Open Project");
  expect(opened).toEqual([{ name: "project", path: "/project", references: [] }]);
});

test("an absolute local path opens a project after the native picker is cancelled", async () => {
  let completePick: (path: string | null) => void = () => {};
  let pickerMessage: string | undefined;
  const opened = await renderDialog({ chooseFolder: (_title, message) => new Promise(resolve => {
    pickerMessage = message;
    completePick = resolve;
  }) });
  const path = input("Project folder");
  expect(document.getElementById(path.getAttribute("aria-describedby") ?? "")?.textContent ?? "").toContain("absolute path");
  await click("Choose project folder…");
  expect(pickerMessage ?? "").toContain("click Cancel and paste the absolute path");
  expect(path.disabled).toBe(true);
  await act(async () => completePick(null));
  expect(path.disabled).toBe(false);
  expect(document.activeElement === path).toBe(true);
  await write("Project folder", "relative/path");
  expect(input("Project folder").getAttribute("aria-invalid")).toBe("true");
  expect(button("Open Project").disabled).toBe(true);
  await write("Project folder", "/work/Project QA");
  await click("Open Project");
  expect(opened).toEqual([{ name: "Project QA", path: "/work/Project QA", references: [] }]);
});

test("a project picker error is shown while the project path regains focus", async () => {
  await renderDialog({ chooseFolder: async () => { throw new Error("macOS could not open the folder picker."); } });
  await click("Choose project folder…");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("macOS could not open the folder picker.");
  expect(document.activeElement === input("Project folder")).toBe(true);
});

test("the browser keeps SSH visible and explains the native desktop requirement", async () => {
  await renderDialog({ allowSsh: false });
  const option = input("Connect via SSH");
  expect(option.disabled).toBe(true);
  expect(document.getElementById(option.getAttribute("aria-describedby")!)?.textContent).toBe("Open Keryx Desktop to connect over SSH.");
  expect(button("Choose project folder…").disabled).toBe(false);
});


test("can open a known absolute folder when the remote home cannot be listed", async () => {
  const opened = await renderDialog({ listFolders: async (_host, path) => {
    if (!path) throw new Error("This remote folder has too many entries to browse. Enter a more specific path.");
    return directory(path, "/");
  } });
  await toggle();
  await write("SSH host alias", "devbox");
  await click("Connect");
  await write("Remote folder", "/project");
  await click("Go");
  await click("Open Project");
  expect(opened[0]?.path).toBe("/project");
});

test("an SSH key can be unlocked after cancellation or a wrong phrase, then the folder opens", async () => {
  let unlocked = false;
  const failures = ["SSH key unlock cancelled.", "Check the passphrase and try again."];
  const opened = await renderDialog({
    listFolders: async () => {
      if (!unlocked) throw publicKeyDenied;
      return home;
    },
    unlockKey: async host => {
      expect(host).toBe("devbox");
      const failure = failures.shift();
      if (failure) throw new Error(failure);
      unlocked = true;
    },
  });
  await toggle();
  await write("SSH host alias", "devbox");
  await click("Connect");
  for (const message of [...failures]) {
    await click("Unlock SSH key…");
    expect(document.body.textContent).toContain(message);
    expect(button("Open Project").disabled).toBe(true);
  }
  await click("Unlock SSH key…");
  expect(input("Remote folder").value).toBe(home.path);
  await click("Open Project");
  expect(opened).toEqual([{ host: "devbox", path: home.path, name: "dev", references: [] }]);
});

test("unrelated connection failures do not offer key unlock", async () => {
  await renderDialog({ listFolders: async () => { throw { code: "other", message: "Banner: Permission denied (publickey,password). Host key verification failed." }; } });
  await toggle();
  await write("SSH host alias", "devbox");
  await click("Connect");
  expect(document.body.textContent).not.toContain("Unlock SSH key");
});

test("cancelled unlock errors disappear when the failed folder is dismissed or retried", async () => {
  let denied = true;
  await renderDialog({
    listFolders: async (_host, path) => {
      if (!path) return home;
      if (denied) throw publicKeyDenied;
      return directory(path);
    },
    unlockKey: async () => { throw new Error("SSH key unlock cancelled."); },
  });
  await toggle();
  await write("SSH host alias", "devbox");
  await click("Connect");
  await click("work");
  await click("Unlock SSH key…");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("SSH key unlock cancelled.");
  await click("Stay here");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(button("Open Project").disabled).toBe(false);
  await click("work");
  await click("Unlock SSH key…");
  denied = false;
  await click("Retry folder");
  expect(input("Remote folder").value).toBe("/home/dev/work");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

test("only a repeat public-key denial after unlock points to the host's SSH agent", async () => {
  let failure = publicKeyDenied;
  await renderDialog({
    listFolders: async () => { throw failure; },
    unlockKey: async () => {},
  });
  await toggle();
  await write("SSH host alias", "devbox");
  await click("Connect");
  await click("Unlock SSH key…");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Check the SSH agent for this host");
  failure = { code: "other", message: "Cannot read this remote folder." };
  await click("Unlock SSH key…");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(failure.message);
  expect(document.body.textContent).not.toContain("Check the SSH agent for this host");
  expect(document.body.textContent).not.toContain("Unlock SSH key…");
});
