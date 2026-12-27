import { createHash } from "node:crypto";
import { atomicUnitsToUsdc, usdcToAtomicUnits } from "@ink402/shared";
import { signersOf, WALLET_CODE_HASH, type WalletKeys } from "@ink402/whisper";
import {
  Account,
  Address,
  Asset,
  Contract,
  Horizon,
  Keypair,
  Networks,
  NotFoundError,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { type CallTarget, requireOwnCall } from "./authorization.js";
import type { Store } from "./store.js";

const HORIZON_URL = process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org";
const SOROBAN_RPC_URL =
  process.env.STELLAR_SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
const FRIENDBOT_URL = "https://friendbot.stellar.org";
const RELAYER_ROLE = "relayer";

// All in stroops (10 million stroops = 1 XLM). The bid is the most we offer per operation to get
// into a busy ledger. Stellar charges the going rate, which is usually far lower.
const FEE_BID = "100000";
const MAX_CALL_FEE = 1_000_000n;
const MAX_ACCOUNT_FEE = 5_000_000n;

/** How many relayer transactions may wait for their turn before we turn new ones away. */
const MAX_RELAYER_QUEUE = 20;

/** Every new wallet gets this much, in USDC that only works on testnet. */
const TEST_MONEY = "500.00";

interface Setup {
  keypair: Keypair;
  /** Issued by the relayer itself, so it can hand out test money. */
  testUsdc: Asset;
  usdcContractId: string;
}

/** The server's wallet on testnet. It pays the network fees, so that users don't need XLM. */
export class Relayer {
  private readonly horizon = new Horizon.Server(HORIZON_URL);
  private readonly sorobanRpc = new rpc.Server(SOROBAN_RPC_URL);
  private setup: Promise<Setup> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private queueLength = 0;

  constructor(private readonly store: Store) {}

  /** Load the relayer's wallet. The first time, this creates and funds it. */
  ready(): Promise<Setup> {
    this.setup ??= this.load().catch((err) => {
      this.setup = null;
      throw err;
    });
    return this.setup;
  }

  private async load(): Promise<Setup> {
    const saved = await this.store.getSystemAccount(RELAYER_ROLE);
    const keypair =
      saved && (await this.exists(saved.publicKey))
        ? Keypair.fromSecret(saved.secretKey)
        : await this.create();
    const testUsdc = new Asset("USDC", keypair.publicKey());
    return {
      keypair,
      testUsdc,
      usdcContractId: testUsdc.contractId(Networks.TESTNET),
    };
  }

  private async create(): Promise<Keypair> {
    const secret = process.env.STELLAR_RELAYER_SECRET;
    const keypair = secret ? Keypair.fromSecret(secret) : Keypair.random();
    const publicKey = keypair.publicKey();
    if (!(await this.exists(publicKey))) {
      console.log(`[ink402] Asking Stellar's test faucet to fund the relayer ${publicKey}`);
      const response = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`);
      if (!response.ok) {
        throw new Error(`The faucet said no (${response.status}): ${await response.text()}`);
      }
    }
    await this.store.saveSystemAccount({
      role: RELAYER_ROLE,
      publicKey,
      secretKey: keypair.secret(),
      creationTxHash: null,
    });
    return keypair;
  }

  /**
   * Only "not found" counts as gone. After any other failure this must not go on, or the server
   * would replace its wallet, and everyone's test money with it.
   */
  private async exists(publicKey: string): Promise<boolean> {
    return this.horizon.loadAccount(publicKey).then(
      () => true,
      (err) => {
        if (err instanceof NotFoundError) return false;
        throw err;
      },
    );
  }

  /**
   * Run one relayer transaction at a time. Stellar numbers each account's transactions, so two
   * sent at the same moment would get the same number and one would fail.
   */
  private async withAccount<T>(
    run: (account: Horizon.AccountResponse, setup: Setup) => Promise<T>,
  ) {
    if (this.queueLength >= MAX_RELAYER_QUEUE) {
      throw new Error("The server is busy. Please try again in a minute.");
    }
    this.queueLength += 1;
    const turn = this.queue.then(async () => {
      const setup = await this.ready();
      return run(await this.horizon.loadAccount(setup.keypair.publicKey()), setup);
    });
    this.queue = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      this.queueLength -= 1;
    }
  }

  /** Send one contract call and pay for it, but never more than `maxFee` stroops. */
  submitOperation(operation: xdr.Operation, maxFee = MAX_CALL_FEE) {
    return this.withAccount(async (account, { keypair }) => {
      const transaction = new TransactionBuilder(account, {
        fee: FEE_BID,
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(operation)
        .setTimeout(90)
        .build();
      // This simulates the call, so a call that would fail never costs us a fee.
      const prepared = await this.sorobanRpc.prepareTransaction(transaction);
      if (BigInt(prepared.fee) > maxFee) {
        throw new Error("This transaction costs more than the server is willing to pay");
      }
      prepared.sign(keypair);
      return this.send(prepared);
    });
  }

  /** Pay the network fee for something a wallet agreed to. Only for the contract and call named. */
  async submitFor(
    wallet: string,
    entry: xdr.SorobanAuthorizationEntry,
    { maxFee, ...target }: CallTarget & { maxFee: bigint },
  ) {
    const call = requireOwnCall(entry, wallet, target);
    return this.submitOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(call),
        auth: [entry],
      }),
      maxFee,
    );
  }

  private async send(transaction: Transaction) {
    const sent = await this.sorobanRpc.sendTransaction(transaction);
    if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
      const reason = sent.errorResult?.toXDR("base64") ?? sent.status;
      throw new Error(`Stellar refused the transaction: ${reason}`);
    }
    const txHash = sent.hash;
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      // A failed lookup says nothing about the transaction, so keep asking.
      const found = await this.sorobanRpc.getTransaction(txHash).catch(() => null);
      if (found?.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { txHash, returnValue: found.returnValue };
      }
      if (found?.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new Error(`The transaction failed on Stellar (hash=${txHash})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`Timed out waiting for Stellar to confirm the transaction (hash=${txHash})`);
  }

  /** Create a wallet contract that these keys can sign for, and put test money in it. */
  async openWallet(keys: WalletKeys): Promise<string> {
    const { keypair, usdcContractId } = await this.ready();
    // The keys are part of the address, so nobody can take someone's address with other keys.
    const signers = signersOf(keys);
    const { returnValue } = await this.submitOperation(
      Operation.createCustomContract({
        address: Address.fromString(keypair.publicKey()),
        wasmHash: Buffer.from(WALLET_CODE_HASH, "hex"),
        salt: createHash("sha256").update(signers.toXDR()).digest(),
        constructorArgs: [signers],
      }),
      MAX_ACCOUNT_FEE,
    );
    if (!returnValue) throw new Error("Stellar didn't return the new wallet's address");
    const wallet = Address.fromScVal(returnValue).toString();
    await this.submitOperation(
      new Contract(usdcContractId).call(
        "mint",
        new Address(wallet).toScVal(),
        nativeToScVal(BigInt(usdcToAtomicUnits(TEST_MONEY)), { type: "i128" }),
      ),
      MAX_ACCOUNT_FEE,
    );
    return wallet;
  }

  /** In USDC, such as "499.96". */
  async balance(address: string): Promise<string> {
    const { keypair, usdcContractId } = await this.ready();
    const transaction = new TransactionBuilder(new Account(keypair.publicKey(), "0"), {
      fee: "100",
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(new Contract(usdcContractId).call("balance", new Address(address).toScVal()))
      .setTimeout(30)
      .build();
    const result = await this.sorobanRpc.simulateTransaction(transaction);
    if (!rpc.Api.isSimulationSuccess(result) || !result.result) {
      throw new Error(`Couldn't read the balance of ${address}`);
    }
    return atomicUnitsToUsdc(BigInt(scValToNative(result.result.retval)));
  }
}
