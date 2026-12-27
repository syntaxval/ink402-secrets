import { drizzle } from "drizzle-orm/durable-sqlite";
import * as schema from "./schema.js";

export type Ink402Db = ReturnType<typeof openDatabase>;

export function openDatabase(storage: DurableObjectStorage) {
  return drizzle(storage, { schema });
}
