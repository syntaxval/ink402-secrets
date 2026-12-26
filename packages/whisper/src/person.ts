import { type HelperFee, type SignHash, WhisperContract } from "./contract.js";
import {
  type BuyerKeys,
  createBuyerKeys,
  openText,
  sealText,
  sha256,
  unwrap,
  wrapFor,
} from "./lock.js";

/** An answer needs time to reach Stellar. If it's too late, the buyer reads it and pays nothing. */
export const MIN_LEDGERS_TO_ANSWER = 24;

export interface Wallet {
  address: string;
  sign: SignHash;
}

/** `localStorage` in a browser. */
export interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ListedSecret {
  id: string;
  contractId: string;
  title: string;
  author: string;
  /** In units of 0.0000001 USDC. */
  price: string;
}

/** What the server asks for sending a transaction, in units of 0.0000001 USDC. */
export interface Fees {
  helper: string;
  seal: string;
  ask: string;
  /** Already part of both. It covers the opening of this wallet, and is 0 once that is paid. */
  opening: string;
}

export interface WaitingBuyer {
  id: string;
  buyer: string;
}

interface Known {
  id: string;
  contractId: string;
  title: string;
  key: string;
  box: string;
}

interface Bought {
  id: string;
  contractId: string;
  title: string;
  lock: string;
  box: string;
  keys: BuyerKeys;
}

/** An answer the server took but that wasn't on Stellar yet when we last looked. */
interface Handed extends WaitingBuyer {
  contractId: string;
  until: number;
}

interface Memory {
  known: Record<string, Known>;
  bought: Record<string, Bought>;
  handed: Handed | null;
}

export type Progress =
  | { state: "new" }
  | { state: "waiting"; until: number }
  | { state: "overdue" }
  | { state: "elsewhere" }
  | { state: "known"; number: number; heardFrom: number };

/**
 * One person on one device. It keeps the keys, and decides when it is safe to answer a buyer.
 * The web page and the test script both use it.
 */
export class Person {
  constructor(
    readonly wallet: Wallet,
    private readonly storage: Storage,
    private readonly apiUrl = "",
  ) {}

  async list(): Promise<{ contractId: string | null; secrets: ListedSecret[] }> {
    return this.api("GET", "/api/whisper/secrets");
  }

  async fees(): Promise<Fees> {
    return this.api("GET", `/api/whisper/fees/${this.wallet.address}`);
  }

  /** `fees` must be what the person saw, because that is what they agree to. */
  async seal(title: string, text: string, price: bigint, fees: Fees): Promise<string> {
    const { contractId } = await this.list();
    if (!contractId) throw new Error("The whisper contract isn't deployed yet");
    const sealed = await sealText(text);
    const authorization = await new WhisperContract(contractId).signSeal(
      this.wallet.address,
      this.wallet.sign,
      sealed,
      price,
      feeFor(fees, "seal"),
    );
    // Save the key first. If this page closes now, nobody else has it.
    const { id, key, box } = sealed;
    this.remember((memory) => {
      memory.known[id] = { id, contractId, title, key, box };
    });
    await this.api("POST", "/api/whisper/secrets", {
      author: this.wallet.address,
      title,
      box,
      authorization,
    });
    return id;
  }

  /** Pay for a secret. The money waits in the contract until someone passes the key on. */
  async buy(listed: ListedSecret, waitLedgers: number, fees: Fees): Promise<void> {
    const { id, contractId, title } = listed;
    const contract = new WhisperContract(contractId);
    const [secret, { box }, progress] = await Promise.all([
      contract.secret(id),
      this.api<{ box: string }>("GET", `/api/whisper/secrets/${id}`),
      this.progress(id, contractId),
    ]);
    if (progress.state !== "new") throw new Error("You already paid for this secret");
    if (!secret) throw new Error("This secret isn't on Stellar");
    // The server says both of these, so compare them with Stellar before paying.
    if (secret.price !== BigInt(listed.price)) throw new Error("The price shown is wrong");
    if ((await sha256(box)) !== secret.textHash) throw new Error("The scrambled text was changed");

    // Save the private number before any money moves. Without it, the answer can't be opened.
    // Keep an earlier one, because an earlier try may still arrive.
    const keys = this.memory().bought[id]?.keys ?? createBuyerKeys();
    this.remember((memory) => {
      memory.bought[id] = { id, contractId, title, lock: secret.lock, box, keys };
    });
    const authorization = await contract.signAsk(this.wallet.address, this.wallet.sign, {
      id,
      price: secret.price,
      keys,
      wait: waitLedgers,
      fee: feeFor(fees, "ask"),
    });
    await this.api("POST", "/api/whisper/asks", { buyer: this.wallet.address, authorization });
  }

