import { signDeletion, signNotice } from "@ink402/whisper";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import { createApp, type Services } from "./app.js";
import type { Ink402Db } from "./db/client.js";
import { PushSender } from "./push.js";
import { openTestDatabase } from "./test-database.js";

const sendNotification = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("web-push", async (load) => ({ ...(await load<object>()), sendNotification }));

const wallet = StrKey.encodeContract(Buffer.alloc(32, 7));
const owner = Keypair.random();
const words = Buffer.from(owner.rawPublicKey()).toString("hex");
const noticeKey = "cd".repeat(32);
const master = "aa".repeat(32);
/** The notice key that belongs to `master`. */
const MASTERS_KEY = "ef55052eeb50e8ec41d9aa3392a39a33b18ec4e50241d3dc7695c0690fd2651a";
const passkey = { credentialId: "my-key", publicKeyHex: `04${"cd".repeat(64)}` };

function signed(key: typeof passkey | null, by = owner) {
  const { credentialId, publicKeyHex } = key ?? { credentialId: null, publicKeyHex: null };
  const statement = ["ink402 wallet v1", words, credentialId, publicKeyHex, noticeKey];
  const signature = Buffer.from(by.sign(Buffer.from(JSON.stringify(statement))));
  return { words, passkey: key, noticeKey, signature: signature.toString("base64") };
}

const basics = () => ({ db: openTestDatabase(), config: { adminKey: "k".repeat(32) } });

function start(saved: object | null = null) {
  const saveWallet = vi.fn(async () => {});
  const openWallet = vi.fn(async () => wallet);
  const app = createApp({
    ...basics(),
    store: { findWallet: async () => saved, saveWallet },
    relayer: { openWallet, balance: async () => "499.96" },
    whisper: {},
    push: {},
  } as unknown as Services);
  const open = (record: object) => post(app, "/api/wallets", record);
  return { app, open, openWallet, saveWallet };
}

function post(app: ReturnType<typeof createApp>, path: string, body: object) {
  return app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("opening a wallet", () => {
  it.each([null, passkey])("works with and without a passkey", async (key) => {
    const { open, openWallet, saveWallet } = start();
    const response = await open(signed(key));
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ address: wallet });
    expect(openWallet).toHaveBeenCalledWith(signed(key));
    expect(saveWallet).toHaveBeenCalledWith(wallet, signed(key));
  });

  it("refuses broken keys and other people's keys, and never pays for them", async () => {
    const { passkey: _none, ...withoutPasskey } = signed(null);
    for (const wrong of [
      {},
      { ...signed(null), words: "ab" },
      { ...signed(null), signature: "" },
      { ...signed(passkey), passkey: null },
      { ...signed(null), passkey: { credentialId: "my-key" } },
      { ...signed(null), noticeKey: "ef".repeat(32) },
      withoutPasskey,
      signed(null, Keypair.random()),
    ]) {
      const { open, openWallet } = start();
      expect((await open(wrong)).status).toBe(400);
      expect(openWallet).not.toHaveBeenCalled();
    }
  });

  it("lets one caller try five times an hour", async () => {
    const { open } = start();
    for (let attempt = 0; attempt < 5; attempt++) expect((await open({})).status).toBe(400);
    expect((await open(signed(null))).status).toBe(429);
  });

  it("gives 12 words only one wallet", async () => {
    const { open, openWallet } = start({ address: wallet });
    expect((await open(signed(null))).status).toBe(409);
    expect(openWallet).not.toHaveBeenCalled();
  });

  it("gives the same answer when a request is repeated", async () => {
    const { open, openWallet } = start({ address: wallet, ...signed(null) });
    expect(await (await open(signed(null))).json()).toEqual({ address: wallet });
    expect(openWallet).not.toHaveBeenCalled();
  });

  it("finds a wallet by its 12 words", async () => {
    const saved = { address: wallet, ...signed(passkey) };
    const found = await start(saved).app.request(`/api/wallets/by-words/${words}`);
    expect(await found.json()).toEqual(saved);
    expect((await start().app.request(`/api/wallets/by-words/${words}`)).status).toBe(404);
  });
});

