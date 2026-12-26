import { createHash } from "node:crypto";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { feeFor, mostCoveredBy, readAskRequest, readSealRequest } from "./whisper.js";

const contractId = "CDEQANQ4DBUUBGQF3ASIA7JD66LEIJ5RLTM5X6P2J2QSBMTI3WTQT3EL";
const author = Keypair.random().publicKey();
const helper = Keypair.random().publicKey();
const id = "ab".repeat(32);
const box = "cd".repeat(272);
const textHash = createHash("sha256").update(Buffer.from(box, "hex")).digest();

const bytes = (value: Uint8Array) => nativeToScVal(Buffer.from(value), { type: "bytes" });
const address = (value: string) => new Address(value).toScVal();

function authorize(functionName: string, args: xdr.ScVal[]): string {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: new Address(contractId).toScAddress(),
          functionName,
          args,
        }),
      ),
      subInvocations: [],
    }),
  }).toXDR("base64");
}

function sealAuthorization(price = 1_000_000n) {
  return authorize("seal", [
    bytes(Buffer.from(id, "hex")),
    address(author),
    nativeToScVal(price, { type: "i128" }),
    bytes(new Uint8Array(192)),
    bytes(textHash),
    address(helper),
    nativeToScVal(200_000n, { type: "i128" }),
  ]);
}

describe("sealing a secret", () => {
  it("takes the details from what the author signed", () => {
    const request = readSealRequest({ author, box, authorization: sealAuthorization() });
    expect(request).toMatchObject({ id, price: "1000000", helper, fee: 200_000n });
  });

  it("refuses another author, another text, a silly price and nonsense", () => {
    const authorization = sealAuthorization();
    expect(() => readSealRequest({ author: helper, box, authorization })).toThrow("something else");
    expect(() => readSealRequest({ author, box: `${box}00`, authorization })).toThrow("match");
    expect(() => readSealRequest({ author, box: "hello", authorization })).toThrow("empty or too");
    expect(() => readSealRequest({ author, box, authorization: sealAuthorization(10n) })).toThrow(
      "price must be",
    );
    expect(() => readSealRequest({ author, box, authorization: "AAAA" })).toThrow("can't be read");
  });
});

describe("asking for a secret", () => {
  it("refuses a request in someone else's name", () => {
    const args = [bytes(Buffer.from(id, "hex")), address(author)];
    const rest = Array.from({ length: 5 }, () => nativeToScVal(1, { type: "u32" }));
    const authorization = authorize("ask", [...args, ...rest]);
    expect(readAskRequest({ buyer: author, authorization }).id).toBe(id);
    expect(() => readAskRequest({ buyer: helper, authorization })).toThrow("something else");
  });
});

describe("fees", () => {
  it("cover the network cost at any price of XLM", () => {
    for (const price of [0.01, 0.116, 0.5, 3, 40]) {
      for (const cost of [0.04, 0.045, 0.155]) {
        const stroops = BigInt(Math.round(cost * 1e7));
        expect(mostCoveredBy(feeFor(cost, price), price)).toBeGreaterThanOrEqual(stroops);
      }
    }
    expect(feeFor(0.04, 0.116)).toBe(200_000n); // 2 cents, the least we charge
    expect(feeFor(0.155, 0.116)).toBe(300_000n);
  });
});

describe("without Stellar", () => {
  it("says that there is no whisper contract", async () => {
    const response = await createApp({ mode: "simulated" }).request("/api/whisper/secrets");
    expect(await response.json()).toEqual({ contractId: null, secrets: [] });
  });
});
