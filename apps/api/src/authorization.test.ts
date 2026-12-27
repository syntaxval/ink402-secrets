import { Address, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { requireOwnCall } from "./authorization.js";

const wallet = StrKey.encodeContract(Buffer.alloc(32, 5));
const contractId = StrKey.encodeContract(Buffer.alloc(32, 6));
const target = { contractId, functionName: "seal" };

const credentialsOf = (address: string) =>
  xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({
      address: new Address(address).toScAddress(),
      nonce: 1n,
      signatureExpirationLedger: 1,
      signature: xdr.ScVal.scvVoid(),
    }),
  );

function entry(credentials: xdr.SorobanCredentials, contract = contractId, functionName = "seal") {
  return new xdr.SorobanAuthorizationEntry({
    credentials,
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contract).toScAddress(),
          functionName,
          args: [],
        }),
      ),
      subInvocations: [],
    }),
  });
}

describe("what the server pays for", () => {
  it("accepts the wallet's own request", () => {
    expect(() => requireOwnCall(entry(credentialsOf(wallet)), wallet, target)).not.toThrow();
  });

  it.each([
    ["the server's permission", entry(xdr.SorobanCredentials.sorobanCredentialsSourceAccount())],
    ["another wallet's permission", entry(credentialsOf(Keypair.random().publicKey()))],
    ["another contract", entry(credentialsOf(wallet), wallet)],
    ["another action", entry(credentialsOf(wallet), contractId, "transfer")],
  ])("refuses %s", (_name, attack) => {
    expect(() => requireOwnCall(attack, wallet, target)).toThrow();
  });
});
