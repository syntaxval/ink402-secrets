import {
  type Operation,
  scValToNative,
  type Transaction,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";

/**
 * The most a server-built transaction could take from `payer`, in the asset's smallest unit.
 * Throws if it could do anything other than send money. An agent signs without a person looking,
 * so it calls this first and never has to trust the price the server quoted.
 */
export function maxSpendOfPayment(
  transactionXdr: string,
  networkPassphrase: string,
  payer: string,
): bigint {
  const transaction = TransactionBuilder.fromXDR(transactionXdr, networkPassphrase);
  if ("innerTransaction" in transaction || transaction.source !== payer) {
    throw new Error("The server sent a transaction for a different wallet");
  }
  let total = 0n;
  for (const operation of transaction.operations) {
    if (operation.source && operation.source !== payer) {
      throw new Error("The server sent a transaction for a different wallet");
    }
    if (operation.type === "payment") {
      total += toAtomicUnits(operation.amount);
    } else if (operation.type === "invokeHostFunction") {
      total += maxSpendOfCall(operation, payer);
    } else {
      throw new Error(`The server asked to sign "${operation.type}", which isn't a payment`);
    }
  }
  assertNoFeeFromPayer(transaction);
  return total;
}

function maxSpendOfCall(operation: Operation.InvokeHostFunction, payer: string): bigint {
  if (operation.func.type !== "hostFunctionTypeInvokeContract" || !operation.auth?.length) {
    throw new Error("The server asked to sign something that isn't a payment");
  }
  let total = 0n;
  const visit = (invocation: xdr.SorobanAuthorizedInvocation, isRoot: boolean) => {
    if (invocation.function.type !== "sorobanAuthorizedFunctionTypeContractFn") {
      throw new Error("The server asked to sign something that isn't a payment");
    }
    const { functionName, args } = invocation.function.contractFn;
    const name = functionName.toString();
    if (name === "transfer") {
      const [from, , amount] = args;
      if (!from || !amount || String(scValToNative(from)) !== payer) {
        throw new Error("The server asked to move money from a different wallet");
      }
      total += BigInt(scValToNative(amount));
    } else if (!isRoot || name !== "pay") {
      throw new Error(`The server asked to sign "${name}", which isn't a payment`);
    }
    for (const child of invocation.subInvocations) visit(child, false);
  };
  for (const entry of operation.auth) visit(entry.rootInvocation, true);
  return total;
}

/** The server promises to pay the network fee. Its own wrapper does, so ours must stay tiny. */
function assertNoFeeFromPayer(transaction: Transaction): void {
  // 1,000,000 stroops is 0.1 XLM. Contract payments declare a fee even when the server pays it.
  if (BigInt(transaction.fee) > 1_000_000n) {
    throw new Error("The server asked for an unusually high network fee");
  }
}

function toAtomicUnits(amount: string): bigint {
  const [whole = "0", fraction = ""] = amount.split(".");
  return BigInt(whole + fraction.padEnd(7, "0"));
}