describe("turning on notifications", () => {
  const browser = {
    wallet,
    endpoint: "https://web.push.apple.com/abc",
    p256dh: Buffer.alloc(65, 4).toString("base64url"),
    auth: Buffer.alloc(16, 4).toString("base64url"),
  };

  async function startWithOwner() {
    let known: object[] = [];
    const insert = vi.fn(() => ({
      values: (row: object) => ({
        onConflictDoUpdate: async () => {
          known = [row];
        },
      }),
    }));
    const found = {
      from: () => found,
      where: () => Object.assign(Promise.resolve(known), { orderBy: async () => known }),
    };
    const push = new PushSender(
      { insert, select: () => found } as unknown as Ink402Db,
      {
        noticeKeyOf: async (address: string) => (address === wallet ? MASTERS_KEY : null),
      } as never,
      { push: { publicKey: "server", privateKey: "key" }, pushContact: "https://ink402.test" },
    );
    const app = createApp({
      ...basics(),
      store: {},
      relayer: {},
      whisper: {},
      push,
    } as unknown as Services);
    return { insert, save: (body: object) => post(app, "/api/whisper/pushes", body) };
  }

  it("needs the signature of the wallet's owner", async () => {
    const { insert, save } = await startWithOwner();
    const notice = { ...browser, serverKey: "server" };
    const stranger = StrKey.encodeContract(Buffer.alloc(32, 8));
    for (const wrong of [
      browser,
      { ...browser, signature: "nonsense" },
      { ...browser, signature: await signNotice("bb".repeat(32), notice) },
      { ...browser, signature: await signNotice(master, { ...notice, serverKey: "other" }) },
      { ...browser, signature: await signNotice(master, { ...notice, endpoint: "other" }) },
      { ...browser, wallet: stranger, signature: await signNotice(master, notice) },
    ]) {
      expect((await save(wrong)).status).toBe(400);
    }
    expect(insert).not.toHaveBeenCalled();
    const signature = await signNotice(master, notice);
    expect((await save({ ...browser, signature })).status).toBe(201);
    expect(insert).toHaveBeenCalledOnce();
  });

  it("sends a test notification, but only the first time", async () => {
    sendNotification.mockClear();
    const { save } = await startWithOwner();
    const signature = await signNotice(master, { ...browser, serverKey: "server" });
    await save({ ...browser, signature });
    await save({ ...browser, signature });
    await vi.waitFor(() => expect(sendNotification).toHaveBeenCalled());
    expect(sendNotification).toHaveBeenCalledOnce();
    const { endpoint, p256dh, auth } = browser;
    const address = { endpoint, keys: { p256dh, auth } };
    expect(sendNotification).toHaveBeenCalledWith(address, '{"isTest":true}', expect.anything());
  });
});

describe("deleting an account", () => {
  async function remove(savedKey: string | null, signature: string) {
    const deleteWallet = vi.fn(async () => {});
    const app = createApp({
      ...basics(),
      store: { noticeKeyOf: async () => savedKey, deleteWallet },
      relayer: {},
      whisper: {},
      push: {},
    } as unknown as Services);
    const response = await app.request(`/api/wallets/${wallet}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ signature }),
    });
    return { status: response.status, deleteWallet };
  }

  it("needs the signature of the wallet's owner", async () => {
    const own = MASTERS_KEY;
    const good = await remove(own, await signDeletion(master, wallet));
    expect(good.status).toBe(200);
    expect(good.deleteWallet).toHaveBeenCalledWith(wallet);
    const other = StrKey.encodeContract(Buffer.alloc(32, 8));
    for (const wrong of [
      "",
      await signDeletion("bb".repeat(32), wallet),
      await signDeletion(master, other),
    ]) {
      const { status, deleteWallet } = await remove(own, wrong);
      expect(status).toBe(403);
      expect(deleteWallet).not.toHaveBeenCalled();
    }
  });

  it("can be asked for twice", async () => {
    expect((await remove(null, await signDeletion(master, wallet))).status).toBe(200);
  });
});

describe("the balance", () => {
  it("needs a real address", async () => {
    const { app } = start();
    const response = await app.request(`/api/wallets/${wallet}/balance`);
    expect(await response.json()).toEqual({ balanceUsdc: "499.96" });
    expect((await app.request("/api/wallets/nobody/balance")).status).toBe(400);
  });
});

describe("taking a secret down", () => {
  const takeDown = (authorization?: string) => {
    const withdraw = vi.fn(async () => true);
    const app = createApp({ ...basics(), whisper: { withdraw } } as unknown as Services);
    const headers: Record<string, string> = authorization ? { authorization } : {};
    const path = `/api/whisper/secrets/${"ab".repeat(32)}`;
    return { withdraw, response: app.request(path, { method: "DELETE", headers }) };
  };

  it("needs the operator's key", async () => {
    for (const wrong of [undefined, "Bearer ", `Bearer ${"x".repeat(32)}`]) {
      const { response, withdraw } = takeDown(wrong);
      expect([400, 401]).toContain((await response).status);
      expect(withdraw).not.toHaveBeenCalled();
    }
    const { response } = takeDown(`Bearer ${"k".repeat(32)}`);
    expect(await (await response).json()).toEqual({ withdrawn: true });
  });
});
