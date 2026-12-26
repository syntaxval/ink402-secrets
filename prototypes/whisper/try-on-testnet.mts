import { randomBytes, createHash, hkdfSync, createCipheriv, createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import * as S from "@stellar/stellar-sdk";
const { bls12_381: bls } = await import(process.env.NOBLE! + "/bls12-381.js");
const { Address, Asset, Contract, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, scValToNative, xdr, rpc, authorizeEntry } = S;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const G1 = bls.G1.ProjectivePoint, G2 = bls.G2.ProjectivePoint;
const DST = "INK402-WHISPER-V1_BLS12381G1_XMD:SHA-256_SSWU_RO_";
const raw = (p: any) => Buffer.from(p.toRawBytes(false));
const scalar = () => bls.G1.normPrivateKeyToScalar ? bls.G1.normPrivateKeyToScalar(bls.utils.randomPrivateKey()) : BigInt("0x" + Buffer.from(bls.utils.randomPrivateKey()).toString("hex"));
const bytes = (b: Uint8Array) => nativeToScVal(Buffer.from(b), { type: "bytes" });
const addr = (a: string) => new Address(a).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const ok = (name: string, pass: boolean, extra = "") => { console.log(pass ? "ok  " : "FAIL", name, extra); if (!pass) process.exitCode = 1; };

const [deployer, author, anna, ben] = Array.from({ length: 4 }, () => Keypair.random());
await Promise.all([deployer, author, anna, ben].map((k) => fetch(`https://friendbot.stellar.org?addr=${k.publicKey()}`).then((r) => { if (!r.ok) throw new Error("friendbot"); })));
async function send(kp: any, op: any) {
  const acc = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(acc, { fee: "1000000", networkPassphrase: Networks.TESTNET }).addOperation(op).setTimeout(60).build();
  const sim: any = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("refused: " + String(sim.error).slice(0, 160));
  const p = rpc.assembleTransaction(tx, sim).build(); p.sign(kp);
  const s = await server.sendTransaction(p);
  if (s.status === "ERROR") throw new Error("send error");
  const r: any = await server.pollTransaction(s.hash, { attempts: 30 });
  if (r.status !== "SUCCESS") throw new Error("failed " + s.hash);
  return { value: r.returnValue && scValToNative(r.returnValue), hash: s.hash, minFee: sim.minResourceFee, charged: String(r.resultXdr.feeCharged), sim };
}
const up = await send(deployer, Operation.uploadContractWasm({ wasm: readFileSync(process.env.WASM!) }));
const dep = await send(deployer, Operation.createCustomContract({ address: Address.fromString(deployer.publicKey()), wasmHash: up.value, constructorArgs: [bytes(raw(G2.BASE.negate()))] }));
const cid = dep.value as string, whisperer = new Contract(cid), xlm = Asset.native().contractId(Networks.TESTNET);

// The author's browser
const id = randomBytes(32), price = 10_000_000n;
const H = G1.fromAffine ? bls.G1.hashToCurve(id, { DST }) : null;
const s = scalar();
const theKey = H.multiply(s);            // opens the text
const lock = G2.BASE.multiply(s);        // public
const aes = (k: any) => Buffer.from(hkdfSync("sha256", raw(k), id, "ink402 text", 32));
const seal = (text: string, k: any) => { const c = createCipheriv("aes-256-gcm", aes(k), Buffer.alloc(12)); return Buffer.concat([c.update(text), c.final(), c.getAuthTag()]); };
const open = (box: Buffer, k: any) => { const d = createDecipheriv("aes-256-gcm", aes(k), Buffer.alloc(12)); d.setAuthTag(box.subarray(-16)); return Buffer.concat([d.update(box.subarray(0, -16)), d.final()]).toString(); };
const box = seal("I eat banana bread in the dark.", theKey);  // all the server ever holds
const sealed = await send(author, whisperer.call("seal", bytes(id), addr(author.publicKey()), addr(xlm), i128(price), bytes(raw(lock)), bytes(createHash("sha256").update(box).digest())));
console.log("seal fee XLM", Number(sealed.charged) / 1e7);

// A buyer's offer. Signed before anyone answers. No money moves yet.
async function offer(kp: any) {
  const b = scalar(), key = G2.BASE.multiply(b), keyG1 = G1.BASE.multiply(b);
  const fn = (contract: string, name: string, args: any[], sub: any[] = []) => new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: name, args })), subInvocations: sub });
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({ address: new Address(kp.publicKey()).toScAddress(), nonce: BigInt("0x" + randomBytes(7).toString("hex")), signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() })),
    rootInvocation: fn(cid, "whisper", [bytes(id), bytes(raw(key)), i128(price)], [fn(xlm, "transfer", [addr(kp.publicKey()), addr(cid), i128(price)])]),
  });
  const until = (await server.getLatestLedger()).sequence + 17280; // about a day
  return { b, key, keyG1, buyer: kp.publicKey(), entry: await authorizeEntry(entry, kp, until, Networks.TESTNET) };
}
// Anyone who knows the key can answer. Fresh random numbers each time.
const wrap = (k: any, o: any) => { const r = scalar(); return { parcel: k.add(o.keyG1.multiply(r)), hint: G1.BASE.multiply(r) }; };
const unwrap = (w: any, o: any) => w.parcel.subtract(w.hint.multiply(o.b));
function whisper(teller: any, o: any, w: any) {
  const args = [bytes(id), addr(o.buyer), bytes(raw(o.key)), i128(price), addr(teller.publicKey()), bytes(raw(w.parcel)), bytes(raw(w.hint))];
  const root = new xdr.InvokeContractArgs({ contractAddress: new Address(cid).toScAddress(), functionName: "whisper", args });
  const own = new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(root), subInvocations: [] }) });
  return send(teller, Operation.invokeHostFunction({ func: xdr.HostFunction.hostFunctionTypeInvokeContract(root), auth: [own, o.entry] }));
}
const refused = async (name: string, p: Promise<any>) => p.then(() => ok(name, false), (e) => ok(name, /refused/.test(e.message), e.message.match(/Error\(([^)]*)\)/)?.[0]));
const bal = async (kp: any) => { const r: any = await (await fetch(`https://horizon-testnet.stellar.org/accounts/${kp.publicKey()}`)).json(); return Number(r.balances.at(-1).balance); };

