import { createHash } from "node:crypto";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { readAskRequest, readSealRequest } from "./whisper.js";

const contractId = "CDEQANQ4DBUUBGQF3ASIA7JD66LEIJ5RLTM5X6P2J2QSBMTI3WTQT3EL";
const author = Keypair.random().publicKey();
const voice = Keypair.random().publicKey();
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
    address(voice),
  ]);
}

describe("sealing a secret", () => {
  it("takes the details from what the author signed", () => {
    const request = readSealRequest({ author, box, authorization: sealAuthorization() });
    expect(request).toMatchObject({ id, price: "1000000", voice });
  });

  it("refuses another author, another text, a silly price and nonsense", () => {
    const authorization = sealAuthorization();
    expect(() => readSealRequest({ author: voice, box, authorization })).toThrow("something else");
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
    const rest = Array.from({ length: 4 }, () => nativeToScVal(1, { type: "u32" }));
    const authorization = authorize("ask", [...args, ...rest]);
    expect(readAskRequest({ buyer: author, authorization }).id).toBe(id);
    expect(() => readAskRequest({ buyer: voice, authorization })).toThrow("something else");
  });
});

describe("without Stellar", () => {
  it("says that there is no whisper contract", async () => {
    const response = await createApp({ mode: "simulated" }).request("/api/whisper/secrets");
    expect(await response.json()).toEqual({ contractId: null, secrets: [] });
  });
});
