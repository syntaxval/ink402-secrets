import { MESSAGE_LIMITS } from "@ink402/shared";
import { asc, eq, lte } from "drizzle-orm";
import type { Ink402Db } from "./db/client.js";
import { messages, whisperSecrets } from "./db/schema.js";

const DAY_MS = 24 * 60 * 60_000;
const MOST_AT_ONCE = 100;

export type NewMessage = Omit<typeof messages.$inferInsert, "id" | "createdAt">;

/** Messages and reports for the operator. */
export class Inbox {
  constructor(private readonly db: Ink402Db) {}

  /** False if it reports a secret that isn't here. */
  add(message: NewMessage): boolean {
    if (message.secretId) {
      const reported = eq(whisperSecrets.id, message.secretId);
      if (!this.db.select().from(whisperSecrets).where(reported).get()) return false;
    }
    this.db.insert(messages).values(message).run();
    return true;
  }

  /** The oldest first, with what is needed to judge a reported secret. */
  list() {
    const { title, box, withdrawn } = whisperSecrets;
    return this.db
      .select({ message: messages, secret: { title, box, withdrawn } })
      .from(messages)
      .leftJoin(whisperSecrets, eq(whisperSecrets.id, messages.secretId))
      .orderBy(asc(messages.id))
      .limit(MOST_AT_ONCE)
      .all();
  }

  remove(id: number): boolean {
    return this.db.delete(messages).where(eq(messages.id, id)).returning().all().length > 0;
  }

  dropOld(now = Date.now()) {
    const oldest = new Date(now - MESSAGE_LIMITS.keptDays * DAY_MS);
    this.db.delete(messages).where(lte(messages.createdAt, oldest)).run();
  }
}