const annaOffer = await offer(anna);
const junk = wrap(H.multiply(scalar()), annaOffer);
await refused("author can't sell a wrong key", whisper(author, annaOffer, junk));
const w1 = wrap(theKey, annaOffer);
const first = await whisper(author, annaOffer, w1);
ok("Anna reads it", open(box, unwrap(w1, annaOffer)) === "I eat banana bread in the dark.", `number ${first.value}`);
const annaKnows = unwrap(w1, annaOffer);

const benOffer = await offer(ben);
let blocked = false; try { open(box, unwrap(w1, benOffer)); } catch { blocked = true; }
ok("Ben can't open Anna's parcel", blocked);
await refused("a stranger can't answer", whisper(deployer, benOffer, wrap(theKey, benOffer)));
await refused("Anna can't pass on a wrong key", whisper(anna, benOffer, wrap(H.multiply(scalar()), benOffer)));
const before = await Promise.all([author, anna, ben].map(bal));
const w2 = wrap(annaKnows, benOffer);
const second = await whisper(anna, benOffer, w2);   // the author is offline
ok("Ben hears it from Anna", open(box, unwrap(w2, benOffer)) === "I eat banana bread in the dark.", `number ${second.value}`);
await new Promise((r) => setTimeout(r, 1500));
const after = await Promise.all([author, anna, ben].map(bal));
const moved = after.map((a, i) => +(a - before[i]).toFixed(7)); moved[1] = +(moved[1] + Number(second.charged) / 1e7).toFixed(7);
ok("money moved in the same step", moved.join() === "0.9,0.1,-1", moved.join());
await refused("Ben isn't charged twice", whisper(author, benOffer, wrap(theKey, benOffer)));
const res = second.sim.transactionData.build().resources;
console.log("whisper fee XLM", Number(second.charged) / 1e7, "instructions", res.instructions, "tx", second.hash, "contract", cid);
