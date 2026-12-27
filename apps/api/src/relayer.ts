import { createHash } from "node:crypto";
import { atomicUnitsToUsdc, usdcToAtomicUnits } from "@ink402/shared";
import { signersOf, WALLET_CODE_HASH, type WalletKeys } from "@ink402/whisper";
import {
  Account,
  Address,
  Asset,
  Contract,
  type FeeBumpTransaction,
  Keypair,
  Networks,
  nativeToScVal,
  Operation,
  rpc,
  SorobanDataBuilder,
  StrKey,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { type CallTarget, requireOwnCall } from "./authorization.js";

export const SOROBAN_RPC_URL = "https://soroban-testnet.stellar.org";

/**
 * Stellar takes one transaction per account at a time, and each needs about 5 seconds. So several
 * accounts take turns. `set-up.ts` creates them. They hold no money, the relayer pays for them.
 */
const LANES = 8;
/** How many transactions may wait for a free account before we turn new ones away. */
const MAX_WAITING = 40;

// All in stroops (10 million stroops = 1 XLM). The bid is the most we offer to get into a busy
// ledger. It counts twice, because the relayer pays for the other account's transaction. Stellar
// charges the going rate, which is usually far lower.
const FEE_BID = "50000";
const MAX_CALL_FEE = 1_000_000n;
const MAX_ACCOUNT_FEE = 5_000_000n;
const MAX_RENT_FEE = 300_000_000n;

const LEDGERS_PER_DAY = 17_280;
const KEEP_CODE_DAYS = 60;
const RENEW_CODE_BELOW_DAYS = 30;

const CONFIRM_FIRST_MS = 3_000;
const CONFIRM_EVERY_MS = 1_500;
const CONFIRM_FOR_MS = 30_000;

/** Every new wallet gets this much, in USDC that only works on testnet. */
const TEST_MONEY = "500.00";

interface Limits {
  /** In stroops. */
  maxFee?: bigint;
  /** Stellar refuses the transaction after this one. */
  lastLedger?: number;
}

interface Lane {
  keypair: Keypair;
  /** Knows the next number. Null if we aren't sure, and then we ask Stellar. */
  account: Account | null;
}

/** They come from the relayer's own key, so there is only one key to keep. */
export function laneKeys(relayer: Keypair): Keypair[] {
  return Array.from({ length: LANES }, (_, number) =>
    Keypair.fromRawEd25519Seed(
      createHash("sha256")
        .update(`ink402 lane v1|${number}|`)
        .update(relayer.rawSecretKey())
        .digest(),
    ),
  );
}

/** Issued by the relayer itself, so it can hand out test money. */
export const testUsdc = (relayer: Keypair) => new Asset("USDC", relayer.publicKey());

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The server's wallet on testnet. It pays the network fees, so that users don't need XLM. */
export class Relayer {
  private readonly rpc = new rpc.Server(SOROBAN_RPC_URL);
  private readonly usdcContractId: string;
  private readonly free: Lane[];
  private readonly waiting: Array<(lane: Lane) => void> = [];

  constructor(private readonly keypair: Keypair) {
    this.usdcContractId = testUsdc(keypair).contractId(Networks.TESTNET);
    this.free = laneKeys(keypair).map((lane) => ({ keypair: lane, account: null }));
  }

  private async withLane<T>(run: (lane: Lane) => Promise<T>): Promise<T> {
    let lane = this.free.shift();
    if (!lane) {
      if (this.waiting.length >= MAX_WAITING) {
        throw new Error("The server is busy. Please try again in a minute.");
      }
      lane = await new Promise<Lane>((resolve) => this.waiting.push(resolve));
    }
    try {
      return await run(lane);
    } finally {
      const next = this.waiting.shift();
      if (next) next(lane);
      else this.free.push(lane);
    }
  }

  /**
   * Send one contract call and pay for it, but never more than `maxFee` stroops. The relayer only
   * signs the call itself if it is the operation's source.
   */
  async submitOperation(operation: xdr.Operation, limits: Limits = {}) {
    return (await this.prepare(operation, limits))();
  }

  /** Try a call without sending it. Returns the function that sends it. */
  async prepare(operation: xdr.Operation, { maxFee = MAX_CALL_FEE, lastLedger }: Limits = {}) {
    // Try it before it takes up an account. So a call that would fail costs nothing, and a flood
    // of them doesn't hold up anyone else.
    const nobody = new Account(this.keypair.publicKey(), "0");
    const simulation = await this.rpc.simulateTransaction(build(nobody, operation));
    if (rpc.Api.isSimulationError(simulation)) throw new Error(simulation.error);
    if (rpc.Api.isSimulationRestore(simulation)) {
      throw new Error("Stellar has archived something that this call needs");
    }
    return () =>
      this.withLane((lane) =>
        this.sendFrom(lane, maxFee, (account) =>
          rpc.assembleTransaction(build(account, operation, lastLedger), simulation).build(),
        ),
      );
  }

  /** Pay the network fee for something a wallet agreed to. Only for the contract and call named. */
  async prepareFor(
    wallet: string,
    entry: xdr.SorobanAuthorizationEntry,
    { maxFee, ...target }: CallTarget & { maxFee: bigint },
  ) {
    const call = requireOwnCall(entry, wallet, target);
    return this.prepare(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(call),
        auth: [entry],
      }),
      // What someone signed can't raise our own limit. They may have signed a fee in play money.
      { maxFee: maxFee < MAX_CALL_FEE ? maxFee : MAX_CALL_FEE },
    );
  }

  private async sendFrom(
    lane: Lane,
    maxFee: bigint,
    prepare: (account: Account) => Transaction,
  ): Promise<{ txHash: string; returnValue: xdr.ScVal | undefined }> {
    const account = lane.account ?? (await this.rpc.getAccount(lane.keypair.publicKey()));
    lane.account = null;
    const inner = prepare(account);
    const transaction = TransactionBuilder.buildFeeBumpTransaction(
      this.keypair,
      FEE_BID,
      inner,
      Networks.TESTNET,
    );
    if (BigInt(transaction.fee) > maxFee) {
      throw new Error("This transaction costs more than the server is willing to pay");
    }
    inner.sign(lane.keypair);
    // Only our own calls name the relayer. What a user signed never gets its signature.
    if (inner.operations.some(({ source }) => source === this.keypair.publicKey())) {
      inner.sign(this.keypair);
    }
    const paid = TransactionBuilder.buildFeeBumpTransaction(
      this.keypair,
      FEE_BID,
      inner,
      Networks.TESTNET,
    );
    paid.sign(this.keypair);
    const result = await this.send(paid);
    lane.account = account;
    return result;
  }

  private async send(transaction: FeeBumpTransaction) {
    const sent = await this.rpc.sendTransaction(transaction);
    if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
      const reason = sent.errorResult?.toXDR("base64") ?? sent.status;
      throw new Error(`Stellar refused the transaction: ${reason}`);
    }
    const txHash = sent.hash;
    const deadline = Date.now() + CONFIRM_FOR_MS;
    await sleep(CONFIRM_FIRST_MS);
    while (Date.now() < deadline) {
      // A failed lookup says nothing about the transaction, so keep asking.
      const found = await this.rpc.getTransaction(txHash).catch(() => null);
      if (found?.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { txHash, returnValue: found.returnValue };
      }
      if (found?.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`The transaction failed on Stellar (hash=${txHash})`);
      }
      await sleep(CONFIRM_EVERY_MS);
    }
    throw new Error(`Timed out waiting for Stellar to confirm the transaction (hash=${txHash})`);
  }

  /** Create a wallet contract that these keys can sign for, and put test money in it. */
  async openWallet(keys: WalletKeys): Promise<string> {
    const relayer = this.keypair.publicKey();
    // The keys are part of the address, so nobody can take someone's address with other keys.
    const signers = signersOf(keys);
    const salt = createHash("sha256").update(signers.toXDR()).digest();
    const wallet = contractAddress(relayer, salt);
    // It may be there already, if an earlier try stopped halfway.
    if (!(await this.hasContract(wallet))) {
      await this.submitOperation(
        Operation.createCustomContract({
          source: relayer,
          address: Address.fromString(relayer),
          wasmHash: Buffer.from(WALLET_CODE_HASH, "hex"),
          salt,
          constructorArgs: [signers],
        }),
        { maxFee: MAX_ACCOUNT_FEE },
      );
    } else if (Number(await this.balance(wallet)) > 0) {
      return wallet;
    }
    await this.submitOperation(
      Operation.invokeContractFunction({
        source: relayer,
        contract: this.usdcContractId,
        function: "mint",
        args: [
          new Address(wallet).toScVal(),
          nativeToScVal(BigInt(usdcToAtomicUnits(TEST_MONEY)), { type: "i128" }),
        ],
      }),
      { maxFee: MAX_ACCOUNT_FEE },
    );
    return wallet;
  }

  private async hasContract(address: string): Promise<boolean> {
    const { entries } = await this.rpc.getLedgerEntries(new Contract(address).getFootprint());
    return entries.length > 0;
  }

  /** In USDC, such as "499.96". */
  async balance(address: string): Promise<string> {
    const operation = new Contract(this.usdcContractId).call(
      "balance",
      new Address(address).toScVal(),
    );
    const nobody = new Account(this.keypair.publicKey(), "0");
    const result = await this.rpc.simulateTransaction(build(nobody, operation));
    if (!rpc.Api.isSimulationSuccess(result) || !result.result) {
      throw new Error(`Couldn't read the balance of ${address}`);
    }
    return atomicUnitsToUsdc(BigInt(scValToNative(result.result.retval)));
  }

  /**
   * Pay Stellar to keep the code of our contracts. Without it nobody can use their wallet, buy or
   * sell. People pay for their own storage, but the code is shared, so that part is ours.
   */
  async keepCode(contractId: string) {
    const instances = [contractId, this.usdcContractId].map((id) =>
      new Contract(id).getFootprint(),
    );
    const { entries, latestLedger } = await this.rpc.getLedgerEntries(
      ...instances,
      codeKey(Buffer.from(WALLET_CODE_HASH, "hex")),
      codeKey(await this.codeHashOf(contractId)),
    );
    const isEndingSoon = ({ liveUntilLedgerSeq }: { liveUntilLedgerSeq?: number | undefined }) =>
      liveUntilLedgerSeq !== undefined &&
      liveUntilLedgerSeq - latestLedger < RENEW_CODE_BELOW_DAYS * LEDGERS_PER_DAY;
    const keys = entries.filter(isEndingSoon).map(({ key }) => key);
    if (keys.length === 0) return;
    const extend = (account: Account) =>
      new TransactionBuilder(account, { fee: "100", networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.extendFootprintTtl({ extendTo: KEEP_CODE_DAYS * LEDGERS_PER_DAY }))
        .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
        .setTimeout(90)
        .build();
    const nobody = new Account(this.keypair.publicKey(), "0");
    const simulation = await this.rpc.simulateTransaction(extend(nobody));
    if (rpc.Api.isSimulationError(simulation)) throw new Error(simulation.error);
    await this.withLane((lane) =>
      this.sendFrom(lane, MAX_RENT_FEE, (account) =>
        rpc.assembleTransaction(extend(account), simulation).build(),
      ),
    );
    console.log(`[ink402] Paid to keep ${keys.length} pieces of code for ${KEEP_CODE_DAYS} days`);
  }

  private async codeHashOf(contractId: string): Promise<Uint8Array> {
    const { val } = await this.rpc.getContractData(
      contractId,
      xdr.ScVal.scvLedgerKeyContractInstance(),
    );
    if (val.type === "contractData" && val.contractData.val.type === "scvContractInstance") {
      const { executable } = val.contractData.val.instance;
      if (executable.type === "contractExecutableWasm")
        return Buffer.from(String(executable.wasmHash), "hex");
    }
    throw new Error(`${contractId} has no code of its own`);
  }
}

function build(account: Account, operation: xdr.Operation, lastLedger?: number): Transaction {
  // The relayer's bid is added when it pays for this.
  const builder = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  });
  if (lastLedger !== undefined) builder.setLedgerbounds(0, lastLedger + 1);
  return builder.addOperation(operation).setTimeout(90).build();
}

/** Where Stellar puts a contract that this account creates. */
function contractAddress(creator: string, salt: Uint8Array): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: createHash("sha256").update(Networks.TESTNET).digest(),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(creator).toScAddress(),
          salt: Buffer.from(salt),
        }),
      ),
    }),
  );
  return StrKey.encodeContract(createHash("sha256").update(preimage.toXDR()).digest());
}

function codeKey(hash: Uint8Array): xdr.LedgerKey {
  return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(hash) }));
}
