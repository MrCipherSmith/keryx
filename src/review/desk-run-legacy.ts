// Project artifacts that predate Desktop have no authenticated attempt record.
// Bind to an explicit GitHub repository and PR; preserve unknown provenance.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { manifestStamp, openReviewLinkIndex } from "./flow-link-index";
import { artifactDirectories, readKnown } from "./project-artifacts";
import path from "node:path";
import { ingestedFindingCounts } from "./verdict";
import { countFindings, knownFindingList, type FindingCounts } from "./autonomous-summary";
import { validRunUsage, type ReviewRunUsage } from "./run-usage";
import type { DeskRun, DeskRunKey } from "./desk-run-types";
import { SESSION_ATTEMPT_FILE } from "./session-attempt";

type Fields = Record<string, unknown>;
const object = (v: unknown): Fields => (v && typeof v === "object" && !Array.isArray(v) ? (v as Fields) : {});
const sha = (v: unknown) => (typeof v === "string" && /^[a-f0-9]{40}$/.test(v) ? v : "");
const stamp = (v: unknown, fallback: string) =>
  typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : fallback;

function json(file: string) {
  const input = readKnown(file, 1024 * 1024);
  if (!input) return;
  try {
    return { data: object(JSON.parse(input.text)), time: input.time };
  } catch {
    return;
  }
}
function* packages(meta: string) {
  yield* artifactDirectories(path.join(meta, "reviews"), 2048);
  for (const flow of artifactDirectories(path.join(meta, "flows"), 2048)) {
    yield* artifactDirectories(path.join(flow, "reviews"), 128);
  }
}
function stableId(key: DeskRunKey, name: string) {
  const digest = createHash("sha256")
    .update(JSON.stringify([key.repositoryId, key.viewer.toLowerCase(), key.number, name]))
    .digest("hex")
    .slice(0, 32);
  return digest.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}
