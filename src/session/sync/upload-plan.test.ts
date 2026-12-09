import { describe, expect, test } from "bun:test";
import type { AppendRequest, ReplaceRequest, SessionSyncLimits } from "../../hub/session-sync/contract";
import { canonicalLine, contextDigest, EMPTY_PREFIX_DIGEST, prefixDigest, prefixDigestAt } from "./canonical";
import type { CheckoutGitState } from "./git-state";
import {
  clip,
  createRequestOf,
  fitCount,
  limitMessage,
  localLimitViolation,
  materialOf,
  metaOf,
  nextStep,
  StepPlanner,
  type Acknowledged,
  type SendStep,
  type Step,
  type UploadMaterial,
} from "./upload-plan";
import type { SessionUpload, UploadLine, UploadSummary } from "./upload-serializer";

/**
 * The planning half of the uploader, with no Hub and no files: what one request
 * carries, which limit a session breaks, and which request comes next.
 */

const INSTALLATION = "installation-one";
const NOW = "2026-01-02T03:04:05.000Z";
const ROOMY: SessionSyncLimits = { maxRequestBytes: 1_000_000, maxLineBytes: 100_000, maxArchiveLines: 1000, maxOwnerBytes: 10_000_000 };

const line = (index: number, size = 40): UploadLine => ({ role: index % 2 === 0 ? "user" : "assistant", content: `${index}:`.padEnd(size, "x") });
const lines = (count: number, size = 40): UploadLine[] => Array.from({ length: count }, (_, index) => line(index, size));
const bytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

