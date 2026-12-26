import { bytesToHex, hexToBytes } from "@ink402/signers";
import {
  Account,
  Address,
  authorizeEntry,
  Contract,
  Keypair,
  Networks,
  nativeToScVal,
  rpc,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { BuyerKeys, SealedSecret, WrappedKey } from "./lock.js";

/**
 * Stellar's own public server. It is fixed here because the ink402 server must not choose it:
 * whoever answers a buyer has to see for themselves that the money is there.
 */
export const PUBLIC_RPC_URL = "https://soroban-testnet.stellar.org";

/** The most a teller pays to answer, in stroops. The usual fee is about a tenth of this. */
const MAX_TELL_FEE = 1_000_000n;
const FEE_BID = "100000";

/** A signature for the server to send stays valid for this many ledgers, about 5 minutes. */
const SIGNATURE_LIFETIME = 60;

export interface Terms {
  token: string;
  treasury: string;
  postingFee: bigint;
}

export interface SecretOnChain {
  author: string;
  price: bigint;
  lock: string;
  textHash: string;
  knownBy: number;
}

export interface AskOnChain {
  checkKey: string;
  wrapKey: string;
  voice: string;
  paid: bigint;
  until: number;
}

export interface KnowerOnChain {
  number: number;
  heardFrom: number;
  voice: string;
  parcel: WrappedKey | null;
}

/** Signs the hash of what the wallet agrees to, in the form that wallet's contract expects. */
export type SignHash = (hashHex: string) => Promise<xdr.ScVal>;

const bytes = (hex: string) => nativeToScVal(Buffer.from(hexToBytes(hex)), { type: "bytes" });
const address = (value: string) => new Address(value).toScVal();
const i128 = (value: bigint) => nativeToScVal(value, { type: "i128" });
const u32 = (value: number) => nativeToScVal(value, { type: "u32" });

function call(contractId: string, functionName: string, args: xdr.ScVal[]) {
  return new xdr.InvokeContractArgs({
    contractAddress: new Address(contractId).toScAddress(),
    functionName,
    args,
  });
}

function agreeTo(callArgs: xdr.InvokeContractArgs, inside: xdr.SorobanAuthorizedInvocation[] = []) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(callArgs),
    subInvocations: inside,
  });
}

/** Reads the whisper contract, and builds and signs the calls to it. */
export class WhisperContract {
  readonly server: rpc.Server;

  constructor(
    readonly id: string,
    rpcUrl = PUBLIC_RPC_URL,
    readonly network: string = Networks.TESTNET,
  ) {
    this.server = new rpc.Server(rpcUrl);
  }

  async latestLedger(): Promise<number> {
    return (await this.server.getLatestLedger()).sequence;
  }

  async terms(): Promise<Terms> {
    const value = await this.read("terms", []);
    return { token: value.token, treasury: value.treasury, postingFee: value.posting_fee };
  }

  async secret(id: string): Promise<SecretOnChain | null> {
    const value = await this.read("secret", [bytes(id)]);
    return (
      value && {
        author: value.author,
        price: value.price,
        lock: bytesToHex(value.lock),
        textHash: bytesToHex(value.text_hash),
        knownBy: value.known_by,
      }
    );
  }

  async asked(id: string, buyer: string): Promise<AskOnChain | null> {
    const value = await this.read("asked", [bytes(id), address(buyer)]);
    return (
      value && {
        checkKey: bytesToHex(value.check_key),
        wrapKey: bytesToHex(value.wrap_key),
        voice: value.voice,
        paid: value.paid,
        until: value.until,
      }
    );
  }

  async knower(id: string, who: string): Promise<KnowerOnChain | null> {
    const value = await this.read("knower", [bytes(id), address(who)]);
    if (!value) return null;
    const [key, hint] = value.parcel as Uint8Array[];
    return {
      number: value.number,
      heardFrom: value.heard_from,
      voice: value.voice,
      parcel: key && hint ? { key: bytesToHex(key), hint: bytesToHex(hint) } : null,
    };
  }

  /** The author's signed agreement to seal a secret and pay the posting fee. */
  async signSeal(
    author: string,
    sign: SignHash,
    sealed: SealedSecret,
    price: bigint,
    voice: string,
  ): Promise<string> {
    const terms = await this.terms();
    const seal = call(this.id, "seal", [
      bytes(sealed.id),
      address(author),
      i128(price),
      bytes(sealed.lock),
      bytes(sealed.textHash),
      address(voice),
    ]);
    const fee = call(terms.token, "transfer", [
      address(author),
      address(terms.treasury),
      i128(terms.postingFee),
    ]);
    return this.signFor(author, sign, agreeTo(seal, terms.postingFee > 0n ? [agreeTo(fee)] : []));
  }