export function readExistingReviews(cwd: string, key: DeskRunKey, locate?: (id: string, directory: string) => void): DeskRun[] {
  const meta = path.join(realpathSync(cwd), ".metaproject");
  const url = `https://github.com/${key.repo}/pull/${key.number}`.toLowerCase();
  function targetUrl(target: Fields): string {
    const ref = typeof target.ref === "string" ? target.ref.replace(/\/$/, "").toLowerCase() : "";
    if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/.test(ref)) return ref;
    return /^#?[1-9]\d*$/.test(ref) && typeof target.repository === "string"
      ? `https://github.com/${target.repository.toLowerCase()}/pull/${ref.replace(/^#/, "")}` : "";
  }
  function belongs(target: Fields) {
    const repo = typeof target.repository === "string" ? target.repository.toLowerCase() : null;
    if (repo && repo !== key.repo.toLowerCase()) return false;
    if (target.number !== undefined && target.number !== key.number) return false;
    return targetUrl(target) === url;
  }
  const found = new Map<string, DeskRun>();
  function archive(
    data: Fields,
    target: Fields,
    id: string,
    fileTime: string,
    phase: string,
    reason: string,
    report: string,
    findings: FindingCounts | undefined,
    usage?: ReviewRunUsage,
    prior?: DeskRun,
  ) {
    const baseSha = sha(target.base),
      headSha = sha(target.head);
    const createdAt = stamp(data.createdAt ?? data.startedAt, prior?.createdAt ?? fileTime);
    found.set(id, {
      id: stableId(key, id),
      source: "existing",
      ...(usage ? { usage } : {}),
      baseSha,
      headSha,
      state: "partial",
      phase,
      reason,
      createdAt,
      startedAt: stamp(data.startedAt, prior?.startedAt ?? "") || null,
      finishedAt: stamp(data.finishedAt, prior?.finishedAt ?? "") || null,
      result: {
        reviewed: baseSha && headSha ? { baseSha, headSha } : null,
        coverage: "unknown",
        verdict: null,
        report,
        findings: findings ?? countFindings(null),
        findingsKnown: findings !== undefined,
      },
    });
  }
  const runDir = path.join(meta, "data", "review-autonomous", key.repo.replace("/", "-") + "-pr" + key.number);
  let archived: string[] = [];
  try {
    if (realpathSync(runDir) === runDir) archived = readdirSync(runDir).filter(name => /^summary\.(?:[a-f0-9]{8}|previous)\.json$/.test(name));
  } catch { /* No autonomous summary directory. */ }
  for (const name of [...archived, "summary.json"]) {
    const summary = json(path.join(runDir, name));
    if (!summary) continue;
    const data = summary.data,
      target = object(data.target);
    if (
      target.kind === "pr" &&
      belongs(target) &&
      target.number === key.number &&
      typeof target.repository === "string" &&
      target.repository.toLowerCase() === key.repo.toLowerCase()
    ) {
      const pkg = object(data.package);
      const id =
        typeof pkg.id === "string" && pkg.id
          ? "package:" + pkg.id
          : "summary:" + String(data.startedAt ?? (name === "summary.json" ? summary.time : name));
      const reason =
        typeof data.reason === "string" ? data.reason.slice(0, 4096) : "Autonomous summary available.";
      const report = name === "summary.json" ? readKnown(path.join(runDir, "report.md"), 256 * 1024, true)?.text ?? reason : reason;
      const counts = countFindings(null);
      const known = (Object.keys(counts) as (keyof FindingCounts)[]).every((severity) => {
        const n = object(data.findings)[severity];
        if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) return false;
        counts[severity] = n;
        return true;
      });
      archive(
        data,
        target,
        id,
        summary.time,
        "Existing autonomous summary",
        reason + " Coverage was not verified by Desktop.",
        report,
        known && (data.findingsKnown === true || (data.findingsKnown === undefined && Object.values(counts).some(n => n > 0))) ? counts : undefined,
        validRunUsage(data.usage) ? data.usage : undefined,
      );
    }
  }
  const links = openReviewLinkIndex(meta, "package-links");
  let count = 0;
  for (const directory of packages(meta)) {
    if (++count > 4096) break;
    const fileName = path.join(directory, "manifest.json");
    const relative = path.relative(meta, directory);
    const stamp = manifestStamp(fileName);
    const link = links.lookup(relative, stamp);
    if (link !== undefined && link !== url) continue;
    const item = json(fileName);
    if (item) links.record(relative, stamp, targetUrl(object(item.data.target)));
    // A package a session registered (`keryx review start` in a session writes `desk-attempt.json`, see
    // session-attempt.ts) already is a `session` Attempt: importing it too showed a running review a second time, as a
    // "Partial" existing review that made the board read Ready and Waiting on you.
    if (existsSync(path.join(directory, SESSION_ATTEMPT_FILE))) continue;
    if (
      !item ||
      !belongs(object(item.data.target)) ||
      !item.data.reviewId ||
      typeof item.data.reviewId !== "string"
    )
      continue;
    const data = item.data,
      id = "package:" + data.reviewId,
      candidate = found.get(id),
      target = object(data.target);
    locate?.(stableId(key, id), directory);
    const previous = candidate && (!sha(target.head) || !candidate.headSha || sha(target.head) === candidate.headSha) &&
      (!sha(target.base) || !candidate.baseSha || sha(target.base) === candidate.baseSha) ? candidate : undefined;
    const report =
      readKnown(path.join(directory, "report.md"), 256 * 1024, true)?.text ?? previous?.result?.report ?? "";
    const reason = report
      ? "Managed review artifact. Historical coverage has not been verified."
      : "Managed review metadata available. Its report or coverage is missing.";
    let findings = previous?.result?.findingsKnown ? previous.result.findings : undefined;
    const file = readKnown(path.join(directory, "findings.json"), 1024 * 1024);
    if (file) {
      try {
        const rows: unknown = JSON.parse(file.text);
        if (knownFindingList(rows)) findings = ingestedFindingCounts(rows);
      } catch {
        /* Incomplete legacy evidence leaves counts unknown. */
      }
    }
    archive(data, target, id, item.time, "Existing review package", reason, report, findings, previous?.usage, previous);
  }
  links.save();
  return [...found.values()];
}
