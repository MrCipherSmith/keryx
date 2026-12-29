import type { Database } from "bun:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import { OWNER_FOLIO_BYTES_MAX, OWNER_FOLIOS_MAX, type FolioAccess, type HiddenFolio } from "./wire";

/** A stored folio without its page. `linkToken` is set exactly while the access is `link`. */
export type StoredFolio = {
  id: string; projectId: string; ownerId: string; ownerLabel: string; sharedOwner: boolean; name: string; title: string;
  access: FolioAccess; linkToken: string | null; bytes: number; version: number; createdAt: string; updatedAt: string;
};
export type FolioInput = { projectId: string; ownerId: string; ownerLabel: string; sharedOwner: boolean; name: string; title: string; html: string; access?: FolioAccess; linkConfirmed?: true };
export type FolioPublishOutcome = { kind: "published"; folio: StoredFolio; created: boolean } | { kind: "limit-reached" } | { kind: "link-unconfirmed" };

const COLUMNS = "id, projectId, ownerId, ownerLabel, sharedOwner, name, title, access, linkToken, bytes, version, createdAt, updatedAt";
type Row = Omit<StoredFolio, "sharedOwner"> & { sharedOwner: number };
const parse = (row: Row): StoredFolio => ({ ...row, sharedOwner: row.sharedOwner === 1 });
const newToken = (): string => randomBytes(32).toString("base64url");

/** Published folios. Who may do what is the route layer's decision; the limits of one owner are kept here, in the publishing transaction. */
export function folioRepository(db: Database) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS hub_folio (id TEXT PRIMARY KEY, projectId TEXT NOT NULL, ownerId TEXT NOT NULL, ownerLabel TEXT NOT NULL, sharedOwner INTEGER NOT NULL," +
      " name TEXT NOT NULL, title TEXT NOT NULL, access TEXT NOT NULL CHECK(access IN ('private','hub','link')), linkToken TEXT UNIQUE, bytes INTEGER NOT NULL," +
      " version INTEGER NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, html TEXT NOT NULL, CHECK((access='link') = (linkToken IS NOT NULL)), UNIQUE(projectId, ownerId, name))",
  );
  db.exec("CREATE INDEX IF NOT EXISTS hub_folio_owner ON hub_folio(ownerId)");
  const byId = db.query<Row, [string, string]>(`SELECT ${COLUMNS} FROM hub_folio WHERE id=? AND projectId=?`);
  const byName = db.query<Row, [string, string, string]>(`SELECT ${COLUMNS} FROM hub_folio WHERE projectId=? AND ownerId=? AND name=?`);
  const visible = db.query<Row, [string, string]>(`SELECT ${COLUMNS} FROM hub_folio WHERE projectId=? AND (ownerId=? OR access<>'private') ORDER BY updatedAt DESC, rowid DESC`);
  const hidden = db.query<HiddenFolio, [string, string]>("SELECT id, ownerLabel, bytes, updatedAt FROM hub_folio WHERE projectId=? AND ownerId<>? AND access='private' ORDER BY updatedAt DESC, rowid DESC");
  const usage = db.query<{ count: number; bytes: number }, [string, string]>("SELECT count(*) AS count, coalesce(sum(bytes),0) AS bytes FROM hub_folio WHERE ownerId=? AND id<>?");
  const pageById = db.query<{ html: string }, [string]>("SELECT html FROM hub_folio WHERE id=?");
  const pageByToken = db.query<{ html: string }, [string]>("SELECT html FROM hub_folio WHERE linkToken=?");
  const insert = db.query<unknown, (string | number | null)[]>(`INSERT INTO hub_folio(${COLUMNS}, html) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const replace = db.query<unknown, (string | number)[]>("UPDATE hub_folio SET title=?, ownerLabel=?, bytes=?, html=?, version=version+1, updatedAt=? WHERE id=?");
  const access = db.query<unknown, [FolioAccess, string | null, string]>("UPDATE hub_folio SET access=?, linkToken=? WHERE id=?");
  const remove = db.query<unknown, [string]>("DELETE FROM hub_folio WHERE id=?");
  const inProject = db.query<unknown, [string]>("SELECT 1 FROM hub_folio WHERE projectId=? LIMIT 1");

  /** Giving link access again makes a new link: one that was taken back never works again. */
  const setAccess = (folio: StoredFolio, wanted: FolioAccess): void => {
    if (folio.access !== wanted) access.run(wanted, wanted === "link" ? newToken() : null, folio.id);
  };
  const get = (projectId: string, id: string): StoredFolio | undefined => {
    const row = byId.get(id, projectId);
    return row ? parse(row) : undefined;
  };

  return {
    get,
    /** The owner's folios of the project and those of others that are not private, newest first. */
    list: (projectId: string, viewerId: string): StoredFolio[] => visible.all(projectId, viewerId).map(parse),
    /** The private folios of other people, without name or title. */
    hidden: (projectId: string, viewerId: string): HiddenFolio[] => hidden.all(projectId, viewerId),
    page: (id: string): string | undefined => pageById.get(id)?.html,
    pageOfLink: (token: string): string | undefined => pageByToken.get(token)?.html,
    hasAny: (projectId: string): boolean => inProject.get(projectId) !== null,
    publish(input: FolioInput, at: string): FolioPublishOutcome {
      return db.transaction((): FolioPublishOutcome => {
        const bytes = Buffer.byteLength(input.html, "utf8");
        const row = byName.get(input.projectId, input.ownerId, input.name);
        if (row?.access === "link" && input.access === undefined && !input.linkConfirmed) return { kind: "link-unconfirmed" };
        const held = usage.get(input.ownerId, row?.id ?? "")!;
        if (held.count >= OWNER_FOLIOS_MAX || held.bytes + bytes > OWNER_FOLIO_BYTES_MAX) return { kind: "limit-reached" };
        if (row) {
          replace.run(input.title, input.ownerLabel, bytes, input.html, at, row.id);
          if (input.access) setAccess(parse(row), input.access);
          return { kind: "published", folio: get(input.projectId, row.id)!, created: false };
        }
        const id = randomUUID(), wanted = input.access ?? "private";
        insert.run(id, input.projectId, input.ownerId, input.ownerLabel, input.sharedOwner ? 1 : 0, input.name, input.title, wanted, wanted === "link" ? newToken() : null, bytes, 1, at, at, input.html);
        return { kind: "published", folio: get(input.projectId, id)!, created: true };
      })();
    },
    setAccess(folio: StoredFolio, wanted: FolioAccess): StoredFolio {
      setAccess(folio, wanted);
      return get(folio.projectId, folio.id)!;
    },
    remove: (id: string): void => { remove.run(id); },
  };
}

export type FolioRepository = ReturnType<typeof folioRepository>;
