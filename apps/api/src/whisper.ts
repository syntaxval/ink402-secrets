import { createHash } from "node:crypto";
import { SECRET_LIMITS, usdcToAtomicUnits } from "@ink402/shared";
import { WhisperContract } from "@ink402/whisper";
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { and, desc, eq, inArray, or } from "drizzle-orm";
import type { Ink402Db } from "./db/client.js";
import { whisperAsks, whisperSecrets } from "./db/schema.js";
import type { StellarTestnetRelayer } from "./stellar-testnet.js";
import type { Ink402Store } from "./store.js";

export const WHISPER_CONTRACT_ROLE = "contract:whisper";

/** 1 XLM is the least a Stellar account can hold. The rest pays for well over 100 answers. */
const VOICE_XLM = "2";

/** Each voice costs us real XLM later, so there is a limit for everyone together. */
const MAX_VOICES_PER_DAY = 200;

/** A signed call expires after about 5 minutes, so after this it can't arrive any more. */
const GIVE_UP_AFTER_MS = 10 * 60_000;

const MAX_BOX_BYTES = 9 * 1024;

type SecretRow = typeof whisperSecrets.$inferSelect;
type AskRow = typeof whisperAsks.$inferSelect;

/** Something the person can fix. Its message is safe to show. */
export class WhisperRequestError extends Error {}