  /** The buyer's signed agreement to pay the price into the contract. */
  async signAsk(
    buyer: string,
    sign: SignHash,
    ask: { id: string; price: bigint; keys: BuyerKeys; voice: string; wait: number },
  ): Promise<string> {
    const { token } = await this.terms();
    const root = call(this.id, "ask", [
      bytes(ask.id),
      address(buyer),
      bytes(ask.keys.checkKey),
      bytes(ask.keys.wrapKey),
      address(ask.voice),
      u32(ask.wait),
    ]);
    const pay = call(token, "transfer", [address(buyer), address(this.id), i128(ask.price)]);
    return this.signFor(buyer, sign, agreeTo(root, [agreeTo(pay)]));
  }

  refundOperation(id: string, buyer: string): xdr.Operation {
    return new Contract(this.id).call("refund", bytes(id), address(buyer));
  }

  /**
   * Hand a wrapped key to a buyer. The teller's voice signs and pays the network fee. This goes
   * straight to Stellar, because the ink402 server could read the key and drop the transaction.
   */
  async tell(voice: Keypair, id: string, buyer: string, teller: string, parcel: WrappedKey) {
    const account = await this.server.getAccount(voice.publicKey());
    const parcelMap = xdr.ScVal.scvMap(
      (["hint", "key"] as const).map(
        (name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: bytes(parcel[name]) }),
      ),
    );
    const tx = this.build(
      account,
      new Contract(this.id).call("tell", bytes(id), address(buyer), address(teller), parcelMap),
    );
    const prepared = await this.server.prepareTransaction(tx);
    if (BigInt(prepared.fee) > MAX_TELL_FEE) throw new Error("Answering costs too much right now");
    prepared.sign(voice);
    const sent = await this.server.sendTransaction(prepared);
    if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
      throw new Error(`Stellar refused the answer (${sent.status})`);
    }
    const result = await this.server.pollTransaction(sent.hash, { attempts: 40 });
    if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`The answer didn't arrive (${result.status}, ${sent.hash})`);
    }
    return { txHash: sent.hash, fee: BigInt(result.resultXdr.feeCharged) };
  }

  private async signFor(
    who: string,
    sign: SignHash,
    rootInvocation: xdr.SorobanAuthorizedInvocation,
  ): Promise<string> {
    const nonce = new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigInt64(0);
    const entry = new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(who).toScAddress(),
          nonce,
          signatureExpirationLedger: 0,
          signature: xdr.ScVal.scvVoid(),
        }),
      ),
      rootInvocation,
    });
    const signed = await authorizeEntry(
      entry,
      async (_preimage, hash) => ({ signatureScVal: await sign(bytesToHex(hash)) }),
      (await this.latestLedger()) + SIGNATURE_LIFETIME,
      this.network,
    );
    return signed.toXDR("base64");
  }

  private build(account: Account, operation: xdr.Operation): Transaction {
    return new TransactionBuilder(account, { fee: FEE_BID, networkPassphrase: this.network })
      .addOperation(operation)
      .setTimeout(60)
      .build();
  }

  // biome-ignore lint/suspicious/noExplicitAny: the SDK returns contract values untyped.
  private async read(functionName: string, args: xdr.ScVal[]): Promise<any> {
    const nobody = new Account(Keypair.random().publicKey(), "0");
    const result = await this.server.simulateTransaction(
      this.build(nobody, new Contract(this.id).call(functionName, ...args)),
    );
    if (!rpc.Api.isSimulationSuccess(result) || !result.result) {
      throw new Error(`Couldn't read the contract: ${"error" in result ? result.error : "empty"}`);
    }
    return scValToNative(result.result.retval) ?? null;
  }
}

/** Sign with a plain Stellar key instead of a passkey, for scripts and AI agents. */
export function signWithKeypair(keypair: Keypair): SignHash {
  return async (hashHex) => {
    const field = (name: string, value: Uint8Array) =>
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: bytes(bytesToHex(value)) });
    return xdr.ScVal.scvVec([
      xdr.ScVal.scvMap([
        field("public_key", keypair.rawPublicKey()),
        field("signature", keypair.sign(Buffer.from(hexToBytes(hashHex)))),
      ]),
    ]);
  };
}
