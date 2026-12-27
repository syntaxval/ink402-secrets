import { type HelperFee, type SignHash, WhisperContract } from "./contract.js";
import {
  authorKey,
  buyerKeys,
  openText,
  sealText,
  sha256,
  unwrap,
  type WrappedKey,
  wrapFor,
} from "./lock.js";

/** An answer needs time to reach Stellar. If it's too late, the buyer reads it and pays nothing. */
export const MIN_LEDGERS_TO_ANSWER = 24;

export interface Wallet {
  address: string;
  sign: SignHash;
  /** 32 bytes in hex. Every key for every secret comes from it. In the app it comes from the 12 words. */
  master: string;
}

/** Shared by the page and the code that runs while the page is closed. */
export interface Storage {
  read(key: string): Promise<string | null>;
  /** Read and write in one step, so that two changes at once can't undo each other. */
  change(key: string, change: (value: string | null) => string): Promise<void>;
}

/** How a note looks. Both are null for secrets from before there were notes. */
export interface Look {
  design: string | null;
  seed: number | null;
}

export interface ListedSecret extends Look {
  id: string;
  contractId: string;
  title: string;
  author: string;
  /** In units of 0.0000001 USDC. */
  price: string;
  /** How many people bought it and have the key. */
  buyers: number;
}

/** A secret this wallet wrote or paid for, as the server tells it. */
export interface OwnSecret extends ListedSecret {
  status: "wrote" | "waiting" | "told";
  /** This wallet's place among the people who know it. The author has 0. */
  number: number | null;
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

/** Someone who paid for a secret, as the server tells it. */
export interface Ask extends WaitingBuyer {
  contractId: string;
}

/** Saved to be quick. If it is lost, `recall` works it out again. */
interface Known {
  id: string;
  contractId: string;
  key: string;
  box: string;
}

/** An answer the server took but that wasn't on Stellar yet when we last looked. */
interface Handed extends Ask {
  until: number;
}

interface Memory {
  known: Record<string, Known>;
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
    /** The only contract that may get money. Without it, the server names one. */
    private readonly trustedContract: string | null = null,
  ) {}

  async list(): Promise<{ contractId: string | null; secrets: ListedSecret[] }> {
    return this.api("GET", "/api/whisper/secrets");
  }

  /** Everything this wallet wrote or paid for. */
  async own(): Promise<OwnSecret[]> {
    const { secrets } = await this.api<{ secrets: OwnSecret[] }>(
      "GET",
      `/api/whisper/own/${this.wallet.address}`,
    );
    return secrets;
  }

  async fees(): Promise<Fees> {
    return this.api("GET", `/api/whisper/fees/${this.wallet.address}`);
  }

  /** `fees` must be what the person saw, because that is what they agree to. */
  async seal(
    title: string,
    text: string,
    price: bigint,
    fees: Fees,
    look?: { design: string; seed: number },
  ): Promise<string> {
    const contractId = this.trustedContract ?? (await this.list()).contractId;
    if (!contractId) throw new Error("Selling isn't set up yet");
    const sealed = await sealText(text, this.wallet.master, contractId);
    const authorization = await new WhisperContract(contractId).signSeal(
      this.wallet.address,
      this.wallet.sign,
      sealed,
      price,
      feeFor(fees, "seal"),
    );
    const { id, key, box } = sealed;
    await this.remember((memory) => {
      memory.known[id] = { id, contractId, key, box };
    });
    await this.api("POST", "/api/whisper/secrets", {
      author: this.wallet.address,
      title,
      box,
      authorization,
      ...look,
    });
    return id;
  }

