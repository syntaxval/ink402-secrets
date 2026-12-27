import { createHash } from "node:crypto";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import type { PushSender } from "./push.js";
import { createWhisperRouter } from "./routes/whisper.js";
import {
  feeFor,
  mostCoveredBy,
  readAskRequest,
  readSealRequest,
  type WhisperService,
} from "./whisper.js";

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

describe("titles", () => {
  const send = async (title: string) => {
    const seal = vi.fn(async () => ({ id }));
    const service = { seal } as unknown as WhisperService;
    const router = createWhisperRouter(service, {} as PushSender, { adminKey: "k".repeat(32) });
    const body = JSON.stringify({ author, title, box, authorization: "AAAA" });
    const headers = { "Content-Type": "application/json" };
    return (await router.request("/secrets", { method: "POST", headers, body })).status;
  };

  it("may have emojis and any language, but nothing invisible", async () => {
    for (const title of ["What I did 👩‍👩‍👧", "Żółć i jaźń", "مرحبا", "日本語"]) {
      expect(await send(title)).toBe(201);
    }
    for (const title of ["a\u202Eb", "a\nb", "a\u200Bb", "a\u2066b", "a\u0000b"]) {
      expect(await send(title)).toBe(400);
    }
  });
});

describe("the look of a note", () => {
  async function send(look: object) {
    const seal = vi.fn(async (..._: unknown[]) => ({ id }));
    const router = createWhisperRouter({ seal } as unknown as WhisperService, {} as PushSender, {
      adminKey: "k".repeat(32),
    });
    const response = await router.request("/secrets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ author, title: "A title", box, authorization: "AAAA", ...look }),
    });
    return { status: response.status, saved: seal.mock.calls[0]?.[1] };
  }

  it("is saved with the secret, and may be missing", async () => {
    const look = { design: "marble", seed: 7 };
    expect(await send(look)).toEqual({ status: 201, saved: look });
    expect(await send({})).toEqual({ status: 201, saved: null });
  });

  it("has to exist", async () => {
    const wrong = [
      { design: "glitter", seed: 7 },
      { design: "marble" },
      { seed: 7 },
      { design: "marble", seed: -1 },
      { design: "marble", seed: 1.5 },
      { design: "marble", seed: 2 ** 31 },
    ];
    for (const look of wrong) {
      expect(await send(look)).toEqual({ status: 400, saved: undefined });
    }
  });
});
