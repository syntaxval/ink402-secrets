import { describe, expect, it } from "vitest";
import { createApp, type Services } from "./app.js";
import { whisperSecrets } from "./db/schema.js";
import { Inbox } from "./inbox.js";
import { openTestDatabase } from "./test-database.js";

const adminKey = "k".repeat(32);
const operator = { authorization: `Bearer ${adminKey}` };
const secretId = "ab".repeat(32);
const key = "cd".repeat(96);

function start() {
  const db = openTestDatabase();
  db.insert(whisperSecrets)
    .values({ id: secretId, contractId: "C", title: "Soup", author: "A", price: "1", box: "00" })
    .run();
  const inbox = new Inbox(db);
  const app = createApp({ db, inbox, config: { adminKey } } as unknown as Services);
  const send = (body: unknown) =>
    app.request("/api/messages", { method: "POST", body: JSON.stringify(body) });
  return { app, inbox, send };
}

describe("messages", () => {
  it("reach the operator, and nobody else", async () => {
    const { app, send } = start();
    expect((await send({ text: " Hello ", replyTo: "me@example.com" })).status).toBe(201);
    expect((await send({ secretId, reason: "person", key })).status).toBe(201);
    expect((await app.request("/api/messages")).status).toBe(401);
    expect((await app.request("/api/messages/1", { method: "DELETE" })).status).toBe(401);

    const response = await app.request("/api/messages", { headers: operator });
    const { messages } = (await response.json()) as { messages: unknown[] };
    expect(messages).toMatchObject([
      { message: { text: "Hello", replyTo: "me@example.com", secretId: null }, secret: null },
      { message: { secretId, reason: "person", key }, secret: { title: "Soup", box: "00" } },
    ]);
    const deleted = await app.request("/api/messages/1", { method: "DELETE", headers: operator });
    expect(await deleted.json()).toEqual({ deleted: true });
  });

  it("are refused when something is missing or wrong", async () => {
    for (const [body, status] of [
      [null, 400],
      [{ text: " " }, 400],
      [{ text: "x".repeat(1001) }, 400],
      [{ text: "x", replyTo: "x".repeat(201) }, 400],
      [{ secretId: "nothing", reason: "other" }, 400],
      [{ secretId, reason: "constructor" }, 400],
      [{ secretId, reason: "other", key: "zz" }, 400],
      [{ secretId: "ef".repeat(32), reason: "other" }, 404],
    ] as const) {
      expect((await start().send(body)).status).toBe(status);
    }
  });

  it("are deleted after 90 days", () => {
    const { inbox } = start();
    inbox.add({ text: "Hello" });
    inbox.dropOld(Date.now() + 89 * 86_400_000);
    expect(inbox.list()).toHaveLength(1);
    inbox.dropOld(Date.now() + 91 * 86_400_000);
    expect(inbox.list()).toHaveLength(0);
  });
});
