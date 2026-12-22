// The voice plumbing: transcription and synthesis through an injected runner, and the plain recap.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assistantDirPath } from "./paths";
import { makeDir } from "./telegram.test-helpers";
import { fallbackRecap, hasCyrillic, type KeshaRunner, synthesizeSpeech, transcribeAudio, transcriptText, VoiceError } from "./voice";

let dir: string;
beforeEach(() => {
  dir = makeDir("voice");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});
const tmp = (): string[] => {
  const folder = path.join(assistantDirPath(dir), "voice-tmp");
  return existsSync(folder) ? readdirSync(folder) : [];
};

describe("transcribeAudio", () => {
  test("hands kesha a file, returns the trimmed text and removes the file", async () => {
    let existed = false;
    const run: KeshaRunner = async (args, options) => {
      existed = await Bun.file(args[0] as string).exists();
      expect(args.slice(1)).toEqual(["--format", "transcript", "-q"]);
      expect(options.timeoutMs).toBeGreaterThan(0);
      return "  hello there \n";
    };
    expect(await transcribeAudio(dir, new Uint8Array([1]), { run })).toBe("hello there");
    expect(existed).toBe(true);
    expect(tmp()).toEqual([]);
  });

  test("silence and a failing runner are errors with a short reason, and the file is still removed", async () => {
    await expect(transcribeAudio(dir, new Uint8Array([1]), { run: async () => " \n" })).rejects.toThrow("no speech was recognised");
    await expect(
      transcribeAudio(dir, new Uint8Array([1]), {
        run: async () => {
          throw new VoiceError("boom");
        },
      }),
    ).rejects.toThrow("boom");
    expect(tmp()).toEqual([]);
  });
});

describe("synthesizeSpeech", () => {
  test("asks for ogg-opus, picks Russian for Cyrillic, sends the text on stdin", async () => {
    const calls: string[] = [];
    const run: KeshaRunner = async (args, options) => {
      calls.push(`${args.join(" ").replace(/--out \S+/, "--out <f>")} | ${options.stdin}`);
      writeFileSync(args[args.indexOf("--out") + 1] as string, new Uint8Array([9, 9]));
      return "";
    };
    expect([...(await synthesizeSpeech(dir, "- hello", { run }))]).toEqual([9, 9]);
    await synthesizeSpeech(dir, "Привет", { run });
    expect(calls).toEqual(["say --format ogg-opus --out <f> | - hello", "say --format ogg-opus --out <f> --lang ru | Привет"]);
    expect(tmp()).toEqual([]);
  });

  test("no audio is an error", async () => {
    const run: KeshaRunner = async (args) => {
      writeFileSync(args[args.indexOf("--out") + 1] as string, new Uint8Array());
      return "";
    };
    await expect(synthesizeSpeech(dir, "x", { run })).rejects.toThrow("kesha produced no audio");
  });
});

describe("fallbackRecap", () => {
  test("keeps the first sentences of the prose, without code, links or marks", () => {
    const reply = "## Result\n\n**Two** tests fail. See [the log](https://x.test/a) and `a.ts`.\n\n```sh\nbun test\n```\n- third point here. Fourth.";
    expect(fallbackRecap(reply)).toBe("Result Two tests fail. See the log and . third point here.");
  });

  test("is at most 400 characters and empty for code only", () => {
    expect(fallbackRecap(`${"word ".repeat(200)}.`).length).toBeLessThanOrEqual(400);
    expect(fallbackRecap("```ts\nconst a = 1;\n```")).toBe("");
    expect(hasCyrillic("да")).toBe(true);
    expect(hasCyrillic("yes")).toBe(false);
  });
});

test("the language line kesha prints after a transcript is not part of it", () => {
  expect(transcriptText("Привет, это проверка.\n[lang: ru, confidence: 1.00]\n")).toBe("Привет, это проверка.");
  expect(transcriptText("[lang: en, confidence: 0.40]")).toBe("");
  expect(transcriptText("a [lang: ru] mention stays")).toBe("a [lang: ru] mention stays");
});