  /** Pay for a secret. The money waits in the contract until someone passes the key on. */
  async buy(listed: ListedSecret, waitLedgers: number, fees: Fees): Promise<void> {
    const { id, contractId } = listed;
    if (this.trustedContract && contractId !== this.trustedContract) {
      throw new Error("This secret isn't sold by the contract that this page trusts");
    }
    const contract = new WhisperContract(contractId);
    // The server says the price and sends the text, so compare them with Stellar before paying.
    const [secret, progress] = await Promise.all([
      this.look(id, contractId),
      this.progress(id, contractId),
    ]);
    if (progress.state !== "new") throw new Error("You already paid for this secret");
    if (secret.price !== BigInt(listed.price)) throw new Error("The price shown is wrong");
    const authorization = await contract.signAsk(this.wallet.address, this.wallet.sign, {
      id,
      price: secret.price,
      keys: await buyerKeys(this.wallet.master, contractId, id),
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
      if (!(await this.memory()).known[id] && !(await this.recall(id, contractId, knower.parcel))) {
        return { state: "elsewhere" };
      }
      return { state: "known", number: knower.number, heardFrom: knower.heardFrom };
    }
    if (!ask) return { state: "new" };
    return ledger > ask.until ? { state: "overdue" } : { state: "waiting", until: ask.until };
  }

  async read(id: string): Promise<string> {
    const known = (await this.memory()).known[id];
    if (!known) throw new Error("This device doesn't have the key");
    return openText(id, known.key, known.box);
  }

  /** Opens a secret for whoever gets it. For reports, because the operator can't open anything. */
  async keyOf(id: string): Promise<string | null> {
    return (await this.memory()).known[id]?.key ?? null;
  }

  /** Answer everyone who is waiting for a secret this device knows. */
  async answerWaiting(): Promise<Array<WaitingBuyer & { error?: string }>> {
    const { known, handed } = await this.memory();
    if (Object.keys(known).length === 0) return [];
    const { waiting } = await this.api<{ waiting: WaitingBuyer[] }>(
      "GET",
      `/api/whisper/waiting/${this.wallet.address}`,
    );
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
    const known = (await this.memory()).known[id];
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
    await this.remember((memory) => {
      memory.handed = { id, buyer, contractId, until: ask.until };
    });
    const teller = this.wallet.address;
    await this.api("POST", "/api/whisper/answers", { id, buyer, teller, key, hint });
    if (await this.undelivered()) throw new Error("The last answer hasn't arrived yet");
  }

  /** Answer one buyer without having looked at the secret before. False if someone else did. */
  async answerFor({ id, buyer, contractId }: Ask): Promise<boolean> {
    if (await new WhisperContract(contractId).knower(id, buyer)) return false;
    const { state } = await this.progress(id, contractId);
    if (state !== "known") throw new Error("This wallet doesn't know the secret");
    await this.answer(id, buyer);
    return true;
  }

  /** The last answer the server took, if Stellar doesn't have it. */
  async undelivered(): Promise<Handed | null> {
    const { handed } = await this.memory();
    if (!handed) return null;
    const { id, buyer, contractId } = handed;
    if (!(await new WhisperContract(contractId).knower(id, buyer))) return handed;
    await this.forgetUndelivered();
    return null;
  }

  /** Go on answering, for when the server was only down for a while. */
  async forgetUndelivered() {
    await this.remember((memory) => {
      memory.handed = null;
    });
  }

  /** A secret and its scrambled text, checked against Stellar. */
  private async look(id: string, contractId: string) {
    const [secret, { box }] = await Promise.all([
      new WhisperContract(contractId).secret(id),
      this.api<{ box: string }>("GET", `/api/whisper/secrets/${id}`),
    ]);
    if (!secret) throw new Error("This secret isn't for sale");
    if ((await sha256(box)) !== secret.textHash) throw new Error("The scrambled text was changed");
    return { ...secret, box };
  }

  /** Work out the key again. An author has no parcel. False if it takes other words than these. */
  private async recall(
    id: string,
    contractId: string,
    parcel: WrappedKey | null,
  ): Promise<boolean> {
    const { lock, box } = await this.look(id, contractId);
    const { master } = this.wallet;
    let key: string;
    try {
      key = parcel
        ? unwrap(id, lock, parcel, (await buyerKeys(master, contractId, id)).privateNumber)
        : await authorKey(master, contractId, id, lock);
    } catch {
      return false;
    }
    await this.remember((memory) => {
      memory.known[id] = { id, contractId, key, box };
    });
    return true;
  }

  /** Where this person's keys are saved. */
  get storageKey() {
    return `ink402_whisper_${this.wallet.address}`;
  }

  private async memory(): Promise<Memory> {
    return readMemory(await this.storage.read(this.storageKey));
  }

  private async remember(change: (memory: Memory) => void) {
    await this.storage.change(this.storageKey, (saved) => {
      const memory = readMemory(saved);
      change(memory);
      return JSON.stringify(memory);
    });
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

function readMemory(saved: string | null): Memory {
  return saved ? (JSON.parse(saved) as Memory) : { known: {}, handed: null };
}

function feeFor(fees: Fees, action: "seal" | "ask"): HelperFee {
  return { helper: fees.helper, amount: BigInt(fees[action]) };
}
