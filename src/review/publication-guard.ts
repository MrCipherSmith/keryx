// What the two review publish paths share (flow 521 T7, divergence-map.md rows 1–4): the hidden duplicate marker, the
// publication receipt, and the first line of a review published as is after the pull request's head moved (D1).
// Desktop (`desk-publication.ts`) and the session (`publish.ts`) both write and read these through this module.

import { randomUUID } from "node:crypto";
import { lstat, unlink } from "node:fs/promises";
import path from "node:path";
import { withFileLock, writeFileAtomic, writeFileAtomicIfAbsent } from "../lib/fs";
import { scopedFile } from "./report-overlay";
import { PUBLICATION_RECEIPT, type PublicationVerdict, type PublishedEvent } from "./desk-publication-types";

/**
 * The hidden marker at the end of a posted review body. A lost response is resolved by finding it among the PR's
 * reviews. The text keeps Desktop's original prefix so reviews posted before the paths were shared are still found.
 */
export function publicationMarker(id: string): string {
  return `<!-- keryx-desktop-review ${id} -->`;
}

/**
 * The first body line of a review published as is for the reviewed commit after the head moved. It names the reviewed
 * commit and says the pull request moved, which is also what `keryx review complete`'s head gate asks of a report.
 */
export function headMovedLine(moved: { reviewedHead: string; currentHead: string }): string {
  return `Reviewed commit \`${moved.reviewedHead}\`. The pull request has moved to \`${moved.currentHead}\` since; ` +
    "this review does not cover the newer commits.";
}

/** The first body line of a review published after the pull request was merged, at the reviewed commit or another. */
export function mergedLine(reviewedHead: string, mergedHead?: string): string {
  if (mergedHead && mergedHead !== reviewedHead) {
    return `Reviewed commit \`${reviewedHead}\`. The pull request was merged at \`${mergedHead}\` before the review was published; ` +
      "this is a post-merge comment and does not cover the commits after the reviewed one.";
  }
  return `Reviewed commit \`${reviewedHead}\`. The pull request was merged at this commit before the review was published; ` +
    "this is a post-merge comment.";
}

/** `{}`: a POST was started and its result is unknown. `url` or `posted`: GitHub accepted it. */
export type PublicationReceipt = { url?: string; posted?: true; event?: PublishedEvent; at?: string; registered?: true; verdict?: PublicationVerdict; commit?: string };

export const withPublicationLock = <T>(directory: string, work: () => Promise<T>): Promise<T> =>
  withFileLock(path.join(directory, "publication.lock"), work);

/** A canonical GitHub review link, bound to the exact repository and PR. */
export function publicationReviewId(url: unknown, key: { repo: string; number: number }): number | undefined {
  if (typeof url !== "string") return;
  const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/([1-9]\d*)#pullrequestreview-([1-9]\d*)$/.exec(url);
  if (!match || match[0] !== url || match[1]?.toLowerCase() !== key.repo.toLowerCase() || match[2] !== String(key.number)) return;
  const id = Number(match[3]);
  if (Number.isSafeInteger(id)) return id;
}

export function publicationEvent(value: unknown): PublishedEvent | undefined {
  if (value === "APPROVE" || value === "COMMENT" || value === "REQUEST_CHANGES") return value;
}

export const receiptPath = (directory: string): string => path.join(directory, PUBLICATION_RECEIPT);

/** The receipt in `directory`, or undefined when there is none. An unreadable receipt counts as an unknown result. */
export async function readPublicationReceipt(directory: string): Promise<PublicationReceipt | undefined> {
  const raw = await readPublicationFile(directory, PUBLICATION_RECEIPT);
  if (raw === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const { url, posted, event, at, registered, verdict, commit } = value as Record<string, unknown>;
    if ((url !== undefined && (typeof url !== "string" || url === "")) ||
        (posted !== undefined && posted !== true) || (event !== undefined && !publicationEvent(event))) return {};
    const publishedEvent = publicationEvent(event);
    return {
      ...(typeof url === "string" && { url }), ...(posted === true && { posted }),
      ...(typeof commit === "string" && /^[a-f0-9]{40}$/i.test(commit) && { commit: commit.toLowerCase() }),
      ...(publishedEvent && { event: publishedEvent }),
      ...(typeof at === "string" && { at }), ...(registered === true && { registered }),
      ...((verdict === "approve" || verdict === "suggestions" || verdict === "changes" || verdict === "comment") && { verdict }),
    };
  } catch {
    return {};
  }
}

