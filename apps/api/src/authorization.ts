import { Address, type xdr } from "@stellar/stellar-sdk";

/** The one contract call that the server is willing to pay for. */
export interface CallTarget {
  contractId: string;
  functionName: string;
}

/**
 * The server pays network fees by signing as the relayer. So before it attaches a caller's
 * authorization, that authorization must belong to the caller's own wallet. Otherwise a caller
 * could slip in one that belongs to the relayer.
 */
export function requireOwnCall(
  { credentials, rootInvocation }: xdr.SorobanAuthorizationEntry,
  wallet: string,
  target: CallTarget,
): xdr.InvokeContractArgs {
  const own =
    credentials.type === "sorobanCredentialsAddress"
      ? credentials.address
      : credentials.type === "sorobanCredentialsAddressV2"
        ? credentials.addressV2
        : null;
  if (!own || Address.fromScAddress(own.address).toString() !== wallet) {
    throw new Error("The authorization doesn't belong to this wallet");
  }
  const { function: root } = rootInvocation;
  if (
    root.type !== "sorobanAuthorizedFunctionTypeContractFn" ||
    Address.fromScAddress(root.contractFn.contractAddress).toString() !== target.contractId ||
    root.contractFn.functionName.toString() !== target.functionName
  ) {
    throw new Error("This authorization is for something else");
  }
  return root.contractFn;
}
