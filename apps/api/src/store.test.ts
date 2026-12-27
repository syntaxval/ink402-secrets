import { expect, it } from "vitest";
import { wallets, whisperAsks, whisperPushes, whisperSecrets } from "./db/schema.js";
import type { PushSender } from "./push.js";
import type { Relayer } from "./relayer.js";
import { Store } from "./store.js";
import { openTestDatabase } from "./test-database.js";
import { WhisperService } from "./whisper.js";

const secret = (id: string, author: string, createdAt = new Date()) => ({
  ...{ id, contractId: "C", title: `Title ${id}`, author, price: "1000000", box: "ab" },
  ...{ sealed: true, createdAt },
});
const ask = (secretId: string, buyer: string, status: string) => ({
  ...{ secretId, buyer, status, checkAt: Date.now() + 60_000 },
});

function start() {
  const db = openTestDatabase();
  const config = { contractId: "C", treasury: "G" };
  const service = new WhisperService(db, {} as Relayer, {} as PushSender, config);
  return { db, service, store: new Store(db) };
}

it("deletes an account, but keeps what others paid for", async () => {
  const { db, service, store } = start();
  const record = { words: "w", passkey: null, noticeKey: "n", signature: "s" };
  await store.saveWallet("anna", record);
  db.insert(whisperPushes).values({ endpoint: "e", wallet: "anna", p256dh: "p", auth: "a" }).run();
  const mine = ["unsold", "sold", "paid"].map((id) => secret(id, "anna"));
  db.insert(whisperSecrets)
    .values([...mine, secret("other", "ben")])
    .run();
  db.insert(whisperAsks)
    .values([ask("sold", "ben", "told"), ask("paid", "ben", "waiting")])
    .run();
  await store.deleteWallet("anna");
  expect((await service.list()).secrets.map(({ id }) => id)).toEqual(["other"]);
  expect((await service.own("ben")).map(({ id }) => id).sort()).toEqual(["other", "paid", "sold"]);
  expect(await service.find("unsold")).toBeNull();
  expect(db.select().from(whisperPushes).all()).toEqual([]);
  expect(db.select().from(wallets).all()).toEqual([]);
  expect(db.select().from(whisperAsks).all()).toHaveLength(2);
});

it("only tells people about buyers they can answer", async () => {
  const { db, service } = start();
  db.insert(whisperSecrets)
    .values([secret("a", "anna"), secret("b", "spammer")])
    .run();
  const spam = Array.from({ length: 300 }, (_, i) => ask("b", `bot${i}`, "waiting"));
  for (const one of spam) db.insert(whisperAsks).values(one).run();
  db.insert(whisperAsks)
    .values([ask("a", "ben", "told"), ask("a", "carl", "waiting")])
    .run();
  const carl = [{ id: "a", buyer: "carl" }];
  expect(await service.waitingFor("anna")).toEqual(carl);
  expect(await service.waitingFor("ben")).toEqual(carl);
  expect(await service.waitingFor("carl")).toEqual([]);
  expect(await service.waitingFor("spammer")).toHaveLength(50);
});

it("counts buyers and hides what was taken down", async () => {
  const { db, service } = start();
  db.insert(whisperSecrets)
    .values([secret("a", "anna")])
    .run();
  db.insert(whisperAsks)
    .values([ask("a", "ben", "told"), ask("a", "carl", "waiting")])
    .run();
  expect((await service.list()).secrets[0]?.buyers).toBe(1);
  expect(await service.withdraw("a")).toBe(true);
  expect(await service.withdraw("nothing")).toBe(false);
  expect((await service.list()).secrets).toEqual([]);
});
