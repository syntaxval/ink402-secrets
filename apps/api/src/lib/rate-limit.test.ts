import { Hono } from "hono";
import { expect, it } from "vitest";
import { requestCounts } from "../db/schema.js";
import { openTestDatabase } from "../test-database.js";
import { limitRequests } from "./rate-limit.js";

function start(options: { max: number; totalMax?: number }, db = openTestDatabase()) {
  const app = new Hono();
  const saved = { db, name: "test", key: "secret" };
  app.use("*", limitRequests({ windowMs: 60_000, saved, ...options }));
  app.get("/:answer", (c) => c.body(null, c.req.param("answer") === "good" ? 200 : 400));
  const call = async (address: string, answer = "good") =>
    (await app.request(`/${answer}`, { headers: { "cf-connecting-ip": address } })).status;
  return { call, db };
}

it("counts a whole home network as one caller", async () => {
  const { call } = start({ max: 2 });
  expect(await call("2a02:810d:1234:5678::1")).toBe(200);
  expect(await call("2a02:810d:1234:5678:ffff:1:2:3")).toBe(200);
  expect(await call("2a02:810d:1234:5678:9::")).toBe(429);
  expect(await call("2a02:810d:1234:5679::1")).toBe(200);
  expect(await call("10.0.0.1")).toBe(200);
});

it("doesn't let nonsense use up what everyone shares", async () => {
  const { call } = start({ max: 5, totalMax: 2 });
  for (const address of ["1.1.1.1", "1.1.1.2", "1.1.1.3"]) {
    expect(await call(address, "bad")).toBe(400);
  }
  expect(await call("2.2.2.1")).toBe(200);
  expect(await call("2.2.2.2")).toBe(200);
  expect(await call("2.2.2.3")).toBe(429);
});

it("remembers after a restart, without the address", async () => {
  const { call, db } = start({ max: 1 });
  expect(await call("3.3.3.3")).toBe(200);
  expect(await start({ max: 1 }, db).call("3.3.3.3")).toBe(429);
  expect(JSON.stringify(db.select().from(requestCounts).all())).not.toContain("3.3.3.3");
});