  /** Where this wallet stands with a secret. Reads Stellar, not the server. */
  async progress(id: string, contractId: string): Promise<Progress> {
    const contract = new WhisperContract(contractId);
    const [knower, ask, ledger] = await Promise.all([
      contract.knower(id, this.wallet.address),
      contract.asked(id, this.wallet.address),
      contract.latestLedger(),
    ]);
    if (knower) {
      if (!this.memory().known[id] && !this.openParcel(id, contractId, knower.parcel)) {
        return { state: "elsewhere" };
      }
      return { state: "known", number: knower.number, heardFrom: knower.heardFrom };
    }
    if (!ask) return { state: "new" };
    return ledger > ask.until ? { state: "overdue" } : { state: "waiting", until: ask.until };
  }

  async read(id: string): Promise<string> {
    const known = this.memory().known[id];
    if (!known) throw new Error("This device doesn't have the key");
    return openText(id, known.key, known.box);
  }

  /** Answer everyone who is waiting for a secret this device knows. */
  async answerWaiting(): Promise<Array<WaitingBuyer & { error?: string }>> {
    const { known, handed } = this.memory();
    if (Object.keys(known).length === 0) return [];
    const { waiting } = await this.api<{ waiting: WaitingBuyer[] }>("GET", "/api/whisper/waiting");
    const mine = waiting.filter(({ id, buyer }) => known[id] && buyer !== this.wallet.address);
    // An answer that is still on its way comes first, because it holds up the others.
    const isHanded = (one: WaitingBuyer) => one.id === handed?.id && one.buyer === handed.buyer;
    mine.sort((a, b) => Number(isHanded(b)) - Number(isHanded(a)));
    const results = [];
    for (const { id, buyer } of mine) {
      const error = await this.answer(id, buyer).then(
        () => undefined,
        (err: unknown) => (err instanceof Error ? err.message : String(err)),
      );
      results.push({ id, buyer, ...(error ? { error } : {}) });
    }
    return results;
  }

  /** The server only tells us who is waiting. This checks on Stellar that they really paid. */
  async answer(id: string, buyer: string): Promise<void> {
    const known = this.memory().known[id];
    if (!known) throw new Error("This device doesn't have the key");
    const { contractId } = known;
    const contract = new WhisperContract(contractId);
    const [handed, ask, ledger] = await Promise.all([
      this.undelivered(),
      contract.asked(id, buyer),
      contract.latestLedger(),
    ]);
    if (handed && (handed.id !== id || handed.buyer !== buyer || handed.until !== ask?.until)) {
      throw new Error("The server hasn't delivered the last answer");
    }
    if (!ask) throw new Error("This buyer hasn't paid");
    if (ask.until - ledger < MIN_LEDGERS_TO_ANSWER) throw new Error("There's too little time left");
    const { key, hint } = wrapFor(known.key, ask);
    // The server could keep the answer to itself, let the buyer read it and return the money. So
    // note this down first, and answer nobody else until this answer is on Stellar.
    this.remember((memory) => {
      memory.handed = { id, buyer, contractId, until: ask.until };
    });
    const teller = this.wallet.address;
    await this.api("POST", "/api/whisper/answers", { id, buyer, teller, key, hint });
    if (await this.undelivered()) throw new Error("The answer isn't on Stellar yet");
  }

  /** The last answer the server took, if Stellar doesn't have it. */
  async undelivered(): Promise<Handed | null> {
    const { handed } = this.memory();
    if (!handed) return null;
    const { id, buyer, contractId } = handed;
    if (!(await new WhisperContract(contractId).knower(id, buyer))) return handed;
    this.forgetUndelivered();
    return null;
  }

  /** Go on answering, for when the server was only down for a while. */
  forgetUndelivered() {
    this.remember((memory) => {
      memory.handed = null;
    });
  }

  private openParcel(
    id: string,
    contractId: string,
    parcel: { key: string; hint: string } | null,
  ): boolean {
    const bought = this.memory().bought[id];
    if (!parcel || !bought || bought.contractId !== contractId) return false;
    const { title, box, lock, keys } = bought;
    const key = unwrap(id, lock, parcel, keys.privateNumber);
    this.remember((memory) => {
      memory.known[id] = { id, contractId, title, key, box };
      delete memory.bought[id];
    });
    return true;
  }

  private get storageKey() {
    return `ink402_whisper_${this.wallet.address}`;
  }

  private memory(): Memory {
    const saved = this.storage.getItem(this.storageKey);
    if (saved) return JSON.parse(saved) as Memory;
    return { known: {}, bought: {}, handed: null };
  }

  private remember(change: (memory: Memory) => void) {
    const memory = this.memory();
    change(memory);
    this.storage.setItem(this.storageKey, JSON.stringify(memory));
  }

  private async api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const response = await fetch(this.apiUrl + path, {
      method,
      ...(body
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
        : {}),
    });
    const json = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok)
      throw new Error(json.error ?? `The server didn't answer (${response.status})`);
    return json;
  }
}

function feeFor(fees: Fees, action: "seal" | "ask"): HelperFee {
  return { helper: fees.helper, amount: BigInt(fees[action]) };
}
