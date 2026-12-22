import type { Database } from "bun:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PERSONAL_TOKEN_LIMIT, PERSONAL_TOKEN_PREFIX, type PersonalToken } from "./contract";

/** `lastUsedAt` is rewritten at most this often, so reads do not become writes. */
export const LAST_USED_REFRESH_MS = 10 * 60 * 1000;

export type NewPersonalToken = {
  name: string;
  ownerId: string;
  issuer: string;
  subject: string;
  email: string;
  projectIds?: string[];
};

export type CreatedPersonalToken = { token: PersonalToken; value: string };
export type PersonalTokenCreateOutcome = { kind: "created"; created: CreatedPersonalToken } | { kind: "limit-reached" };

export function migratePersonalTokens(db: Database): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS hub_personal_token (id TEXT PRIMARY KEY, ownerId TEXT NOT NULL, digest TEXT NOT NULL UNIQUE, body TEXT NOT NULL CHECK(json_valid(body)));" +
      "CREATE INDEX IF NOT EXISTS hub_personal_token_owner ON hub_personal_token(ownerId)",
  );
}

const digestOf = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

type Row = { body: string };
const parse = (row: Row): PersonalToken => JSON.parse(row.body) as PersonalToken;

/** Personal-token storage. The token value is never stored: only its SHA-256 digest is. */
export function personalTokenRepository(db: Database) {
  migratePersonalTokens(db);
  const insert = db.query<unknown, [string, string, string, string]>("INSERT INTO hub_personal_token(id, ownerId, digest, body) VALUES (?, ?, ?, ?)");
  const byOwner = db.query<Row, [string]>("SELECT body FROM hub_personal_token WHERE ownerId=? ORDER BY json_extract(body,'$.createdAt') DESC, rowid DESC");
  const byId = db.query<Row, [string, string]>("SELECT body FROM hub_personal_token WHERE id=? AND ownerId=?");
  const byDigest = db.query<Row, [string]>("SELECT body FROM hub_personal_token WHERE digest=?");
  const activeCount = db.query<{ count: number }, [string]>("SELECT count(*) AS count FROM hub_personal_token WHERE ownerId=? AND json_extract(body,'$.revokedAt') IS NULL");
  const stamp = db.query<unknown, [string, string]>("UPDATE hub_personal_token SET body=json_set(body,'$.revokedAt',?) WHERE id=? AND json_extract(body,'$.revokedAt') IS NULL");
  const touch = db.query<unknown, [string, string]>("UPDATE hub_personal_token SET body=json_set(body,'$.lastUsedAt',?) WHERE id=?");

  return {
    /** Creates a token unless the owner already holds the maximum of unrevoked ones. */
    create(input: NewPersonalToken, at: string): PersonalTokenCreateOutcome {
      return db.transaction((): PersonalTokenCreateOutcome => {
        if ((activeCount.get(input.ownerId)?.count ?? 0) >= PERSONAL_TOKEN_LIMIT) return { kind: "limit-reached" };
        const value = `${PERSONAL_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
        const token: PersonalToken = {
          id: randomUUID(), name: input.name, ownerId: input.ownerId, issuer: input.issuer, subject: input.subject, email: input.email,
          ...(input.projectIds ? { projectIds: input.projectIds } : {}), createdAt: at,
        };
        insert.run(token.id, token.ownerId, digestOf(value), JSON.stringify(token));
        return { kind: "created", created: { token, value } };
      })();
    },
    /** The owner's tokens, newest first, revoked ones included. */
    list(ownerId: string): PersonalToken[] {
      return byOwner.all(ownerId).map(parse);
    },
    /** Revokes one of the owner's tokens; repeating it keeps the first revocation time. `undefined` when the id is not the owner's. */
    revoke(ownerId: string, id: string, at: string): PersonalToken | undefined {
      return db.transaction((): PersonalToken | undefined => {
        if (!byId.get(id, ownerId)) return undefined;
        stamp.run(at, id);
        return parse(byId.get(id, ownerId)!);
      })();
    },
    /** Looks a token value up by its digest. Returns revoked tokens too; the caller refuses them. */
    resolve(value: string): PersonalToken | undefined {
      const row = byDigest.get(digestOf(value));
      return row ? parse(row) : undefined;
    },
    /** Records a use, at most once per `LAST_USED_REFRESH_MS`. */
    recordUse(token: PersonalToken, nowMs: number): void {
      const previous = token.lastUsedAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(token.lastUsedAt);
      if (nowMs - previous < LAST_USED_REFRESH_MS) return;
      touch.run(new Date(nowMs).toISOString(), token.id);
    },
  };
}

export type PersonalTokenRepository = ReturnType<typeof personalTokenRepository>;
