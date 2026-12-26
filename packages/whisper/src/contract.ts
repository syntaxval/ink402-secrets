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
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import type { BuyerKeys, SealedSecret, WrappedKey } from "./lock.js";

/**
 * Stellar's own public server. It is fixed here because the ink402 server must not choose it:
 * whoever answers a buyer has to see for themselves that the money is there.
 */
export const PUBLIC_RPC_URL = "https://soroban-testnet.stellar.org";

/** A signature for the server to send stays valid for this many ledgers, about 5 minutes. */
const SIGNATURE_LIFETIME = 60;

/** What someone pays whoever sends their transaction and covers the network fee. */
export interface HelperFee {
  helper: string;
  /** In units of 0.0000001 USDC. */
  amount: bigint;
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
  paid: bigint;
  until: number;
}

export interface KnowerOnChain {
  number: number;
  heardFrom: number;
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

function payHelper(token: string, payer: string, { helper, amount }: HelperFee) {
  if (amount === 0n) return [];
  return [agreeTo(call(token, "transfer", [address(payer), address(helper), i128(amount)]))];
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

  token(): Promise<string> {
    return this.read("token", []);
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
      parcel: key && hint ? { key: bytesToHex(key), hint: bytesToHex(hint) } : null,
    };
  }

  /** The author's signed agreement to seal a secret and pay the helper. */
  async signSeal(
    author: string,
    sign: SignHash,
    sealed: SealedSecret,
    price: bigint,
    fee: HelperFee,
  ): Promise<string> {
    const token = await this.token();
    const seal = call(this.id, "seal", [
      bytes(sealed.id),
      address(author),
      i128(price),
      bytes(sealed.lock),
      bytes(sealed.textHash),
      address(fee.helper),
      i128(fee.amount),
    ]);
    return this.signFor(author, sign, agreeTo(seal, payHelper(token, author, fee)));
  }

  /** The buyer's signed agreement to pay the price into the contract. */
  async signAsk(
    buyer: string,
    sign: SignHash,
    ask: { id: string; price: bigint; keys: BuyerKeys; wait: number; fee: HelperFee },
  ): Promise<string> {
    const token = await this.token();
    const root = call(this.id, "ask", [
      bytes(ask.id),
      address(buyer),
      bytes(ask.keys.checkKey),
      bytes(ask.keys.wrapKey),
      u32(ask.wait),
      address(ask.fee.helper),
      i128(ask.fee.amount),
    ]);
    const pay = call(token, "transfer", [address(buyer), address(this.id), i128(ask.price)]);
    return this.signFor(
      buyer,
      sign,
      agreeTo(root, [agreeTo(pay), ...payHelper(token, buyer, ask.fee)]),
    );
  }

  refundOperation(id: string, buyer: string): xdr.Operation {
    return new Contract(this.id).call("refund", bytes(id), address(buyer));
  }

  /** Hand a wrapped key to a buyer. Nobody has to sign it, only pay the network fee. */
  tellOperation(id: string, buyer: string, teller: string, parcel: WrappedKey): xdr.Operation {
    const parcelMap = xdr.ScVal.scvMap(
      (["hint", "key"] as const).map(
        (name) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(name), val: bytes(parcel[name]) }),
      ),
    );
    return new Contract(this.id).call(
      "tell",
      bytes(id),
      address(buyer),
      address(teller),
      parcelMap,
    );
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

  // biome-ignore lint/suspicious/noExplicitAny: the SDK returns contract values untyped.
  private async read(functionName: string, args: xdr.ScVal[]): Promise<any> {
    const nobody = new Account(Keypair.random().publicKey(), "0");
    const tx = new TransactionBuilder(nobody, { fee: "100", networkPassphrase: this.network })
      .addOperation(new Contract(this.id).call(functionName, ...args))
      .setTimeout(60)
      .build();
    const result = await this.server.simulateTransaction(tx);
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
