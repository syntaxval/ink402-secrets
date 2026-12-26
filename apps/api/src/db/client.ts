import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

export const DEFAULT_DATABASE_URL = "postgres://ink402:ink402_dev@localhost:5532/ink402";

export type Ink402Db = ReturnType<typeof createDbClient>["db"];

export function createDbClient(connectionString?: string) {
  const url = connectionString ?? process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
  const sql = postgres(url, { max: 10, idle_timeout: 20 });
  const db = drizzle(sql, { schema });
  return { db, sql };
}
