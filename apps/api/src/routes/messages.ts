import { MESSAGE_LIMITS } from "@ink402/shared";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import type { Config } from "../config.js";
import type { Inbox, NewMessage } from "../inbox.js";

/** Read a message, or say what is wrong with it. */
function readMessage(body: unknown): NewMessage | string {
  const fields = (body ?? {}) as Record<string, unknown>;
  const read = (name: string) => {
    const value = fields[name];
    return typeof value === "string" ? value.trim() : "";
  };
  const text = read("text");
  const replyTo = read("replyTo");
  if (!text) return "Write something first";
  if (Array.from(text).length > MESSAGE_LIMITS.textChars) return "This message is too long";
  if (Array.from(replyTo).length > MESSAGE_LIMITS.replyToChars) return "This address is too long";
  return { text, replyTo: replyTo || null };
}

export function createMessagesRouter(inbox: Inbox, { adminKey }: Pick<Config, "adminKey">) {
  const router = new Hono();
  const onlyOperator = bearerAuth({ token: adminKey });

  router.post("/", async (c) => {
    const message = readMessage(await c.req.json().catch(() => null));
    if (typeof message === "string") return c.json({ error: message }, 400);
    inbox.add(message);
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
