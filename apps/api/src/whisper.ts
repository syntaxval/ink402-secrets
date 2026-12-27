import { createHash } from "node:crypto";
import { SECRET_LIMITS, usdcToAtomicUnits } from "@ink402/shared";
import { WhisperContract } from "@ink402/whisper";
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { and, asc, desc, eq, inArray, isNotNull, lte, ne, or, sql } from "drizzle-orm";
import type { Config } from "./config.js";
import type { Ink402Db } from "./db/client.js";
import { wallets, whisperAsks, whisperSecrets } from "./db/schema.js";
import { xlmPriceUsd } from "./lib/xlm-price.js";
import type { PushSender } from "./push.js";
import type { Relayer } from "./relayer.js";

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

const CHECKS_PER_RUN = 4;
const SENDING_CHECK_MS = 60_000;
const WAITING_CHECK_MS = 60 * 60_000;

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
  buyers: sql<number>`(select count(*) from ${whisperAsks} where ${whisperAsks.secretId} = ${whisperSecrets.id} and ${whisperAsks.status} = 'told')`,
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
  "10": "Your wallet doesn't have enough money",
  "13": "Your wallet can't hold money yet",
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
    "2": "This secret isn't for sale",
    "5": "You already know this secret",
    "6": "You already paid for this secret",
    "7": "This waiting time isn't allowed",
  },
  tell: {
    "8": "This buyer isn't waiting any more",
    "9": "The time for this answer is over",
    "11": "This account doesn't know the secret",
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
  /** Answers that are on their way to Stellar, by secret and buyer. */
  private readonly answering = new Map<string, Promise<{ txHash: string }>>();

  constructor(
    private readonly db: Ink402Db,
    private readonly relayer: Relayer,
    private readonly push: PushSender,
    private readonly config: Pick<Config, "contractId" | "treasury">,
  ) {}

  get contractId(): string {
    return this.config.contractId;
  }

  /** What this wallet has to pay, in units of 0.0000001 USDC. Null is someone without a wallet. */
  async fees(wallet: string | null) {
    const [xlmPrice, owesOpening] = await Promise.all([
      xlmPriceUsd(),
      wallet === null || this.owesOpening(wallet),
    ]);
    const opening = owesOpening ? feeFor(NETWORK_COST.opening, xlmPrice) : 0n;
    return {
      helper: this.config.treasury,
      seal: String(feeFor(NETWORK_COST.seal, xlmPrice) + opening),
      ask: String(feeFor(NETWORK_COST.ask, xlmPrice) + opening),
      opening: String(opening),
    };
  }

  /** The server opens wallets while they are still empty, so their owners pay later. */
  private async owesOpening(wallet: string): Promise<boolean> {
    const [opened] = await this.db
      .select({ paid: wallets.openingPaid })
      .from(wallets)
      .where(eq(wallets.address, wallet));
    return opened?.paid === false;
  }

  /**
   * Try what someone signed, without sending it. Only for wallets that we opened, because their
   * code is known to be cheap, and only if the fee covers what the network takes.
   */
  private async preparePaid(
    who: string,
    request: PaidRequest,
    contractId: string,
    action: "seal" | "ask",
  ) {
    const [known] = await this.db
      .select({ address: wallets.address })
      .from(wallets)
      .where(eq(wallets.address, who));
    if (!known) throw new WhisperRequestError("There is no such account");
    const fees = await this.fees(who);
    if (request.helper !== fees.helper || request.fee < BigInt(fees[action])) {
      throw new WhisperRequestError("The price has changed. Reload the page and try again.");
    }
    // The opening part was spent when the wallet was made, so it can't pay for this too.
    const forThis = request.fee - BigInt(fees.opening);
    const maxFee = mostCoveredBy(forThis, await xlmPriceUsd());
    const target = { contractId, functionName: action, maxFee };
    const send = await this.relayer.prepareFor(who, request.entry, target).catch((err) => {
      throw explain(err, action);
    });
    return async () => {
      await send().catch((err) => {
        throw explain(err, action);
      });
      await this.db.update(wallets).set({ openingPaid: true }).where(eq(wallets.address, who));
    };
  }

  async list() {
    const secrets = await this.db
      .select(LISTED)
      .from(whisperSecrets)
      .where(and(eq(whisperSecrets.sealed, true), eq(whisperSecrets.withdrawn, false)))
      .orderBy(desc(whisperSecrets.createdAt))
      .limit(100);
    return { contractId: this.contractId, secrets };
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

  /** Buyers who wait for something that this wallet wrote or bought. The longest wait is first. */
  async waitingFor(wallet: string) {
    const bought = this.db
      .select({ id: whisperAsks.secretId })
      .from(whisperAsks)
      .where(and(eq(whisperAsks.buyer, wallet), eq(whisperAsks.status, "told")));
    return this.db
      .select({ id: whisperAsks.secretId, buyer: whisperAsks.buyer })
      .from(whisperAsks)
      .innerJoin(whisperSecrets, eq(whisperSecrets.id, whisperAsks.secretId))
      .where(
        and(
          eq(whisperAsks.status, "waiting"),
          or(eq(whisperSecrets.author, wallet), inArray(whisperAsks.secretId, bought)),
        ),
      )
      .orderBy(whisperAsks.createdAt)
      .limit(50);
  }

  async seal(
    body: { author: string; title: string; box: string; authorization: string },
    look: { design: string; seed: number } | null,
  ) {
    const { contractId } = this;
    const request = readSealRequest(body);
    const { id, price } = request;
    const { author, title, box } = body;
    const send = await this.preparePaid(author, request, contractId, "seal");
    // Save the text before the fee is paid. If the server stops in between, the check below
    // finds the secret on Stellar and publishes it.
    const added = await this.db
      .insert(whisperSecrets)
      .values({ id, contractId, title, author, price, box, ...look })
      .onConflictDoNothing()
      .returning();
    if (added.length === 0) throw new WhisperRequestError("This secret is already here");
    await send();
    await this.db.update(whisperSecrets).set({ sealed: true }).where(eq(whisperSecrets.id, id));
    return { id };
  }

  async ask(body: { buyer: string; authorization: string }) {
    const request = readAskRequest(body);
    const { id } = request;
    const { buyer } = body;
    const secret = await this.find(id);
    if (!secret?.sealed || secret.withdrawn) {
      throw new WhisperRequestError("This secret isn't for sale any more");
    }
    const send = await this.preparePaid(buyer, request, secret.contractId, "ask");
    // Save this before the money moves, so a stopped server still finds the buyer again. A new
    // try restarts the clock, or the check could drop it because of an old one that failed.
    const now = new Date();
    const values = { createdAt: now, checkAt: now.getTime() + SENDING_CHECK_MS };
    await this.db
      .insert(whisperAsks)
      .values({ secretId: id, buyer, status: "sending", ...values })
      .onConflictDoUpdate({
        target: [whisperAsks.secretId, whisperAsks.buyer],
        set: values,
        setWhere: eq(whisperAsks.status, "sending"),
      });
    await send();
    await this.startWaiting({ secretId: id, buyer }, secret);
    return { id };
  }

  /** Send an answer. The buyer's fee has covered it. A wrong answer is refused for free. */
  async answer(body: { id: string; buyer: string; teller: string; key: string; hint: string }) {
    const { id, buyer, teller, key, hint } = body;
    const [secret, asked] = await Promise.all([this.find(id), this.findAsk(id, buyer)]);
    if (!secret) throw new WhisperRequestError("There is no such secret");
    if (asked?.status !== "waiting") {
      throw new WhisperRequestError("This buyer isn't waiting any more");
    }
    const contract = new WhisperContract(secret.contractId);
    const operation = contract.tellOperation(id, buyer, teller, { key, hint });
    const ask = `${id}|${buyer}`;
    try {
      const until = (await contract.asked(id, buyer))?.until;
      if (until === undefined) throw new WhisperRequestError("This buyer isn't waiting any more");
      // Once it is on Stellar, the buyer can read it. So it must not arrive after the money went
      // back, and Stellar refuses it then.
      const send = await this.relayer.prepare(operation, { lastLedger: until });
      // Several people may answer at once. One is enough, and the others get the same result.
      let sending = this.answering.get(ask);
      if (!sending) {
        sending = send().finally(() => this.answering.delete(ask));
        this.answering.set(ask, sending);
      }
      const { txHash } = await sending;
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

  private async findAsk(secretId: string, buyer: string): Promise<AskRow | null> {
    const [row] = await this.db
      .select()
      .from(whisperAsks)
      .where(and(eq(whisperAsks.secretId, secretId), eq(whisperAsks.buyer, buyer)));
    return row ?? null;
  }

  /** The money is in the contract. Wake everyone who can answer. */
  private async startWaiting(ask: Pick<AskRow, "secretId" | "buyer">, secret: SecretRow) {
    // The check and the request can both get here. Only the first one wakes people. The row may be
    // gone if the payment took very long.
    const { secretId, buyer } = ask;
    const checkAt = Date.now() + WAITING_CHECK_MS;
    const isFirst = await this.db
      .insert(whisperAsks)
      .values({ secretId, buyer, status: "waiting", checkAt })
      .onConflictDoUpdate({
        target: [whisperAsks.secretId, whisperAsks.buyer],
        set: { status: "waiting", checkAt },
        setWhere: eq(whisperAsks.status, "sending"),
      })
      .returning({ buyer: whisperAsks.buyer });
    if (isFirst.length === 0) return;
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
    await this.checkAgainAt({ secretId: id, buyer }, ask.until, ledger);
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

  private async setStatus({ secretId, buyer }: Pick<AskRow, "secretId" | "buyer">, status: "told") {
    await this.db
      .update(whisperAsks)
      .set({ status })
      .where(and(eq(whisperAsks.secretId, secretId), eq(whisperAsks.buyer, buyer)));
  }

  /** Look again when the time is up, to return the money. */
  private async checkAgainAt(
    { secretId, buyer }: Pick<AskRow, "secretId" | "buyer">,
    until: number,
    ledger: number,
  ) {
    const left = Math.max(0, until + 2 - ledger) * SECONDS_PER_LEDGER * 1000;
    await this.db
      .update(whisperAsks)
      .set({ checkAt: Date.now() + Math.min(left, WAITING_CHECK_MS) })
      .where(and(eq(whisperAsks.secretId, secretId), eq(whisperAsks.buyer, buyer)));
  }

  /** Take a secret off the wall. People who paid for it keep it. */
  async withdraw(id: string): Promise<boolean> {
    const changed = await this.db
      .update(whisperSecrets)
      .set({ withdrawn: true })
      .where(eq(whisperSecrets.id, id))
      .returning({ id: whisperSecrets.id });
    return changed.length > 0;
  }

  /**
   * Compare open rows with Stellar, and return money that waited too long. Returns when to come
   * back, or null if nothing is open. Cloudflare allows few requests per run, so each takes a few.
   */
  async check(): Promise<number | null> {
    const isOpen = inArray(whisperAsks.status, ["sending", "waiting"]);
    const [secrets, asks] = await Promise.all([
      this.db
        .select()
        .from(whisperSecrets)
        .where(eq(whisperSecrets.sealed, false))
        .orderBy(sql`random()`)
        .limit(CHECKS_PER_RUN),
      this.db
        .select({ ask: whisperAsks, contractId: whisperSecrets.contractId })
        .from(whisperAsks)
        .innerJoin(whisperSecrets, eq(whisperSecrets.id, whisperAsks.secretId))
        .where(and(isOpen, lte(whisperAsks.checkAt, Date.now())))
        .orderBy(whisperAsks.checkAt)
        .limit(CHECKS_PER_RUN),
    ]);
    for (const secret of secrets) {
      await this.checkSecret(secret).catch((err) => logFailure("secret", secret.id, err));
    }
    for (const { ask, contractId } of asks) {
      await this.checkAsk(ask, contractId).catch((err) => logFailure("ask", ask.secretId, err));
    }
    const [next] = await this.db
      .select({ at: whisperAsks.checkAt })
      .from(whisperAsks)
      .where(isOpen)
      .orderBy(whisperAsks.checkAt)
      .limit(1);
    return secrets.length > 0 ? Date.now() : (next?.at ?? null);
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
    const { secretId, buyer } = row;
    const isRow = and(eq(whisperAsks.secretId, secretId), eq(whisperAsks.buyer, buyer));
    // If this fails, the others come first next time.
    await this.db
      .update(whisperAsks)
      .set({ checkAt: Date.now() + SENDING_CHECK_MS })
      .where(isRow);
    // The buyer may have tried again in the meantime. Then the row is about something newer.
    const isUnchanged = and(
      isRow,
      eq(whisperAsks.status, row.status),
      eq(whisperAsks.createdAt, row.createdAt),
    );
    const contract = new WhisperContract(contractId);
    const knower = await contract.knower(secretId, buyer);
    if (knower) {
      await this.setStatus(row, "told");
      await this.saveNumber(row, knower.number);
      return;
    }
    const [ledger, ask] = await Promise.all([
      contract.latestLedger(),
      contract.asked(secretId, buyer),
    ]);
    if (!ask) {
      if (isOld(row.createdAt)) await this.db.delete(whisperAsks).where(isUnchanged);
    } else if (ledger > ask.until) {
      await this.relayer.submitOperation(contract.refundOperation(secretId, buyer));
      await this.db.delete(whisperAsks).where(isUnchanged);
    } else if (row.status === "sending") {
      const secret = await this.find(secretId);
      if (secret) await this.startWaiting(row, secret);
    } else {
      await this.checkAgainAt(row, ask.until, ledger);
    }
  }
}

function isOld(createdAt: Date) {
  return Date.now() - createdAt.getTime() > GIVE_UP_AFTER_MS;
}

function logFailure(kind: string, id: string, err: unknown) {
  console.error(`[ink402] Could not check whisper ${kind} ${id}:`, err);
}
