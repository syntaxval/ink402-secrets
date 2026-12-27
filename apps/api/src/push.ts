import { isNoticeSignedBy } from "@ink402/whisper";
import { StrKey } from "@stellar/stellar-sdk";
import { desc, eq, inArray } from "drizzle-orm";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import type { Ink402Db } from "./db/client.js";
import { whisperPushes } from "./db/schema.js";
import type { Store } from "./store.js";

const PUSH_KEY_ROLE = "push";
const BROWSERS_PER_WALLET = 5;
const BROWSERS_PER_SALE = 20;
const SECONDS_TO_SEND = 10;
const SECONDS_TO_TEST = 60;

/** Push services write to this address if something is wrong. Set your own before going public. */
const CONTACT = process.env.INK402_PUSH_CONTACT ?? "https://example.com";

/** The server sends requests to these addresses, so it takes only those of real push services. */
const PUSH_SERVICES = [
  "push.apple.com",
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "notify.windows.com",
];

/** Where to reach one browser, and the keys that keep the message private on the way. */
export interface PushAddress {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export function isPushAddress({ endpoint, p256dh, auth }: PushAddress): boolean {
  if (!URL.canParse(endpoint) || endpoint.length > 1024) return false;
  const { protocol, hostname, port } = new URL(endpoint);
  return (
    protocol === "https:" &&
    port === "" &&
    PUSH_SERVICES.some((host) => hostname === host || hostname.endsWith(`.${host}`)) &&
    Buffer.from(p256dh, "base64url").length === 65 &&
    Buffer.from(auth, "base64url").length === 16
  );
}

/** Wakes browsers whose page is closed. Apple, Google or Mozilla deliver the message. */
export class PushSender {
  private keys: Promise<{ publicKey: string; privateKey: string }> | null = null;

  constructor(
    private readonly db: Ink402Db,
    private readonly store: Store,
  ) {}

  /** Browsers only accept pushes from the key they were given. */
  async publicKey(): Promise<string> {
    return (await this.loadKeys()).publicKey;
  }

  /** False if the wallet's owner didn't sign this. Otherwise anyone could push out their browsers. */
  async save(wallet: string, address: PushAddress, signature: string): Promise<boolean> {
    const noticeKey = await this.store.noticeKeyOf(wallet);
    const notice = { wallet, serverKey: await this.publicKey(), ...address };
    if (!noticeKey || !isNoticeSignedBy(noticeKey, notice, signature)) return false;
    const [known] = await this.db
      .select({ wallet: whisperPushes.wallet })
      .from(whisperPushes)
      .where(eq(whisperPushes.endpoint, address.endpoint));
    const values = { wallet, ...address, createdAt: new Date() };
    await this.db
      .insert(whisperPushes)
      .values(values)
      .onConflictDoUpdate({ target: whisperPushes.endpoint, set: values });
    const saved = await this.db
      .select({ endpoint: whisperPushes.endpoint })
      .from(whisperPushes)
      .where(eq(whisperPushes.wallet, wallet))
      .orderBy(desc(whisperPushes.createdAt));
    const extra = saved.slice(BROWSERS_PER_WALLET).map((row) => row.endpoint);
    if (extra.length > 0) await this.forget(extra);
    // A new browser gets a test message, so that its owner sees that it works.
    if (!known) void this.send(address, { isTest: true }, SECONDS_TO_TEST);
    return true;
  }

  async forget(endpoints: string[]) {
    await this.db.delete(whisperPushes).where(inArray(whisperPushes.endpoint, endpoints));
  }

  /** `seconds` is how long the push service keeps trying when a device is off. */
  async wake(wallets: string[], message: unknown, seconds: number) {
    const addresses = await this.db
      .select()
      .from(whisperPushes)
      .where(inArray(whisperPushes.wallet, wallets))
      .orderBy(desc(whisperPushes.createdAt))
      .limit(BROWSERS_PER_SALE);
    await Promise.all(addresses.map((address) => this.send(address, message, seconds)));
  }

  /** Never fails, because nobody waits for it. */
  private async send({ endpoint, p256dh, auth }: PushAddress, message: unknown, seconds: number) {
    try {
      await sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify(message), {
        vapidDetails: { subject: CONTACT, ...(await this.loadKeys()) },
        TTL: seconds,
        urgency: "high",
        timeout: SECONDS_TO_SEND * 1000,
      });
    } catch (err) {
      const status = err instanceof WebPushError ? err.statusCode : null;
      // The person turned notifications off, or removed the browser.
      if (status === 404 || status === 410) {
        await this.forget([endpoint]).catch((cause) =>
          console.error("[ink402] Couldn't forget a browser:", cause),
        );
        return;
      }
      console.error(`[ink402] ${new URL(endpoint).hostname} refused a push:`, status ?? err);
    }
  }

  private loadKeys() {
    this.keys ??= this.readOrCreateKeys().catch((err) => {
      this.keys = null;
      throw err;
    });
    return this.keys;
  }

  private async readOrCreateKeys() {
    const saved = await this.store.getSystemAccount(PUSH_KEY_ROLE);
    if (saved) {
      const privateKey = Buffer.from(StrKey.decodeEd25519SecretSeed(saved.secretKey));
      return { publicKey: saved.publicKey, privateKey: privateKey.toString("base64url") };
    }
    const keys = generateVAPIDKeys();
    await this.store.saveSystemAccount({
      role: PUSH_KEY_ROLE,
      publicKey: keys.publicKey,
      // The store locks everything that is written like a wallet key. This one is 32 bytes too.
      secretKey: StrKey.encodeEd25519SecretSeed(Buffer.from(keys.privateKey, "base64url")),
      creationTxHash: null,
    });
    return keys;
  }
}