/** Undefined means absent. An existing but unsafe/unreadable file is never read as absent. */
async function readPublicationFile(directory: string, name: string): Promise<string | undefined> {
  try {
    await lstat(path.join(directory, name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return "";
  }
  return await scopedFile(directory, name, 4096).catch(() => undefined) ?? "";
}

/** A missing or pending mirror can be a crash between writes; contradictory evidence cannot pick a winner. */
export async function readPublicationCopies(directories: readonly string[], key?: { repo: string; number: number }) {
  const copies = (await Promise.all(directories.map(readPublicationReceipt))).filter(item => item !== undefined);
  const urls = copies.flatMap(copy => copy.url ? [copy.url] : []);
  const ids = urls.map(url => key ? publicationReviewId(url, key) ?? url : url);
  const events = copies.flatMap(copy => copy.event ? [copy.event] : []);
  const commits = copies.flatMap(copy => copy.commit ? [copy.commit] : []);
  if (new Set(ids).size > 1 || new Set(events).size > 1 || new Set(commits).size > 1) return { conflict: true as const };
  const receipt = copies.find(copy => copy.url && copy.event) ?? copies.find(copy => copy.url) ??
    copies.find(copy => copy.posted) ?? copies[0];
  return { conflict: false as const, receipt };
}

const REJECTION_FILE = "publication-rejection";

/** A durable change to the authorization epoch; even an unreadable stamp fails closed. */
export async function publicationRejection(directories: readonly string[]): Promise<string[]> {
  const values = (await Promise.all(directories.map(dir => readPublicationFile(dir, REJECTION_FILE))))
    .filter(value => value !== undefined);
  if (values.some(value => !/^[a-f0-9-]{36}$/.test(value))) throw new Error("unavailable: Publication authorization could not be verified.");
  return [...new Set(values)].sort();
}

export async function rejectPublication(directories: readonly string[]): Promise<void> {
  const token = randomUUID();
  // Write the epoch to every copy before clearing any intent; a crash cannot reopen the old authorization.
  for (const dir of directories) await writeFileAtomic(path.join(dir, REJECTION_FILE), token, { mode: 0o600 });
  for (const dir of directories) await dropPublicationReceipt(dir);
}

export const receiptPublished = (receipt: PublicationReceipt | undefined): boolean =>
  receipt !== undefined && (receipt.url !== undefined || receipt.posted === true);

/** Persist the intent before the network call, so a lost response never leads to a second review. */
export async function beginPublicationReceipt(directory: string, commit?: string): Promise<void> {
  if (await writeFileAtomicIfAbsent(receiptPath(directory), JSON.stringify(commit ? { commit } : {})) !== "written") {
    throw new Error("unavailable: A previous submission has an unknown result. Check the pull request before sending another review.");
  }
}

/** GitHub accepted the review; `url` when it said where, and what it posted when the publisher knows it. */
export const confirmPublicationReceipt = (directory: string, url: string | undefined,
  posted?: { event?: PublishedEvent; verdict?: PublicationVerdict; at?: string | undefined; registered?: boolean | undefined; commit?: string | undefined }): Promise<void> =>
  writeFileAtomic(receiptPath(directory), JSON.stringify({
    ...(url === undefined ? { posted: true } : { url }),
    ...(posted?.event && { event: posted.event }),
    ...(posted?.verdict && { verdict: posted.verdict }),
    ...(posted?.at && { at: posted.at }),
    ...(posted?.commit && { commit: posted.commit }),
    ...(posted?.registered && { registered: true }),
  }), { mode: 0o600 });

/** GitHub certainly did not take the review: the receipt goes, so a retry is allowed. */
export async function dropPublicationReceipt(directory: string): Promise<void> {
  await unlink(receiptPath(directory)).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}