function callArguments(authorization: string) {
  try {
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(authorization, "base64");
    const { function: root } = entry.rootInvocation;
    if (root.type !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("not a call");
    return { entry, args: root.contractFn.args.map((arg) => scValToNative(arg)) };
  } catch {
    throw new WhisperRequestError("This authorization can't be read");
  }
}

/** Take the secret's details from what the author signed, and check that the text belongs to it. */
export function readSealRequest(body: { author: string; box: string; authorization: string }) {
  const { entry, args } = callArguments(body.authorization);
  const [id, author, price, , textHash, voice] = args;
  if (args.length !== 6 || author !== body.author) {
    throw new WhisperRequestError("This authorization is for something else");
  }
  if (!/^([0-9a-f]{2})+$/.test(body.box) || body.box.length > MAX_BOX_BYTES * 2) {
    throw new WhisperRequestError("The scrambled text is empty or too long");
  }
  const hash = createHash("sha256").update(Buffer.from(body.box, "hex")).digest("hex");
  if (hash !== Buffer.from(textHash).toString("hex")) {
    throw new WhisperRequestError("The scrambled text doesn't match what was signed");
  }
  if (
    price < BigInt(usdcToAtomicUnits(String(SECRET_LIMITS.minPriceUsdc))) ||
    price > BigInt(usdcToAtomicUnits(String(SECRET_LIMITS.maxPriceUsdc)))
  ) {
    throw new WhisperRequestError(
      `The price must be between $${SECRET_LIMITS.minPriceUsdc} and $${SECRET_LIMITS.maxPriceUsdc}`,
    );
  }
  return {
    entry,
    id: Buffer.from(id).toString("hex"),
    price: String(price),
    voice: String(voice),
  };
}

export function readAskRequest(body: { buyer: string; authorization: string }) {
  const { entry, args } = callArguments(body.authorization);
  const [id, buyer] = args;
  if (args.length !== 6 || buyer !== body.buyer) {
    throw new WhisperRequestError("This authorization is for something else");
  }
  return { entry, id: Buffer.from(id).toString("hex") };
}

/** Turn a refusal from the contract or from the USDC contract into words. */
function explain(err: unknown, action: "seal" | "ask"): Error {
  const code = /Error\(Contract, #(\d+)\)/.exec(err instanceof Error ? err.message : "")?.[1];
  const reasons: Record<string, string> = {
    // The USDC contract uses 10 for an empty wallet. Neither call can return our own number 10.
    "10": "Your wallet doesn't have enough USDC",
    "13": "Your wallet can't hold USDC yet",
    ...(action === "seal"
      ? { "1": "This secret is already sealed", "3": "The price is too low", "4": "Bad lock" }
      : {
          "2": "This secret isn't on Stellar",
          "5": "You already know this secret",
          "6": "You already paid for this secret",
          "7": "This waiting time isn't allowed",
        }),
  };
  const reason = code && reasons[code];
  return reason
    ? new WhisperRequestError(reason)
    : err instanceof Error
      ? err
      : new Error("failed");
}

/**
 * The server's part of the whisper lock. It keeps the scrambled texts, pays network fees and says
 * who is waiting. It never sees a key, wrapped or not. `docs/whisper-lock.md` has the whole design.
 */
export class WhisperService {
  private checking = false;
  private readonly voicesToday = { day: "", count: 0 };

  constructor(
    private readonly db: Ink402Db,
    private readonly store: Ink402Store,
    private readonly relayer: StellarTestnetRelayer,
    private readonly seededSlugs: string[],
  ) {}

  async contractId(): Promise<string | null> {
    return (await this.store.getSystemAccount(WHISPER_CONTRACT_ROLE))?.publicKey ?? null;
  }

  async list() {
    const contractId = await this.contractId();
    const secrets = await this.db
      .select({
        id: whisperSecrets.id,
        contractId: whisperSecrets.contractId,
        title: whisperSecrets.title,
        author: whisperSecrets.author,
        price: whisperSecrets.price,
      })
      .from(whisperSecrets)
      .where(eq(whisperSecrets.sealed, true))
      .orderBy(desc(whisperSecrets.createdAt))
      .limit(100);
    return { contractId, secrets };
  }

  async box(id: string): Promise<string | null> {
    const [row] = await this.db.select().from(whisperSecrets).where(eq(whisperSecrets.id, id));
    return row?.box ?? null;
  }

  async waiting() {
    return this.db
      .select({ id: whisperAsks.secretId, buyer: whisperAsks.buyer })
      .from(whisperAsks)
      .where(eq(whisperAsks.status, "waiting"))
      .orderBy(whisperAsks.createdAt)
      .limit(200);
  }

  async seal(body: { author: string; title: string; box: string; authorization: string }) {
    const contractId = await this.contractId();
    if (!contractId) throw new WhisperRequestError("The whisper contract isn't deployed yet");
    const { entry, id, price, voice } = readSealRequest(body);
    // Save the text before the fee is paid. If the server stops in between, the check below
    // finds the secret on Stellar and publishes it.
    const { author, title, box } = body;
    const added = await this.db
      .insert(whisperSecrets)
      .values({ id, contractId, title, author, voice, price, box })
      .onConflictDoNothing()
      .returning();
    if (added.length === 0) throw new WhisperRequestError("This secret is already here");
    await this.relayer.ensureInitialized(this.seededSlugs);
    try {
      await this.relayer.submitFor(author, entry, { contractId, functionName: "seal" });
    } catch (err) {
      throw explain(err, "seal");
    }
    await this.db.update(whisperSecrets).set({ sealed: true }).where(eq(whisperSecrets.id, id));
    void this.check();
    return { id };
  }

  async ask(body: { buyer: string; authorization: string }) {
    const { entry, id } = readAskRequest(body);
    const { buyer } = body;
    const [secret] = await this.db.select().from(whisperSecrets).where(eq(whisperSecrets.id, id));
    if (!secret?.sealed) throw new WhisperRequestError("There is no such secret");
    // Save this before the money moves, so a stopped server still finds the buyer again. A new
    // try restarts the clock, or the check could drop it because of an old one that failed.
    await this.db
      .insert(whisperAsks)
      .values({ secretId: id, buyer, status: "sending" })
      .onConflictDoUpdate({
        target: [whisperAsks.secretId, whisperAsks.buyer],
        set: { createdAt: new Date() },
      });
    await this.relayer.ensureInitialized(this.seededSlugs);
    try {
      await this.relayer.submitFor(buyer, entry, {
        contractId: secret.contractId,
        functionName: "ask",
      });
    } catch (err) {
      throw explain(err, "ask");
    }
    await this.db
      .update(whisperAsks)
      .set({ status: "waiting" })
      .where(
        and(
          eq(whisperAsks.secretId, id),
          eq(whisperAsks.buyer, buyer),
          eq(whisperAsks.status, "sending"),
        ),
      );
    return { id };
  }

  /** Compare every open row with Stellar, return overdue money and fund new voices. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      await this.relayer.ensureInitialized(this.seededSlugs);
      const [secrets, asks] = await Promise.all([
        this.db
          .select()
          .from(whisperSecrets)
          .where(or(eq(whisperSecrets.sealed, false), eq(whisperSecrets.voiceFunded, false)))
          .limit(200),
        this.db
          .select({ ask: whisperAsks, contractId: whisperSecrets.contractId })
          .from(whisperAsks)
          .innerJoin(whisperSecrets, eq(whisperSecrets.id, whisperAsks.secretId))
          .where(
            or(
              inArray(whisperAsks.status, ["sending", "waiting"]),
              and(eq(whisperAsks.status, "told"), eq(whisperAsks.voiceFunded, false)),
            ),
          )
          .limit(200),
      ]);
      for (const secret of secrets) {
        await this.checkSecret(secret).catch((err) => logFailure("secret", secret.id, err));
      }
      for (const { ask, contractId } of asks) {
        await this.checkAsk(ask, contractId).catch((err) => logFailure("ask", ask.secretId, err));
      }
    } finally {
      this.checking = false;
    }
  }

  private async checkSecret(row: SecretRow) {
    const here = eq(whisperSecrets.id, row.id);
    if (!row.sealed) {
      const found = await new WhisperContract(row.contractId).secret(row.id);
      if (!found) {
        if (isOld(row.createdAt)) await this.db.delete(whisperSecrets).where(here);
        return;
      }
      await this.db.update(whisperSecrets).set({ sealed: true }).where(here);
    }
    await this.fundVoice(row.voice);
    await this.db.update(whisperSecrets).set({ voiceFunded: true }).where(here);
  }

  private async checkAsk(row: AskRow, contractId: string) {
    const here = and(eq(whisperAsks.secretId, row.secretId), eq(whisperAsks.buyer, row.buyer));
    const contract = new WhisperContract(contractId);
    const knower = await contract.knower(row.secretId, row.buyer);
    if (knower) {
      if (row.status !== "told") {
        await this.db.update(whisperAsks).set({ status: "told" }).where(here);
      }
      await this.fundVoice(knower.voice);
      await this.db.update(whisperAsks).set({ voiceFunded: true }).where(here);
      return;
    }
    const [ledger, ask] = await Promise.all([
      contract.latestLedger(),
      contract.asked(row.secretId, row.buyer),
    ]);
    if (!ask) {
      if (isOld(row.createdAt)) await this.db.delete(whisperAsks).where(here);
      return;
    }
    if (ledger > ask.until) {
      await this.relayer.submitOperation(contract.refundOperation(row.secretId, row.buyer));
      await this.db.delete(whisperAsks).where(here);
    } else if (row.status === "sending") {
      await this.db.update(whisperAsks).set({ status: "waiting" }).where(here);
    }
  }

  private async fundVoice(voice: string) {
    const today = new Date().toISOString().slice(0, 10);
    if (this.voicesToday.day !== today) Object.assign(this.voicesToday, { day: today, count: 0 });
    if (this.voicesToday.count >= MAX_VOICES_PER_DAY) {
      throw new Error("No more XLM for new voices today");
    }
    await this.relayer.fundNewAccount(voice, VOICE_XLM);
    this.voicesToday.count += 1;
  }
}

function isOld(createdAt: Date) {
  return Date.now() - createdAt.getTime() > GIVE_UP_AFTER_MS;
}

function logFailure(kind: string, id: string, err: unknown) {
  console.error(`[ink402] Could not check whisper ${kind} ${id}:`, err);
}
