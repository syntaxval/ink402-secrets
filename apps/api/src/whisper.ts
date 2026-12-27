import { createHash } from "node:crypto";
import { SECRET_LIMITS, usdcToAtomicUnits } from "@ink402/shared";
import { WhisperContract } from "@ink402/whisper";
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { and, asc, desc, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import type { Ink402Db } from "./db/client.js";
import { userProfiles, whisperAsks, whisperSecrets } from "./db/schema.js";
import { xlmPriceUsd } from "./lib/xlm-price.js";
import type { PushSender } from "./push.js";
import type { StellarTestnetRelayer } from "./stellar-testnet.js";
import type { Ink402Store } from "./store.js";

export const WHISPER_CONTRACT_ROLE = "contract:whisper";

/**
 * What the server pays the network, in XLM. Asking includes the later answer or refund. Nearly all
 * of it is rent for storage. Measured on testnet in December 2026. The main network has a longer
 * minimum, so measure again there. `docs/whisper-lock.md` has an estimate.
 */
const NETWORK_COST = { seal: 0.04, ask: 0.045, opening: 0.06 };

/** Leaves room for prices that move, and for the few transactions that fail. */
const SAFETY_MARGIN = 1.25;
const LEAST_FEE_CENTS = 2;
const UNITS_PER_CENT = 100_000n;

/** A signed call expires after about 5 minutes, so after this it can't arrive any more. */
const GIVE_UP_AFTER_MS = 10 * 60_000;

const SECONDS_PER_LEDGER = 5;

const MAX_BOX_BYTES = 9 * 1024;

/** What the page may know about a secret. */
const LISTED = {
  id: whisperSecrets.id,
  contractId: whisperSecrets.contractId,
  title: whisperSecrets.title,
  author: whisperSecrets.author,
  price: whisperSecrets.price,
  design: whisperSecrets.design,
  seed: whisperSecrets.seed,
  buyers: sql<number>`(select count(*)::int from ${whisperAsks} where ${whisperAsks.secretId} = ${whisperSecrets.id} and ${whisperAsks.status} = 'told')`,
};

type SecretRow = typeof whisperSecrets.$inferSelect;
type AskRow = typeof whisperAsks.$inferSelect;

/** Something the person can fix. Its message is safe to show. */
export class WhisperRequestError extends Error {}

/** What someone signed, and what they agreed to pay the server for sending it. */
interface PaidRequest {
  entry: xdr.SorobanAuthorizationEntry;
  id: string;
  helper: string;
  fee: bigint;
}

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
export function readSealRequest(body: {
  author: string;
  box: string;
  authorization: string;
}): PaidRequest & { price: string } {
  const { entry, args } = callArguments(body.authorization);
  const [id, author, price, , textHash, helper, fee] = args;
  if (args.length !== 7 || author !== body.author) {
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
    helper: String(helper),
    fee: BigInt(fee),
  };
}

export function readAskRequest(body: { buyer: string; authorization: string }): PaidRequest {
  const { entry, args } = callArguments(body.authorization);
  const [id, buyer, , , , helper, fee] = args;
  if (args.length !== 7 || buyer !== body.buyer) {
    throw new WhisperRequestError("This authorization is for something else");
  }
  return {
    entry,
    id: Buffer.from(id).toString("hex"),
    helper: String(helper),
    fee: BigInt(fee),
  };
}

/** What to charge for something that costs this much XLM, in units of 0.0000001 USDC. */
export function feeFor(costXlm: number, xlmPrice: number): bigint {
  const cents = Math.ceil(costXlm * xlmPrice * SAFETY_MARGIN * 100);
  return BigInt(Math.max(LEAST_FEE_CENTS, cents)) * UNITS_PER_CENT;
}

/** The most the network may take, in stroops, so that this fee still covers it. */
export function mostCoveredBy(fee: bigint, xlmPrice: number): bigint {
  return BigInt(Math.floor(Number(fee) / xlmPrice));
}

// The USDC contract uses 10 for an empty wallet. Sealing and asking can't return our own number 10.
const WALLET_REASONS = {
  "10": "Your wallet doesn't have enough USDC",
  "13": "Your wallet can't hold USDC yet",
};

const REASONS: Record<"seal" | "ask" | "tell", Record<string, string>> = {
  seal: {
    ...WALLET_REASONS,
    "1": "This secret is already sealed",
    "3": "The price is too low",
    "4": "This lock isn't safe",
  },
  ask: {
    ...WALLET_REASONS,
    "2": "This secret isn't on Stellar",
    "5": "You already know this secret",
    "6": "You already paid for this secret",
    "7": "This waiting time isn't allowed",
  },
  tell: {
    "8": "This buyer isn't waiting any more",
    "9": "The time for this answer is over",
    "11": "This wallet doesn't know the secret",
    "12": "The key is wrong",
  },
};

/** Turn a refusal from the contract or from the USDC contract into words. */
function explain(err: unknown, action: keyof typeof REASONS): unknown {
  const code = /Error\(Contract, #(\d+)\)/.exec(err instanceof Error ? err.message : "")?.[1];
  const reason = code && REASONS[action][code];
  return reason ? new WhisperRequestError(reason) : err;
}

/**
 * The server's part of the whisper lock. It keeps the scrambled texts, sends transactions and says
 * who is waiting. It only sees keys that are wrapped for someone else. Authors and buyers pay for
 * what their transactions cost. `docs/whisper-lock.md` has the whole design.
 */
export class WhisperService {
  private checking = false;

  constructor(
    private readonly db: Ink402Db,
    private readonly store: Ink402Store,
    private readonly relayer: StellarTestnetRelayer,
    private readonly seededSlugs: string[],
    private readonly push: PushSender,
  ) {}

  async contractId(): Promise<string | null> {
    return (await this.store.getSystemAccount(WHISPER_CONTRACT_ROLE))?.publicKey ?? null;
  }

  /** What this wallet has to pay, in units of 0.0000001 USDC. */
  async fees(wallet: string) {
    const [treasury, xlmPrice, owesOpening] = await Promise.all([
      this.store.getSystemAccount("treasury"),
      xlmPriceUsd(),
      this.owesOpening(wallet),
    ]);
    if (!treasury) throw new WhisperRequestError("The server has no wallet for its fees yet");
    const opening = owesOpening ? feeFor(NETWORK_COST.opening, xlmPrice) : 0n;
    return {
      helper: treasury.publicKey,
      seal: String(feeFor(NETWORK_COST.seal, xlmPrice) + opening),
      ask: String(feeFor(NETWORK_COST.ask, xlmPrice) + opening),
      opening: String(opening),
    };
  }

  /** The server opens wallets while they are still empty, so their owners pay later. */
  private async owesOpening(wallet: string): Promise<boolean> {
    const [profile] = await this.db
      .select({ paid: userProfiles.openingPaid })
      .from(userProfiles)
      .where(
        and(
          eq(userProfiles.walletAddress, wallet),
          or(isNotNull(userProfiles.credentialId), isNotNull(userProfiles.recoveryKey)),
        ),
      );
    return profile?.paid === false;
  }

  /** Send what someone signed, but only if their fee covers what the network takes for it. */
  private async submitPaid(
    who: string,
    request: PaidRequest,
    contractId: string,
    action: "seal" | "ask",
  ) {
    const fees = await this.fees(who);
    if (request.helper !== fees.helper || request.fee < BigInt(fees[action])) {
      throw new WhisperRequestError("The fee has changed. Reload the page and try again.");
    }
    await this.relayer.ensureInitialized(this.seededSlugs);
    // The opening part was spent when the wallet was made, so it can't pay for this too.
    const forThis = request.fee - BigInt(fees.opening);
    const maxFee = mostCoveredBy(forThis, await xlmPriceUsd());
    try {
      const target = { contractId, functionName: action, maxFee };
      await this.relayer.submitFor(who, request.entry, target);
    } catch (err) {
      throw explain(err, action);
    }
    await this.db
      .update(userProfiles)
      .set({ openingPaid: true })
      .where(eq(userProfiles.walletAddress, who));
  }

  async list() {
    const contractId = await this.contractId();
    const secrets = await this.db
      .select(LISTED)
      .from(whisperSecrets)
      .where(eq(whisperSecrets.sealed, true))
      .orderBy(desc(whisperSecrets.createdAt))
      .limit(100);
    return { contractId, secrets };
  }

  /** Everything a wallet wrote or paid for. It's a hint, because the page checks on Stellar. */
  async own(wallet: string) {
    const [wrote, bought] = await Promise.all([
      this.db
        .select({ ...LISTED, at: whisperSecrets.createdAt })
        .from(whisperSecrets)
        .where(and(eq(whisperSecrets.author, wallet), eq(whisperSecrets.sealed, true)))
        .orderBy(desc(whisperSecrets.createdAt))
        .limit(500),
      this.db
        .select({
          ...LISTED,
          at: whisperAsks.createdAt,
          status: whisperAsks.status,
          number: whisperAsks.number,
        })
        .from(whisperAsks)
        .innerJoin(whisperSecrets, eq(whisperSecrets.id, whisperAsks.secretId))
        .where(and(eq(whisperAsks.buyer, wallet), ne(whisperAsks.status, "sending")))
        .orderBy(desc(whisperAsks.createdAt))
        .limit(500),
    ]);
    return [...wrote.map((row) => ({ ...row, status: "wrote", number: 0 })), ...bought].sort(
      (a, b) => b.at.getTime() - a.at.getTime(),
    );
  }

  /** The first people who bought a secret, in order. The page draws each one's ink mark. */
  async knowers(id: string) {
    return this.db
      .select({ wallet: whisperAsks.buyer, number: whisperAsks.number })
      .from(whisperAsks)
      .where(
        and(
          eq(whisperAsks.secretId, id),
          eq(whisperAsks.status, "told"),
          isNotNull(whisperAsks.number),
        ),
      )
      .orderBy(asc(whisperAsks.number))
      .limit(200);
  }

  async find(id: string): Promise<SecretRow | null> {
    const [row] = await this.db.select().from(whisperSecrets).where(eq(whisperSecrets.id, id));
    return row ?? null;
  }

  async waiting() {
    return this.db
      .select({ id: whisperAsks.secretId, buyer: whisperAsks.buyer })
      .from(whisperAsks)
      .where(eq(whisperAsks.status, "waiting"))
      .orderBy(whisperAsks.createdAt)
      .limit(200);
  }

  async seal(
    body: { author: string; title: string; box: string; authorization: string },
    look: { design: string; seed: number } | null,
  ) {
    const contractId = await this.contractId();
    if (!contractId) throw new WhisperRequestError("The whisper contract isn't deployed yet");
    const request = readSealRequest(body);
    const { id, price } = request;
    const { author, title, box } = body;
    // Save the text before the fee is paid. If the server stops in between, the check below
    // finds the secret on Stellar and publishes it.
    const added = await this.db
      .insert(whisperSecrets)
      .values({ id, contractId, title, author, price, box, ...look })
      .onConflictDoNothing()
      .returning();
    if (added.length === 0) throw new WhisperRequestError("This secret is already here");
    await this.submitPaid(author, request, contractId, "seal");
    await this.db.update(whisperSecrets).set({ sealed: true }).where(eq(whisperSecrets.id, id));
    return { id };
  }

  async ask(body: { buyer: string; authorization: string }) {
    const request = readAskRequest(body);
    const { id } = request;
    const { buyer } = body;
    const secret = await this.find(id);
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
    await this.submitPaid(buyer, request, secret.contractId, "ask");
    await this.startWaiting({ secretId: id, buyer }, secret);
    return { id };
  }

  /** Send an answer. The buyer's fee has covered it. A wrong answer is refused for free. */
  async answer(body: { id: string; buyer: string; teller: string; key: string; hint: string }) {
    const { id, buyer, teller, key, hint } = body;
    const secret = await this.find(id);
    if (!secret) throw new WhisperRequestError("There is no such secret");
    await this.relayer.ensureInitialized(this.seededSlugs);
    const contract = new WhisperContract(secret.contractId);
    try {
      const { txHash } = await this.relayer.submitOperation(
        contract.tellOperation(id, buyer, teller, { key, hint }),
      );
      await this.setStatus({ secretId: id, buyer }, "told");
      // Only the ink marks need it, so an answer still counts without it.
      await contract
        .knower(id, buyer)
        .then((knower) => knower && this.saveNumber({ secretId: id, buyer }, knower.number))
        .catch((err) => logFailure("number", id, err));
      return { txHash };
    } catch (err) {
      throw explain(err, "tell");
    }
  }

  /** The money is in the contract. Wake everyone who can answer. */
  private async startWaiting(ask: Pick<AskRow, "secretId" | "buyer">, secret: SecretRow) {
    // The check and the request can both get here. Only the first one wakes people.
    if (!(await this.setStatus(ask, "waiting", "sending"))) return;
    // The buyer shouldn't have to wait for the push services.
    void this.wakeKnowers(ask.buyer, secret).catch((err) => logFailure("push", secret.id, err));
  }

  private async wakeKnowers(buyer: string, { id, contractId, title, author }: SecretRow) {
    const contract = new WhisperContract(contractId);
    const [ask, ledger, knowers] = await Promise.all([
      contract.asked(id, buyer),
      contract.latestLedger(),
      this.db
        .select({ wallet: whisperAsks.buyer })
        .from(whisperAsks)
        .where(and(eq(whisperAsks.secretId, id), eq(whisperAsks.status, "told")))
        .orderBy(desc(whisperAsks.createdAt))
        .limit(20),
    ]);
    if (!ask) return;
    await this.push.wake(
      [author, ...knowers.map(({ wallet }) => wallet)],
      { id, contractId, buyer, title },
      Math.max(0, ask.until - ledger) * SECONDS_PER_LEDGER,
    );
  }

  private async saveNumber(
    { secretId, buyer }: Pick<AskRow, "secretId" | "buyer">,
    number: number,
  ) {
    await this.db
      .update(whisperAsks)
      .set({ number })
      .where(and(eq(whisperAsks.secretId, secretId), eq(whisperAsks.buyer, buyer)));
  }

  /** True if it changed something. */
  private async setStatus(
    { secretId, buyer }: Pick<AskRow, "secretId" | "buyer">,
    status: "waiting" | "told",
    onlyFrom?: "sending",
  ): Promise<boolean> {
    const changed = await this.db
      .update(whisperAsks)
      .set({ status })
      .where(
        and(
          eq(whisperAsks.secretId, secretId),
          eq(whisperAsks.buyer, buyer),
          onlyFrom && eq(whisperAsks.status, onlyFrom),
        ),
      )
      .returning({ id: whisperAsks.secretId });
    return changed.length > 0;
  }

  /** Compare every open row with Stellar, and return money that waited too long. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const [secrets, asks] = await Promise.all([
        this.db.select().from(whisperSecrets).where(eq(whisperSecrets.sealed, false)).limit(200),
        this.db
          .select({ ask: whisperAsks, contractId: whisperSecrets.contractId })
          .from(whisperAsks)
          .innerJoin(whisperSecrets, eq(whisperSecrets.id, whisperAsks.secretId))
          .where(inArray(whisperAsks.status, ["sending", "waiting"]))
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
    if (await new WhisperContract(row.contractId).secret(row.id)) {
      await this.db.update(whisperSecrets).set({ sealed: true }).where(here);
    } else if (isOld(row.createdAt)) {
      await this.db.delete(whisperSecrets).where(here);
    }
  }

  private async checkAsk(row: AskRow, contractId: string) {
    const here = and(eq(whisperAsks.secretId, row.secretId), eq(whisperAsks.buyer, row.buyer));
    const contract = new WhisperContract(contractId);
    const knower = await contract.knower(row.secretId, row.buyer);
    if (knower) {
      await this.setStatus(row, "told");
      await this.saveNumber(row, knower.number);
      return;
    }
    const [ledger, ask] = await Promise.all([
      contract.latestLedger(),
      contract.asked(row.secretId, row.buyer),
    ]);
    if (!ask) {
      if (isOld(row.createdAt)) await this.db.delete(whisperAsks).where(here);
    } else if (ledger > ask.until) {
      await this.relayer.ensureInitialized(this.seededSlugs);
      await this.relayer.submitOperation(contract.refundOperation(row.secretId, row.buyer));
      await this.db.delete(whisperAsks).where(here);
    } else if (row.status === "sending") {
      const secret = await this.find(row.secretId);
      if (secret) await this.startWaiting(row, secret);
    }
  }
}

function isOld(createdAt: Date) {
  return Date.now() - createdAt.getTime() > GIVE_UP_AFTER_MS;
}

function logFailure(kind: string, id: string, err: unknown) {
  console.error(`[ink402] Could not check whisper ${kind} ${id}:`, err);
}