const SUMMARY: UploadSummary = { title: "A session", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T01:00:00.000Z", provider: "fixture-provider", model: "fixture-model", messageCount: 2, archiveMessageCount: 4, compactCount: 1 };

function uploadOf(archive: UploadLine[], context: UploadLine[] = archive, summary: Partial<UploadSummary> = {}, projectPath = "/work/checkout"): SessionUpload {
  const canonical = archive.map(canonicalLine);
  return {
    schemaVersion: 1,
    localSessionId: "local-session-one",
    projectPath,
    summary: { ...SUMMARY, ...summary },
    archive: { lines: archive, canonical, prefixDigest: prefixDigest(canonical) },
    context: { lines: context, digest: contextDigest(context.map(canonicalLine)) },
    skippedLines: 0,
    withheldLines: 0,
  };
}

const material = (archive: UploadLine[], context: UploadLine[] = archive, limits: Partial<SessionSyncLimits> = {}): UploadMaterial =>
  materialOf(uploadOf(archive, context), { ...ROOMY, ...limits }, undefined, NOW);

const fresh = (over: Partial<Acknowledged> = {}): Acknowledged => ({
  hubSessionId: "hub-session-one", generation: 0, seq: 0, prefixDigest: EMPTY_PREFIX_DIGEST, contextVersion: 0, contextDigest: undefined, uploadComplete: undefined, ...over,
});

/** The acknowledgement a Hub that accepted `step` would give. */
function acknowledge(ack: Acknowledged, step: SendStep): Acknowledged {
  if (step.kind === "context") return { ...ack, contextVersion: step.body.context.contextVersion, contextDigest: step.body.context.digest };
  const { body } = step;
  // Every planned append and replace states the digest it results in.
  if (body.resultPrefixDigest === undefined) throw new Error("a planned request without a result prefix digest");
  const context = body.context === undefined ? {} : { contextVersion: body.context.contextVersion, contextDigest: body.context.digest };
  return {
    ...ack, ...context,
    generation: step.kind === "replace" ? ack.generation + 1 : ack.generation,
    seq: (step.kind === "replace" ? 0 : ack.seq) + body.lines.length,
    prefixDigest: body.resultPrefixDigest,
    uploadComplete: body.more !== true,
  };
}

function sendOf(step: Step): SendStep {
  if (step.kind === "refresh" || step.kind === "done" || step.kind === "unsendable") throw new Error(`expected a request, got ${step.kind}`);
  return step;
}
const appendOf = (step: Step): AppendRequest => {
  const send = sendOf(step);
  if (send.kind !== "append") throw new Error(`expected an append, got ${send.kind}`);
  return send.body;
};
const replaceOf = (step: Step): ReplaceRequest => {
  const send = sendOf(step);
  if (send.kind !== "replace") throw new Error(`expected a replace, got ${send.kind}`);
  return send.body;
};

// ── Metadata ────────────────────────────────────────────────────────────────

describe("clip", () => {
  test("a text within the bound is returned as it is", () => {
    expect(clip("abc", 3)).toBe("abc");
    expect(clip("", 0)).toBe("");
  });

  test("a longer text is cut to the bound", () => {
    expect(clip("abcdef", 4)).toBe("abcd");
  });

  test("a surrogate pair is never cut in half", () => {
    const pair = "\u{1F600}";
    expect(pair.length).toBe(2);
    expect(clip(`ab${pair}cd`, 3)).toBe("ab");
    expect(clip(`ab${pair}cd`, 4)).toBe(`ab${pair}`);
  });
});

describe("metadata strings are clipped to the protocol's bounds", () => {
  const GIT = { remote: "git.example.test/fixture-org/fixture-repo", branch: "trunk", head: "b".repeat(40), dirty: true };
  const meta = (summary: Partial<UploadSummary>, git: Partial<CheckoutGitState> = {}) => metaOf(uploadOf(lines(1), lines(1), summary), { ...GIT, ...git } satisfies CheckoutGitState, NOW);
  const request = (machineLabel: string, projectPath: string) =>
    createRequestOf(materialOf(uploadOf(lines(1), lines(1), {}, projectPath), ROOMY, GIT, NOW), INSTALLATION, machineLabel);

  const cases: { field: string; bound: number; sent: (value: string) => string | undefined }[] = [
    { field: "title", bound: 2000, sent: (value) => meta({ title: value }).title },
    { field: "provider", bound: 200, sent: (value) => meta({ provider: value }).provider },
    { field: "model", bound: 200, sent: (value) => meta({ model: value }).model },
    { field: "createdAt", bound: 64, sent: (value) => meta({ createdAt: value }).createdAt },
    { field: "updatedAt", bound: 64, sent: (value) => meta({ updatedAt: value }).updatedAt },
    { field: "parentSessionId", bound: 200, sent: (value) => meta({ parentSessionId: value }).parentSessionId },
    { field: "git.remote", bound: 2000, sent: (value) => meta({}, { remote: value }).git.remote },
    { field: "git.branch", bound: 500, sent: (value) => meta({}, { branch: value }).git.branch },
    { field: "git.head", bound: 200, sent: (value) => meta({}, { head: value }).git.head },
    { field: "projectPath", bound: 4096, sent: (value) => request("label", value).projectPath },
    { field: "machineLabel", bound: 500, sent: (value) => request(value, "/work/checkout").machineLabel },
  ];

  test.each(cases)("$field is kept up to $bound characters and cut beyond", ({ bound, sent }) => {
    const exact = "a".repeat(bound - 1) + "z";
    expect(sent(exact)).toBe(exact);
    expect(sent(`${exact}-and-more`)).toBe(exact);
  });

  test("the fields that are not strings pass through, and a missing value has the contract's empty form", () => {
    const bare = metaOf({ ...uploadOf(lines(1)), summary: { title: "A session", messageCount: 2.9, archiveMessageCount: -3, compactCount: Number.NaN } }, undefined, NOW);
    expect(bare).toEqual({
      title: "A session", provider: "", model: "", createdAt: NOW, updatedAt: NOW,
      messageCounts: { context: 2, archive: 0 }, compactionCount: 0,
      git: { remote: "", branch: "", head: "", dirty: false },
    });
    expect("parentSessionId" in bare).toBe(false);
    expect(meta({}).git).toEqual(GIT);
  });

  test("the create request carries the origin and the metadata and no visibility or line", () => {
    const made = request("fixture-laptop", "/work/checkout");
    expect(Object.keys(made).sort()).toEqual(["installationId", "localSessionId", "machineLabel", "meta", "projectPath"]);
    expect(made).toMatchObject({ installationId: INSTALLATION, localSessionId: "local-session-one", machineLabel: "fixture-laptop", projectPath: "/work/checkout" });
  });
});

// "AC6" is acceptance criterion 6 of flow 534 (restore), which is AC-30 of the specification
// (docs/requirements/hub-session-sync/specification.md); it is not the specification's AC-6.
describe("restoredFrom in the metadata (flow 534 AC6 / spec AC-30)", () => {
  const ORIGIN = { hubSessionId: "hub-session-origin", generation: 2, seq: 14 };
  const restoredUpload = (restoredFrom: unknown): UploadMaterial =>
    materialOf(uploadOf(lines(4), lines(2), { restoredFrom } as Partial<UploadSummary>), ROOMY, undefined, NOW);

  test("create, append and replace requests all carry the three fields in meta", () => {
    const m = restoredUpload(ORIGIN);
    expect(createRequestOf(m, INSTALLATION, "label").meta.restoredFrom).toEqual(ORIGIN);
    expect(appendOf(nextStep(m, fresh(), INSTALLATION)).meta?.restoredFrom).toEqual(ORIGIN);
    // An acknowledged prefix that is not the local one: the plan is a replace.
    const stale = fresh({ generation: 1, seq: 2, prefixDigest: "f".repeat(64), contextVersion: 1, contextDigest: "x", uploadComplete: true });
    expect(replaceOf(nextStep(m, stale, INSTALLATION)).meta?.restoredFrom).toEqual(ORIGIN);
  });

  test("a session without it sends no restoredFrom key", () => {
    const m = material(lines(2));
    expect("restoredFrom" in metaOf(m.upload, undefined, NOW)).toBe(false);
    expect("restoredFrom" in createRequestOf(m, INSTALLATION, "label").meta).toBe(false);
    expect("restoredFrom" in (appendOf(nextStep(m, fresh(), INSTALLATION)).meta ?? {})).toBe(false);
  });

  test("a value the protocol would refuse is left out and the rest of the metadata is unchanged", () => {
    const plain = metaOf(uploadOf(lines(1)), undefined, NOW);
    const bad = [
      { ...ORIGIN, hubSessionId: "" }, { ...ORIGIN, hubSessionId: "h".repeat(201) }, { ...ORIGIN, generation: -1 },
      { ...ORIGIN, generation: 1.5 }, { ...ORIGIN, seq: Number.MAX_SAFE_INTEGER + 1 }, { ...ORIGIN, seq: "3" }, null, "text", {},
    ];
    for (const value of bad) {
      expect({ value, meta: metaOf(uploadOf(lines(1), lines(1), { restoredFrom: value } as Partial<UploadSummary>), undefined, NOW) }).toEqual({ value, meta: plain });
    }
    expect(restoredUpload({ ...ORIGIN, hubSessionId: "h".repeat(200) }).meta.restoredFrom?.hubSessionId).toHaveLength(200);
  });

  test("nothing but the three fields is copied, even when the summary holds more", () => {
    const m = restoredUpload({ ...ORIGIN, hubUrl: "https://hub.example.test", originMachineLabel: "origin-laptop-label" });
    expect(m.meta.restoredFrom).toEqual(ORIGIN);
    expect(JSON.stringify(m.meta)).not.toContain("origin-laptop-label");
    expect(JSON.stringify(m.meta)).not.toContain("hub.example.test");
  });
});

// ── Sizes and limits ────────────────────────────────────────────────────────

describe("fitCount", () => {
  test("counts the lines that fit, a comma between each two", () => {
    expect(fitCount([10, 10, 10], 0, 32)).toBe(3);
    expect(fitCount([10, 10, 10], 0, 31)).toBe(2);
    expect(fitCount([10, 10, 10], 0, 21)).toBe(2);
    expect(fitCount([10, 10, 10], 0, 20)).toBe(1);
    expect(fitCount([10, 10, 10], 0, 9)).toBe(0);
  });

  test("starts at the given line and stops at the first that does not fit", () => {
    expect(fitCount([100, 10, 10], 1, 21)).toBe(2);
    expect(fitCount([10, 100, 10], 0, 50)).toBe(1);
    expect(fitCount([10, 10], 2, 50)).toBe(0);
    expect(fitCount([], 0, 50)).toBe(0);
    expect(fitCount([10], 0, -5)).toBe(0);
  });
});

describe("localLimitViolation", () => {
  test("a session within every limit has none", () => {
    expect(localLimitViolation(material(lines(5)), fresh(), INSTALLATION)).toBeUndefined();
    expect(localLimitViolation(material(lines(5), lines(5), { maxArchiveLines: 5 }), fresh(), INSTALLATION)).toBeUndefined();
  });

  test("more archive lines than allowed: the limit, the maximum and the actual count", () => {
    const message = localLimitViolation(material(lines(6), lines(2), { maxArchiveLines: 5 }), fresh(), INSTALLATION);
    expect(message).toBe(limitMessage("the archive", { kind: "archive-lines", max: 5, actual: 6 }));
    expect(message).toContain("archive-lines");
    expect(message).toContain("the maximum is 5, the actual value is 6");
  });

  test("an archive line over the line limit is named by its index and its size", () => {
    const archive = [line(0), line(1, 300), line(2, 400)];
    const size = bytes(archive[1]);
    expect(localLimitViolation(material(archive, lines(1), { maxLineBytes: size - 1 }), fresh(), INSTALLATION)).toBe(
      limitMessage("archive line 1", { kind: "line-bytes", max: size - 1, actual: size }),
    );
    expect(localLimitViolation(material([line(0), line(1, 300)], lines(1), { maxLineBytes: size }), fresh(), INSTALLATION)).toBeUndefined();
  });

  test("a context line over the line limit is refused too, though the archive is fine", () => {
    const context = [line(0), line(1), line(2, 300)];
    const size = bytes(context[2]);
    expect(localLimitViolation(material(lines(3), context, { maxLineBytes: size - 1 }), fresh(), INSTALLATION)).toBe(
      limitMessage("context line 2", { kind: "line-bytes", max: size - 1, actual: size }),
    );
  });

  test("every line is measured, also the ones the Hub already holds", () => {
    const archive = [line(0, 300), line(1), line(2)];
    const ack = fresh({ seq: 2, prefixDigest: prefixDigestAt(archive.map(canonicalLine), 2) });
    expect(localLimitViolation(material(archive, lines(1), { maxLineBytes: 200 }), ack, INSTALLATION)).toContain("archive line 0");
  });

  test("the archive length is reported before a line size", () => {
    const message = localLimitViolation(material([line(0, 300), line(1)], lines(1), { maxArchiveLines: 1, maxLineBytes: 100 }), fresh(), INSTALLATION);
    expect(message).toContain("archive-lines");
  });

  test("a line that fits no request alone is a request-size violation", () => {
    const archive = [line(0), line(1, 900)];
    const message = localLimitViolation(material(archive, lines(1), { maxRequestBytes: 1200 }), fresh(), INSTALLATION);
    expect(message).toContain("a request carrying archive line 1 alone");
    expect(message).toContain("request-bytes");
    expect(message).toContain("the maximum is 1200");
    // The same line under a limit that leaves room for the envelope is fine.
    expect(localLimitViolation(material(archive, lines(1), { maxRequestBytes: 4000 }), fresh(), INSTALLATION)).toBeUndefined();
  });

  describe("a line that fits a chunk only while the counters are short", () => {
    const REQUEST_MARGIN_BYTES = 256;
    /** The bytes of a chunk before its lines, with `expectedNextSeq: 0`: taken from a chunk the planner made. */
    const chunkEnvelopeBytes = (): number => {
      const chunk = appendOf(nextStep(material(lines(12, 200), lines(2), { maxRequestBytes: 1600 }), fresh(), INSTALLATION));
      expect(chunk).toMatchObject({ more: true, expectedNextSeq: 0 });
      return bytes({ ...chunk, lines: [] });
    };
    /**
     * Ten short lines, then one of exactly the size a chunk with a one-digit `expectedNextSeq` can still carry. The
     * chunk that would carry it comes after the first ten, with `expectedNextSeq: 10`: one byte less room.
     */
    const windowed = (): UploadMaterial => {
      const size = 2000;
      const archive = [...lines(10), line(10, 100)];
      archive[10] = line(10, 100 + size - bytes(archive[10]));
      expect(bytes(archive[10])).toBe(size);
      return material(archive, lines(2), { maxRequestBytes: size + chunkEnvelopeBytes() + REQUEST_MARGIN_BYTES, maxLineBytes: size });
    };

    test("it is refused before anything is sent, as a request-size violation that names the line", () => {
      const message = localLimitViolation(windowed(), fresh(), INSTALLATION);
      expect(message).toContain("a request carrying archive line 10 alone");
      expect(message).toContain("request-bytes");
      // Shorter by the digits the widest counters add, it fits every chunk the upload can plan.
      const m = windowed();
      const archive = [...m.upload.archive.lines];
      archive[10] = line(10, 100 + 2000 - bytes(line(10, 100)) - 32);
      expect(localLimitViolation(material(archive, lines(2), m.limits), fresh(), INSTALLATION)).toBeUndefined();
    });

    test("past the check, the planner never plans a chunk without a line: the step is unsendable and names the limit", () => {
      const m = windowed();
      const planner = new StepPlanner(m, INSTALLATION);
      const first = sendOf(planner.next(fresh()));
      expect(first.kind).toBe("append");
      expect(first.body).toMatchObject({ more: true, expectedNextSeq: 0 });
      expect((first.body as AppendRequest).lines).toHaveLength(10);

      const step = planner.next(acknowledge(fresh(), first));
      expect(step.kind).toBe("unsendable");
      const { message } = step as { message: string };
      expect(message).toContain("a request carrying archive line 10 alone");
      expect(message).toContain(`the maximum is ${m.limits.maxRequestBytes}, the actual value is ${m.limits.maxRequestBytes + 1}`);
    });
  });

  test("a context window that fits no request beside the metadata is a request-size violation", () => {
    const message = localLimitViolation(material(lines(2), lines(30, 100), { maxRequestBytes: 2000 }), fresh(), INSTALLATION);
    expect(message).toContain("a request carrying the context window and the metadata");
    expect(message).toContain("request-bytes");
  });
});

// ── The next request ────────────────────────────────────────────────────────

describe("nextStep", () => {
  test("a first upload that fits is one closing append with every line, the context and the metadata", () => {
    const m = material(lines(4), lines(2));
    const body = appendOf(nextStep(m, fresh(), INSTALLATION));
    expect(body).toEqual({
      operationId: body.operationId, installationId: INSTALLATION,
      expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_PREFIX_DIGEST,
      lines: m.upload.archive.lines, resultPrefixDigest: m.upload.archive.prefixDigest,
      context: { contextVersion: 1, lines: m.upload.context.lines, digest: m.upload.context.digest },
      meta: m.meta,
    });
    expect(body.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect("more" in body).toBe(false);
  });

  test("each plan is a new operation", () => {
    const m = material(lines(2));
    expect(appendOf(nextStep(m, fresh(), INSTALLATION)).operationId).not.toBe(appendOf(nextStep(m, fresh(), INSTALLATION)).operationId);
  });

  test("lines after an acknowledged prefix are appended from it; an unchanged context is not sent again", () => {
    const m = material(lines(5), lines(2));
    const ack = fresh({ generation: 3, seq: 3, prefixDigest: prefixDigestAt(m.upload.archive.canonical, 3), contextVersion: 7, contextDigest: m.upload.context.digest, uploadComplete: true });
    const body = appendOf(nextStep(m, ack, INSTALLATION));
    expect(body).toMatchObject({ expectedGeneration: 3, expectedNextSeq: 3, expectedPrefixDigest: ack.prefixDigest, lines: m.upload.archive.lines.slice(3), resultPrefixDigest: m.upload.archive.prefixDigest, meta: m.meta });
    expect("context" in body).toBe(false);
    expect("more" in body).toBe(false);

    const changed = appendOf(nextStep(m, { ...ack, contextDigest: "another" }, INSTALLATION));
    expect(changed.context).toMatchObject({ contextVersion: 8, digest: m.upload.context.digest });
  });

  test("an archive too large for one request goes in chunks that each fit, in order, and only the last one closes", () => {
    const m = material(lines(12, 200), lines(2), { maxRequestBytes: 1600 });
    expect(localLimitViolation(m, fresh(), INSTALLATION)).toBeUndefined();
    const sent: AppendRequest[] = [];
    let ack = fresh();
    for (let guard = 0; guard < 50; guard += 1) {
      const step = nextStep(m, ack, INSTALLATION);
      if (step.kind === "done") break;
      const body = appendOf(step);
      expect(body).toMatchObject({ expectedGeneration: 0, expectedNextSeq: ack.seq, expectedPrefixDigest: ack.prefixDigest });
      sent.push(body);
      ack = acknowledge(ack, sendOf(step));
      expect(body.resultPrefixDigest).toBe(prefixDigestAt(m.upload.archive.canonical, ack.seq));
    }
    expect(sent.length).toBeGreaterThan(2);
    expect(sent.flatMap((body) => body.lines)).toEqual(m.upload.archive.lines);
    for (const body of sent) expect(bytes(body)).toBeLessThanOrEqual(1600);
    for (const body of sent.slice(0, -1)) {
      expect(body.more).toBe(true);
      expect(body.lines.length).toBeGreaterThan(0);
      expect("context" in body).toBe(false);
      expect("meta" in body).toBe(false);
    }
    const last = sent.at(-1)!;
    expect("more" in last).toBe(false);
    expect(last.context).toMatchObject({ contextVersion: 1, digest: m.upload.context.digest });
    expect(last.meta).toEqual(m.meta);
    expect(ack).toMatchObject({ seq: 12, uploadComplete: true, contextVersion: 1 });
    // A chunk is as full as the limit allows: one more line would not have fitted.
    const first = sent[0]!;
    const oneMore = { ...first, lines: m.upload.archive.lines.slice(0, first.lines.length + 1) };
    expect(bytes(oneMore) + 256).toBeGreaterThan(1600);
  });

  test("every line on the Hub but the upload not completed: an empty closing append says nothing follows", () => {
    const m = material(lines(3), lines(2));
    const ack = fresh({ seq: 3, prefixDigest: m.upload.archive.prefixDigest, contextVersion: 1, contextDigest: m.upload.context.digest, uploadComplete: false });
    const body = appendOf(nextStep(m, ack, INSTALLATION));
    expect(body).toMatchObject({ expectedNextSeq: 3, lines: [], resultPrefixDigest: m.upload.archive.prefixDigest, meta: m.meta });
    expect("more" in body).toBe(false);
    expect("context" in body).toBe(false);
  });

  test("an equal archive with a changed context is a context request of the next version", () => {
    const m = material(lines(3), lines(2));
    const ack = fresh({ generation: 2, seq: 3, prefixDigest: m.upload.archive.prefixDigest, contextVersion: 4, contextDigest: "an-older-context", uploadComplete: true });
    expect(nextStep(m, ack, INSTALLATION)).toEqual({
      kind: "context",
      body: { operationId: expect.any(String), installationId: INSTALLATION, expectedGeneration: 2, context: { contextVersion: 5, lines: m.upload.context.lines, digest: m.upload.context.digest } },
    });
    // A state file without a context digest: the context is sent rather than assumed.
    expect(nextStep(m, { ...ack, contextDigest: undefined }, INSTALLATION).kind).toBe("context");
  });

  test("nothing differs: done when the Hub said the upload is complete, a refresh when this call does not know", () => {
    const m = material(lines(3), lines(2));
    const ack = fresh({ seq: 3, prefixDigest: m.upload.archive.prefixDigest, contextVersion: 1, contextDigest: m.upload.context.digest });
    expect(nextStep(m, { ...ack, uploadComplete: true }, INSTALLATION)).toEqual({ kind: "done" });
    expect(nextStep(m, { ...ack, uploadComplete: undefined }, INSTALLATION)).toEqual({ kind: "refresh" });
  });

  test("a local archive shorter than the acknowledged one, or with a changed earlier line, is replaced", () => {
    const m = material(lines(3), lines(2));
    const shorter = fresh({ generation: 4, seq: 5, prefixDigest: "digest-of-five-lines", contextVersion: 2, contextDigest: m.upload.context.digest, uploadComplete: true });
    const body = replaceOf(nextStep(m, shorter, INSTALLATION));
    expect(body).toEqual({
      operationId: body.operationId, installationId: INSTALLATION, expectedGeneration: 4,
      lines: m.upload.archive.lines, resultPrefixDigest: m.upload.archive.prefixDigest,
      // A replace always carries the context, changed or not, and the metadata.
      context: { contextVersion: 3, lines: m.upload.context.lines, digest: m.upload.context.digest },
      meta: m.meta,
    });
    expect("more" in body).toBe(false);
    expect("expectedNextSeq" in body).toBe(false);

    const edited = fresh({ seq: 2, prefixDigest: "digest-of-other-lines" });
    expect(sendOf(nextStep(m, edited, INSTALLATION)).kind).toBe("replace");
  });

  test("a replace too large for one request opens the generation with a chunk and the appends finish it", () => {
    const m = material(lines(12, 200), lines(2), { maxRequestBytes: 1800 });
    expect(localLimitViolation(m, fresh(), INSTALLATION)).toBeUndefined();
    let ack = fresh({ generation: 1, seq: 20, prefixDigest: "digest-of-twenty-lines", contextVersion: 1, contextDigest: m.upload.context.digest, uploadComplete: true });
    const first = sendOf(nextStep(m, ack, INSTALLATION));
    const opening = replaceOf(first);
    expect(opening.more).toBe(true);
    expect(opening.lines.length).toBeGreaterThan(0);
    expect(opening.lines.length).toBeLessThan(12);
    expect(opening.context.contextVersion).toBe(2);
    expect(bytes(opening)).toBeLessThanOrEqual(1800);

    ack = acknowledge(ack, first);
    const kinds: string[] = [];
    const rest = [...opening.lines];
    for (let guard = 0; guard < 50; guard += 1) {
      const step = nextStep(m, ack, INSTALLATION);
      kinds.push(step.kind);
      if (step.kind === "done") break;
      const body = appendOf(step);
      expect(body.expectedGeneration).toBe(2);
      expect(bytes(body)).toBeLessThanOrEqual(1800);
      rest.push(...body.lines);
      ack = acknowledge(ack, sendOf(step));
    }
    expect(kinds.at(-1)).toBe("done");
    expect(new Set(kinds.slice(0, -1))).toEqual(new Set(["append"]));
    expect(rest).toEqual(m.upload.archive.lines);
    // The context went with the replace and is not sent a second time.
    expect(ack).toMatchObject({ generation: 2, seq: 12, contextVersion: 2, uploadComplete: true });
  });

  test("an upload in many requests hashes each archive line once: the planner folds the prefix digest forward", () => {
    const COUNT = 60;
    /**
     * The material with every read of a canonical line counted. A line is read to be hashed, so the count is an upper
     * bound of the hashing done; `run` checks every digest a request states, so no line is hashed fewer times than once.
     * The totals are bounds, not exact counts: a read for another reason must not fail the test.
     */
    const counted = (): { m: UploadMaterial; plain: readonly string[]; hashed: () => number } => {
      const base = material(lines(COUNT, 200), lines(2), { maxRequestBytes: 1600 });
      const plain = base.upload.archive.canonical;
      let reads = 0;
      const canonical = new Proxy([...plain], {
        get(target, key, receiver) {
          if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
      return { m: { ...base, upload: { ...base.upload, archive: { ...base.upload.archive, canonical } } }, plain, hashed: () => reads };
    };
    /** Sends what the planner names until nothing is left; returns the kinds of the requests. */
    const run = (planner: StepPlanner, from: Acknowledged, plain: readonly string[]): string[] => {
      const kinds: string[] = [];
      let ack = from;
      for (let guard = 0; guard < 200; guard += 1) {
        const step = planner.next(ack);
        if (step.kind === "done") return kinds;
        const send = sendOf(step);
        kinds.push(send.kind);
        ack = acknowledge(ack, send);
        // Folded forward or not, the digest a request states is the digest of the local prefix.
        expect(ack.prefixDigest).toBe(prefixDigestAt(plain, ack.seq));
      }
      throw new Error("the plan did not finish");
    };

    // A first upload: every line is hashed for the request that carries it, and for nothing else.
    const first = counted();
    const appends = run(new StepPlanner(first.m, INSTALLATION), fresh(), first.plain);
    expect(appends.length).toBeGreaterThan(8);
    expect(first.hashed()).toBeLessThanOrEqual(COUNT);

    // A resumed upload: the acknowledged prefix is compared once, then the rest is folded forward from it.
    const resumed = counted();
    run(new StepPlanner(resumed.m, INSTALLATION), fresh({ seq: 30, prefixDigest: prefixDigestAt(resumed.plain, 30) }), resumed.plain);
    expect(resumed.hashed()).toBeLessThanOrEqual(COUNT);

    // A replace in chunks: one comparison of the prefix that no longer matches, then each line once.
    const replaced = counted();
    const kinds = run(new StepPlanner(replaced.m, INSTALLATION), fresh({ generation: 1, seq: 20, prefixDigest: "digest-of-other-lines", uploadComplete: true }), replaced.plain);
    expect(kinds[0]).toBe("replace");
    expect(kinds.length).toBeGreaterThan(8);
    expect(replaced.hashed()).toBeLessThanOrEqual(20 + COUNT);

    // Counters the Hub holds behind what was planned last: the planner compares from the start again and stays right.
    const behind = counted();
    const planner = new StepPlanner(behind.m, INSTALLATION);
    const opening = appendOf(planner.next(fresh()));
    const step = appendOf(planner.next(fresh({ seq: 2, prefixDigest: prefixDigestAt(behind.plain, 2) })));
    expect(opening.lines.length).toBeGreaterThan(2);
    expect(step).toMatchObject({ expectedNextSeq: 2, resultPrefixDigest: prefixDigestAt(behind.plain, 2 + step.lines.length) });
  });
});
