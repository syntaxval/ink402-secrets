import { Keypair } from "@stellar/stellar-sdk";
import { type SignHash, WhisperContract } from "./contract.js";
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

interface Memory {
  /** The key that answers buyers. It can't spend from the wallet. */
  voice: string;
  known: Record<string, Known>;
  bought: Record<string, Bought>;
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

  get voice(): string {
    return Keypair.fromSecret(this.memory().voice).publicKey();
  }

  async list(): Promise<{ contractId: string | null; secrets: ListedSecret[] }> {
    return this.api("GET", "/api/whisper/secrets");
  }

  async seal(title: string, text: string, price: bigint): Promise<string> {
    const { contractId } = await this.list();
    if (!contractId) throw new Error("The whisper contract isn't deployed yet");
    const sealed = await sealText(text);
    const authorization = await new WhisperContract(contractId).signSeal(
      this.wallet.address,
      this.wallet.sign,
      sealed,
      price,
      this.voice,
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
  async buy(listed: ListedSecret, waitLedgers: number): Promise<void> {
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
      voice: this.voice,
      wait: waitLedgers,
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
  async answerWaiting(): Promise<Array<WaitingBuyer & { txHash?: string; error?: string }>> {
    const memory = this.memory();
    if (Object.keys(memory.known).length === 0) return [];
    const { waiting } = await this.api<{ waiting: WaitingBuyer[] }>("GET", "/api/whisper/waiting");
    const results = [];
    for (const { id, buyer } of waiting) {
      if (!memory.known[id] || buyer === this.wallet.address) continue;
      try {
        results.push({ id, buyer, txHash: (await this.answer(id, buyer)).txHash });
      } catch (err) {
        results.push({ id, buyer, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return results;
  }

  /** The server only tells us who is waiting. This checks on Stellar that they really paid. */
  async answer(id: string, buyer: string): Promise<{ txHash: string; fee: bigint }> {
    const memory = this.memory();
    const known = memory.known[id];
    if (!known) throw new Error("This device doesn't have the key");
    const contract = new WhisperContract(known.contractId);
    const voice = Keypair.fromSecret(memory.voice);
    const [me, ask, ledger] = await Promise.all([
      contract.knower(id, this.wallet.address),
      contract.asked(id, buyer),
      contract.latestLedger(),
    ]);
    // The contract would refuse the answer, but only after the buyer could read it.
    if (me?.voice !== voice.publicKey())
      throw new Error("This device can't answer for this wallet");
    if (!ask) throw new Error("This buyer hasn't paid");
    if (ask.until - ledger < MIN_LEDGERS_TO_ANSWER) throw new Error("There's too little time left");
    const parcel = wrapFor(known.key, ask);
    return contract.tell(voice, id, buyer, this.wallet.address, parcel);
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
    const fresh: Memory = { voice: Keypair.random().secret(), known: {}, bought: {} };
    this.storage.setItem(this.storageKey, JSON.stringify(fresh));
    return fresh;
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
