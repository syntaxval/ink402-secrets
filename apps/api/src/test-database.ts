import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { openDatabase } from "./db/client.js";

const MIGRATIONS = new URL("./db/migrations/", import.meta.url);

/** The real tables in memory, behind the parts of Cloudflare's storage that Drizzle uses. */
export function openTestDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"))) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
  const exec = (query: string, ...values: SQLInputValue[]) => {
    const statement = sqlite.prepare(query);
    statement.setReturnArrays(true);
    const rows = statement.all(...values) as unknown as unknown[][];
    const names = statement.columns().map(({ name }) => name);
    const objects = () => rows.map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]])));
    return {
      toArray: objects,
      next: () => ({ value: objects()[0], done: rows.length === 0 }),
      raw: () => ({ toArray: () => rows }),
    };
  };
  const transactionSync = <T>(run: () => T): T => {
    sqlite.exec("BEGIN");
    try {
      const result = run();
      sqlite.exec("COMMIT");
      return result;
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw err;
    }
  };
  return openDatabase({ sql: { exec }, transactionSync } as unknown as DurableObjectStorage);
}
