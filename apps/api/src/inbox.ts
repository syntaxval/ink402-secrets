import { MESSAGE_LIMITS } from "@ink402/shared";
import { asc, eq, lte } from "drizzle-orm";
import type { Ink402Db } from "./db/client.js";
import { messages } from "./db/schema.js";

const DAY_MS = 24 * 60 * 60_000;
const MOST_AT_ONCE = 100;

export type NewMessage = Omit<typeof messages.$inferInsert, "id" | "createdAt">;

/** Feedback for the operator. */
export class Inbox {
  constructor(private readonly db: Ink402Db) {}

  add(message: NewMessage) {
    this.db.insert(messages).values(message).run();
  }

  /** The oldest first. */
  list() {
    return this.db.select().from(messages).orderBy(asc(messages.id)).limit(MOST_AT_ONCE).all();
  }

  remove(id: number): boolean {
    return this.db.delete(messages).where(eq(messages.id, id)).returning().all().length > 0;
  }

  dropOld(now = Date.now()) {
    const oldest = new Date(now - MESSAGE_LIMITS.keptDays * DAY_MS);
    this.db.delete(messages).where(lte(messages.createdAt, oldest)).run();
  }
}
