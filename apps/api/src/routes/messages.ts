import { MESSAGE_LIMITS, REPORT_REASONS } from "@ink402/shared";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import type { Config } from "../config.js";
import type { Inbox, NewMessage } from "../inbox.js";

const SECRET_ID = /^[0-9a-f]{64}$/;
const KEY = /^[0-9a-f]{192}$/;

/** Read a message, or say what is wrong with it. */
function readMessage(body: unknown): NewMessage | string {
  const fields = (body ?? {}) as Record<string, unknown>;
  const read = (name: string) => {
    const value = fields[name];
    return typeof value === "string" ? value.trim() : "";
  };
  const text = read("text");
  const replyTo = read("replyTo") || null;
  if (Array.from(text).length > MESSAGE_LIMITS.textChars) return "This message is too long";
  if (replyTo && Array.from(replyTo).length > MESSAGE_LIMITS.replyToChars) {
    return "The address for an answer is too long";
  }
  const secretId = read("secretId");
  if (!secretId) return text ? { text, replyTo } : "Write something first";

  const reason = read("reason");
  const key = read("key") || null;
  if (!SECRET_ID.test(secretId)) return "There is no such secret";
  if (!Object.hasOwn(REPORT_REASONS, reason)) return "Choose what is wrong with the note";
  if (key && !KEY.test(key)) return "This key can't be read";
  return { text, replyTo, secretId, reason, key };
}

export function createMessagesRouter(inbox: Inbox, { adminKey }: Pick<Config, "adminKey">) {
  const router = new Hono();
  const onlyOperator = bearerAuth({ token: adminKey });

  router.post("/", async (c) => {
    const message = readMessage(await c.req.json().catch(() => null));
    if (typeof message === "string") return c.json({ error: message }, 400);
    if (!inbox.add(message)) return c.json({ error: "There is no such secret" }, 404);
    return c.json({ sent: true }, 201);
  });

  router.get("/", onlyOperator, (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ messages: inbox.list() });
  });

  router.delete("/:id", onlyOperator, (c) =>
    c.json({ deleted: inbox.remove(Number(c.req.param("id"))) }),
  );

  return router;
}
