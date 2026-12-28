// `read_file` on a picture, and on a file the operator sent that keryx keeps outside the project.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { acpAwareReadFileTool } from "../../../acp/capability-tools";
import { MAX_IMAGE_BYTES } from "../../images/image-file";
import { PNG } from "../../images/sample-images.test-support";
import { builtinReadOnlyTools, type InteractiveTool } from "./interactive-tools";

let base: string;
let root: string;
let readFile: InteractiveTool;
const savedHome = process.env.KERYX_HOME;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "read-pictures-")));
  root = path.join(base, "project");
  mkdirSync(root);
  process.env.KERYX_HOME = path.join(base, "home");
  readFile = builtinReadOnlyTools(root).find((tool) => tool.definition.name === "read_file")!;
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.KERYX_HOME;
  else process.env.KERYX_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

test("a picture is opened by its content, whatever its name", async () => {
  writeFileSync(path.join(root, "shot.txt"), PNG);
  const result = await readFile.invoke({ path: "shot.txt" });
  expect(result).toMatchObject({ isError: false, image: { mime: "image/png", width: 37, height: 21 } });
  expect(result.image!.bytes).toEqual(PNG);
  expect(result.output).toContain("37x21 px");
  expect(result.untrusted).toBeUndefined();
});

test("a text file named like a picture stays text", async () => {
  writeFileSync(path.join(root, "note.png"), "just text");
  expect(await readFile.invoke({ path: "note.png" })).toEqual({ output: "just text", isError: false });
});

test("a picture that is too heavy, too large in pixels or damaged is an error the model can act on", async () => {
  writeFileSync(path.join(root, "heavy.png"), Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES)]));
  const wide = Buffer.from(PNG);
  wide.writeUInt32BE(9000, 16);
  writeFileSync(path.join(root, "wide.png"), wide);
  writeFileSync(path.join(root, "cut.png"), PNG.subarray(0, 14));
  for (const [file, reason] of [["heavy.png", "smaller copy"], ["wide.png", "9000x21 px"], ["cut.png", "damaged"]] as const) {
    const result = await readFile.invoke({ path: file });
    expect(result.isError).toBe(true);
    expect(result.image).toBeUndefined();
    expect(result.output).toContain(reason);
  }
});

test("files the operator sent open by path as outside text, and nothing around them does", async () => {
  const telegram = path.join(base, "home", ".keryx", "assistant", "telegram-files");
  mkdirSync(telegram, { recursive: true });
  writeFileSync(path.join(telegram, "a.png"), PNG);
  writeFileSync(path.join(telegram, "b.txt"), "from telegram");
  expect(await readFile.invoke({ path: path.join(telegram, "a.png") })).toMatchObject({ isError: false, untrusted: true, image: { width: 37 } });
  expect(await readFile.invoke({ path: path.join(telegram, "b.txt") })).toEqual({ output: "from telegram", isError: false, untrusted: true });

  const desktop = mkdtempSync(path.join(tmpdir(), "keryx-chat-images-"));
  try {
    writeFileSync(path.join(desktop, "file-1.png"), PNG);
    expect(await readFile.invoke({ path: path.join(desktop, "file-1.png") })).toMatchObject({ isError: false, untrusted: true });
    symlinkSync("/etc/hosts", path.join(desktop, "link.png"));
    writeFileSync(path.join(base, "home", ".keryx", "assistant", "secret.txt"), "secret");
    for (const refused of [path.join(desktop, "link.png"), path.join(telegram, "..", "secret.txt"), desktop]) {
      expect((await readFile.invoke({ path: refused })).output).toContain("path escapes the project root");
    }
  } finally {
    rmSync(desktop, { recursive: true, force: true });
  }
});

test("a client that reads files for keryx is not asked for a picture", async () => {
  writeFileSync(path.join(root, "a.png"), PNG);
  writeFileSync(path.join(root, "a.txt"), "disk");
  const viaClient = acpAwareReadFileTool(readFile, root, { fs: { readTextFile: true } }, async () => "client");
  expect((await viaClient.invoke({ path: "a.png" })).image?.width).toBe(37);
  expect((await viaClient.invoke({ path: "a.txt" })).output).toBe("client");
});
