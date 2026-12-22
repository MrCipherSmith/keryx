import type { Database } from "bun:sqlite";
import { generateServerKeys, type ServerKeys } from "./web-push";

export function migratePushKey(db: Database): void {
  db.exec("CREATE TABLE IF NOT EXISTS hub_push_key (id INTEGER PRIMARY KEY CHECK(id=1), publicKey TEXT NOT NULL, privateKey TEXT NOT NULL, createdAt TEXT NOT NULL)");
}

/**
 * The Hub's application server key pair: one row of the Hub database, so a
 * backup of the Hub holds it. The private key leaves this module only towards
 * the signer; it is never part of a reply or a log line.
 */
export function pushKeyRepository(db: Database) {
  migratePushKey(db);
  const read = db.query<ServerKeys, []>("SELECT publicKey, privateKey FROM hub_push_key WHERE id=1");
  const insert = db.query<unknown, [string, string, string]>("INSERT INTO hub_push_key(id, publicKey, privateKey, createdAt) VALUES (1, ?, ?, ?)");

  return {
    /** The stored pair, generated on the first call. Read and insert share one transaction, so the pair is generated once. */
    ensure(at: string): ServerKeys {
      return db.transaction((): ServerKeys => {
        const existing = read.get();
        if (existing) return existing;
        const generated = generateServerKeys();
        insert.run(generated.publicKey, generated.privateKey, at);
        return generated;
      })();
    },
  };
}

export type PushKeyRepository = ReturnType<typeof pushKeyRepository>;
