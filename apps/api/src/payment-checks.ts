import { usdcToAtomicUnits } from "@ink402/shared";
import {
  Address,
  type Asset,
  Keypair,
  type Operation,
  scValToNative,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import { type PaymentPurpose, paymentReference } from "./x402.js";

const BPS_DENOMINATOR = 10_000n;

/** The most a signed payment may keep a transaction alive. Our own expire after 90 to 120 s. */
const MAX_PAYMENT_LIFETIME_SECONDS = 5 * 60;

/** What one payment must look like. Everything here comes from the server, not the payer. */
export interface ExpectedPayment {
  purpose: PaymentPurpose;
  itemSlug: string;
  payTo: string;
  priceUsdc: string;
  feeBps: number;
  usdc: Asset;
  usdcContractId: string;
  splitterContractId: string | null;
  treasuryAddress: string | null;
}

export interface CheckedPayment {
  payer: string;
  creatorAtomic: bigint;
  feeAtomic: bigint;
  tipAtomic: bigint;
}

export function splitAmount(amountAtomic: bigint, tipAtomic: bigint, feeBps: number) {
  const feeAtomic = (amountAtomic * BigInt(feeBps)) / BPS_DENOMINATOR;
  return { creatorAtomic: amountAtomic - feeAtomic + tipAtomic, feeAtomic };
}

/**
 * The server pays network fees by signing as the relayer. So before it attaches a caller's
 * authorization, that authorization must belong to the caller's own smart account. Otherwise a
 * caller could slip in one that belongs to the relayer.
 */
export function requireOwnAuthorization(
  entry: xdr.SorobanAuthorizationEntry,
  contractId: string,
): { nonce: string } {
  const { credentials } = entry;
  const own =
    credentials.type === "sorobanCredentialsAddress"
      ? credentials.address
      : credentials.type === "sorobanCredentialsAddressV2"
        ? credentials.addressV2
        : null;
  if (!own || Address.fromScAddress(own.address).toString() !== contractId) {
    throw new Error("The authorization doesn't belong to this account");
  }
  return { nonce: own.nonce.toString() };
}

/** Adding or removing a device must be a single call, with nothing else authorized inside it. */
export function requireSignerChange(
  entry: xdr.SorobanAuthorizationEntry,
  contractId: string,
): xdr.InvokeContractArgs {
  requireOwnAuthorization(entry, contractId);
  const call = requireContractCall(entry);
  const functionName = call.functionName.toString();
  if (
    Address.fromScAddress(call.contractAddress).toString() !== contractId ||
    (functionName !== "add_signer" && functionName !== "remove_signer")
  ) {
    throw new Error("Authorization does not target PasskeyAccount add_signer/remove_signer");
  }
  if (entry.rootInvocation.subInvocations.length > 0) {
    throw new Error("The authorization contains a hidden extra action");
  }
  return call;
}

export function requireContractCall(entry: xdr.SorobanAuthorizationEntry): xdr.InvokeContractArgs {
  const rootFunction = entry.rootInvocation.function;
  if (rootFunction.type !== "sorobanAuthorizedFunctionTypeContractFn") {
    throw new Error("Authorization entry must invoke a Soroban contract function");
  }
  return rootFunction.contractFn;
}

/** Check a call to `Ink402Splitter.pay(buyer, creator, token, amount, tip, item_slug)`. */
export function checkSplitterCall(
  call: xdr.InvokeContractArgs,
  payer: string,
  expected: ExpectedPayment,
): CheckedPayment {
  if (
    !expected.splitterContractId ||
    Address.fromScAddress(call.contractAddress).toString() !== expected.splitterContractId ||
    call.functionName.toString() !== "pay"
  ) {
    throw new Error("The payment doesn't call Ink402Splitter.pay");
  }
  if (call.args.length !== 6) {
    throw new Error("Expected 6 arguments for Ink402Splitter.pay");
  }
  const [buyer, creator, token, amount, tip, reference] = call.args.map((arg) =>
    scValToNative(arg),
  );
  if (buyer !== payer) throw new Error("The payment's buyer doesn't match the paying wallet");
  if (creator !== expected.payTo) throw new Error("The payment doesn't go to this secret's author");
  if (token !== expected.usdcContractId) throw new Error("The payment isn't in USDC");

  const amountAtomic = BigInt(amount);
  const tipAtomic = BigInt(tip);
  if (amountAtomic !== BigInt(usdcToAtomicUnits(expected.priceUsdc))) {
    throw new Error("The payment doesn't match the current price");
  }
  if (tipAtomic < 0n) throw new Error("Tip amount cannot be negative");
  if (
    String(reference) !== paymentReference(expected.itemSlug, payer, expected.purpose).contractRef
  ) {
    throw new Error("This payment was made for something else");
  }
  return { payer, tipAtomic, ...splitAmount(amountAtomic, tipAtomic, expected.feeBps) };
}

/** Check a plain Stellar payment: one transfer to the author and one for the fee. */
export function checkClassicPayment(
  transaction: Transaction,
  expected: ExpectedPayment,
): CheckedPayment {
  const payer = transaction.source;
  const amounts = transaction.operations.map((operation) => {
    if (operation.type !== "payment") {
      throw new Error("Transaction operation must be a Soroban call or payment");
    }
    if (operation.source && operation.source !== payer) {
      throw new Error("Every transfer must come from the paying wallet");
    }
    if (!operation.asset.equals(expected.usdc)) throw new Error("The payment isn't in USDC");
    return { to: operation.destination, atomic: BigInt(usdcToAtomicUnits(operation.amount)) };
  });

  const priceAtomic = BigInt(usdcToAtomicUnits(expected.priceUsdc));
  const feeBps = expected.treasuryAddress ? expected.feeBps : 0;
  const { creatorAtomic, feeAtomic } = splitAmount(priceAtomic, 0n, feeBps);
  const [toCreator, toTreasury] = amounts;
  if (amounts.length !== (feeAtomic > 0n ? 2 : 1) || !toCreator) {
    throw new Error("The payment has the wrong number of transfers");
  }
  if (toCreator.to !== expected.payTo) {
    throw new Error("The payment doesn't go to this secret's author");
  }
  if (toCreator.atomic < creatorAtomic) {
    throw new Error("The payment doesn't match the current price");
  }
  if (
    feeAtomic > 0n &&
    (toTreasury?.to !== expected.treasuryAddress || toTreasury?.atomic !== feeAtomic)
  ) {
    throw new Error("The payment's fee is wrong");
  }
  const { memo } = transaction;
  // A parsed memo comes back as bytes, not as text.
  const memoText = memo.type === "text" && memo.value ? Buffer.from(memo.value).toString() : "";
  if (memoText !== paymentReference(expected.itemSlug, payer, expected.purpose).memo) {
    throw new Error("This payment was made for something else");
  }
  return {
    payer,
    creatorAtomic: toCreator.atomic,
    feeAtomic,
    tipAtomic: toCreator.atomic - creatorAtomic,
  };
}

/** Check a payment signed by a G... wallet, whichever of the two forms it takes. */
export function checkSignedPayment(
  transaction: Transaction,
  expected: ExpectedPayment,
): CheckedPayment & { viaContract: boolean } {
  const payer = Keypair.fromPublicKey(transaction.source);
  const hash = transaction.hash();
  if (!transaction.signatures.some((s) => payer.verify(hash, s.signature))) {
    throw new Error("Invalid or missing buyer Ed25519 signature on inner transaction");
  }

  const secondsLeft = Number(transaction.timeBounds?.maxTime ?? 0) - Date.now() / 1000;
  if (secondsLeft <= 0 || secondsLeft > MAX_PAYMENT_LIFETIME_SECONDS) {
    throw new Error("This payment has expired. Please try again.");
  }

  const [first] = transaction.operations;
  if (first?.type !== "invokeHostFunction") {
    return { ...checkClassicPayment(transaction, expected), viaContract: false };
  }
  return {
    ...checkSplitterCall(requireSingleCall(transaction, first), transaction.source, expected),
    viaContract: true,
  };
}

function requireSingleCall(
  transaction: Transaction,
  operation: Operation.InvokeHostFunction,
): xdr.InvokeContractArgs {
  if (transaction.operations.length !== 1) {
    throw new Error("A contract payment must be the only operation");
  }
  if (operation.source && operation.source !== transaction.source) {
    throw new Error("The payment must come from the paying wallet");
  }
  if (operation.func.type !== "hostFunctionTypeInvokeContract") {
    throw new Error("Expected Soroban invokeContract host function");
  }
  return operation.func.invokeContract;
}
