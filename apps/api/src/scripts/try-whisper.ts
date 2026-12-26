import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  buyerKeys,
  MIN_LEDGERS_TO_ANSWER,
  Person,
  sealText,
  signWithKeypair,
  unwrap,
  WhisperContract,
  wrapFor,
} from "@ink402/whisper";
import { Account, Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";

/**
 * Try the whisper lock on Stellar testnet, with honest people and with cheats. It needs a running
 * server with a deployed whisper contract. Every person here uses the same code as the web page.
 *
 *   pnpm --filter @ink402/api exec tsx src/scripts/try-whisper.ts
 */
const API = process.env.INK402_API_URL ?? "http://localhost:4120";
const PRICE = 1_000_000n; // $0.10
const HOUR = 720;
const SHORTEST_WAIT = 30;

let failures = 0;
function check(name: string, passed: boolean, detail = "") {
  if (!passed) failures += 1;
  console.log(`${passed ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

async function refuses(name: string, attempt: Promise<unknown>, reason: RegExp) {
  const message = await attempt.then(
    () => "it went through",
    (err: Error) => err.message,
  );
  const shown = /Error\(Contract, #\d+\)/.exec(message)?.[0] ?? message.slice(0, 120);
  check(name, reason.test(message), shown);
}

async function until<T>(what: string, look: () => Promise<T | null | undefined | false>) {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    const found = await look();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`Gave up waiting for ${what}`);
}

function createStorage() {
  const values = new Map<string, string>();
  return {
    read: async (key: string) => values.get(key) ?? null,
    change: async (key: string, change: (value: string | null) => string) =>
      void values.set(key, change(values.get(key) ?? null)),
  };
}

const randomMaster = () => randomBytes(32).toString("hex");

async function createPerson() {
  const response = await fetch(`${API}/api/demo/account`, { method: "POST" });
  const { secretKey, error } = (await response.json()) as { secretKey?: string; error?: string };
  if (!secretKey) throw new Error(error ?? "No test wallet");
  const keypair = Keypair.fromSecret(secretKey);
  const wallet = {
    address: keypair.publicKey(),
    sign: signWithKeypair(keypair),
    master: randomMaster(),
  };
  const storage = createStorage();
  return { wallet, storage, person: new Person(wallet, storage, API) };
}

const [author, anna, ben, carl] = await Promise.all([
  createPerson(),
  createPerson(),
  createPerson(),
  createPerson(),
]);
const text = "I eat banana bread in the dark. 🍌";
const start = await author.person.list();
if (!start.contractId) throw new Error("Run deploy-whisper.ts first");
const contract = new WhisperContract(start.contractId);
const treasury = (await author.person.fees()).helper;
const FEE = 200_000n; // $0.02
/** The same for everyone here, because the server didn't open these wallets for them. */
const FEES = await author.person.fees();

/** USDC in units of 0.0000001. */
async function balance(owner: string): Promise<bigint> {
  const response = await fetch(`https://horizon-testnet.stellar.org/accounts/${owner}`);
  const { balances } = (await response.json()) as {
    balances: Array<{ asset_code?: string; balance: string }>;
  };
  const usdc = balances.find((entry) => entry.asset_code === "USDC");
  return BigInt((usdc?.balance ?? "0").replace(".", ""));
}
const balances = () =>
  Promise.all([author, anna, ben].map(({ wallet }) => balance(wallet.address)));
const waitingMoney = async (who: typeof anna, secretId: string) =>
  (await contract.asked(secretId, who.wallet.address))?.paid;

/** Horizon can be a few seconds behind, so wait for the numbers we expect. */
async function checkMoved(name: string, before: bigint[], expected: bigint[]) {
  let moved: bigint[] = [];
  for (let attempt = 0; attempt < 10; attempt++) {
    const after = await balances();
    moved = after.map((value, index) => value - (before[index] ?? 0n));
    if (moved.join() === expected.join()) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  check(name, moved.join() === expected.join(), moved.map((v) => Number(v) / 1e7).join(", "));
}

/** Ben seals a secret and goes offline, so nobody can answer Carl. */
async function nobodyAnswers() {
  const lonelyId = await ben.person.seal("Nobody will answer", "x", PRICE, FEES);
  const lonely = (await carl.person.list()).secrets.find((secret) => secret.id === lonelyId);
  if (!lonely) throw new Error("Ben's secret isn't in the list");
  const carlHad = await balance(carl.wallet.address);
  await carl.person.buy(lonely, SHORTEST_WAIT, FEES);
  check("Carl's price waits in the contract", (await waitingMoney(carl, lonelyId)) === PRICE);
  await until("too little time left", async () => {
    const ask = await contract.asked(lonelyId, carl.wallet.address);
    return ask && ask.until - (await contract.latestLedger()) < MIN_LEDGERS_TO_ANSWER;
  });
  await refuses(
    "Ben doesn't answer Carl when it could arrive too late",
    ben.person.answer(lonelyId, carl.wallet.address),
    /too little time/,
  );
  await until("Carl's refund", async () => !(await waitingMoney(carl, lonelyId)));
  const isBack = await until(
    "Carl's money",
    async () => (await balance(carl.wallet.address)) === carlHad - FEE,
  );
  check("Carl gets the price back by itself, but not the fee", isBack);
  const { state } = await carl.person.progress(lonelyId, contract.id);
  check("Carl can ask again", state === "new");
}

const treasuryHad = await balance(treasury);
let before = await balances();
const id = await author.person.seal("What I do at night", text, PRICE, FEES);
await checkMoved("the author pays the fee", before, [-FEE, 0n, 0n]);
check("the treasury gets it", (await balance(treasury)) === treasuryHad + FEE);
// This one takes about 3 minutes, so everything else happens at the same time.
const benHad = await balance(ben.wallet.address);
const refund = nobodyAnswers();
await until("Ben's own fee", async () => (await balance(ben.wallet.address)) < benHad);
const listed = (await anna.person.list()).secrets.find((secret) => secret.id === id);
if (!listed) throw new Error("The secret isn't in the list");

before = await balances();
await anna.person.buy(listed, HOUR, FEES);
await checkMoved("Anna pays the price and the fee", before, [0n, -PRICE - FEE, 0n]);
check("the price waits in the contract", (await waitingMoney(anna, id)) === PRICE);
await refuses("Anna can't pay twice", anna.person.buy(listed, HOUR, FEES), /already paid/);
const first = await until(
  "the author's answer",
  async () => (await author.person.answerWaiting())[0],
);
check("the author answers by itself", !first.error, first.error);
let progress = await anna.person.progress(id, contract.id);
check(
  "Anna is number 1 and heard it from the author",
  progress.state === "known" && progress.number === 1 && progress.heardFrom === 0,
);
check("Anna reads it", (await anna.person.read(id)) === text);
await checkMoved("the author gets all of it", before, [PRICE, -PRICE - FEE, 0n]);

// Ben pays and the author stays offline from here on.
before = await balances();
await ben.person.buy(listed, HOUR, FEES);
const annaMemory = JSON.parse((await anna.storage.read(anna.person.storageKey)) ?? "");
const annaKey: string = annaMemory.known[id].key;
const [benAsk, junk, strangerKeys] = await Promise.all([
  contract.asked(id, ben.wallet.address),
  sealText("x", randomMaster(), contract.id),
  buyerKeys(randomMaster(), contract.id, id),
]);
if (!benAsk) throw new Error("Ben's money isn't in the contract");
async function tellBen(teller: string, parcel: { key: string; hint: string }) {
  const response = await fetch(`${API}/api/whisper/answers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, buyer: ben.wallet.address, teller, ...parcel }),
  });
  if (!response.ok) throw new Error(((await response.json()) as { error: string }).error);
}
await refuses(
  "Anna can't sell a wrong key",
  tellBen(anna.wallet.address, wrapFor(junk.key, benAsk)),
  /key is wrong/,
);
await refuses(
  "Anna can't send Ben something he can't open",
  tellBen(anna.wallet.address, wrapFor(annaKey, strangerKeys)),
  /key is wrong/,
);
await refuses(
  "Carl can't earn with a leaked key, without having bought it",
  tellBen(carl.wallet.address, wrapFor(annaKey, benAsk)),
  /doesn't know the secret/,
);
await refuses(
  "a wrapped key only works for Ben",
  Promise.resolve().then(() =>
    unwrap(id, junk.lock, wrapFor(annaKey, benAsk), strangerKeys.privateNumber),
  ),
  /doesn't fit/,
);
const nobody = new Account(Keypair.random().publicKey(), "0");
const refundEarly = new TransactionBuilder(nobody, {
  fee: "100",
  networkPassphrase: Networks.TESTNET,
})
  .addOperation(contract.refundOperation(id, ben.wallet.address))
  .setTimeout(60)
  .build();
await refuses(
  "nobody can take Ben's money back early",
  contract.server.prepareTransaction(refundEarly),
  /Contract, #10\)/,
);
await refuses(
  "nobody gets around the fee",
  carl.person.buy(listed, HOUR, { ...FEES, ask: "0" }),
  /fee has changed/,
);
await refuses(
  "nobody pays the fee to themselves",
  carl.person.buy(listed, HOUR, { ...FEES, helper: carl.wallet.address }),
  /fee has changed/,
);

// A dishonest server.
let lie: Record<string, unknown> = {};
const liar = createServer((request, response) => {
  const path = Object.keys(lie).find((prefix) => request.url?.startsWith(prefix));
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(path ? lie[path] : {}));
}).listen(0);
const liarUrl = `http://localhost:${(liar.address() as AddressInfo).port}`;
lie = { "/api/whisper/waiting": { waiting: [{ id, buyer: carl.wallet.address }] } };
const [tricked] = await new Person(anna.wallet, anna.storage, liarUrl).answerWaiting();
check(
  "Anna ignores a buyer the server made up",
  /hasn't paid/.test(tricked?.error ?? ""),
  tricked?.error,
);
const carlOnLiar = new Person(carl.wallet, createStorage(), liarUrl);
const realBox = (await (await fetch(`${API}/api/whisper/secrets/${id}`)).json()) as { box: string };
lie = { "/api/whisper/secrets/": { box: junk.box } };
await refuses(
  "Carl won't pay for a swapped text",
  carlOnLiar.buy(listed, HOUR, FEES),
  /was changed/,
);
lie = { "/api/whisper/secrets/": realBox };
await refuses(
  "Carl won't pay a price that isn't on Stellar",
  carlOnLiar.buy({ ...listed, price: "5" }, HOUR, FEES),
  /price shown is wrong/,
);
// It takes Anna's answer for Ben and keeps it.
lie = { "/api/whisper/answers": {} };
const copy = createStorage();
const annaSaved = (await anna.storage.read(anna.person.storageKey)) ?? "";
await copy.change(anna.person.storageKey, () => annaSaved);
const annaOnLiar = new Person(anna.wallet, copy, liarUrl);
await refuses(
  "Anna notices that the server kept her answer",
  annaOnLiar.answer(id, ben.wallet.address),
  /isn't on Stellar yet/,
);
await refuses(
  "and then answers nobody else",
  annaOnLiar.answer(id, carl.wallet.address),
  /hasn't delivered/,
);
liar.close();

// Anna loses her browser. She has only what comes from her 12 words.
const annaAgain = new Person(anna.wallet, createStorage(), API);
progress = await annaAgain.progress(id, contract.id);
check(
  "Anna gets the secret back in an empty browser",
  progress.state === "known" && (await annaAgain.read(id)) === text,
);
const authorAgain = new Person(author.wallet, createStorage(), API);
progress = await authorAgain.progress(id, contract.id);
check(
  "and so does the author",
  progress.state === "known" && (await authorAgain.read(id)) === text,
);
for (const { wallet } of [anna, author]) {
  const other = new Person({ ...wallet, master: randomMaster() }, createStorage(), API);
  progress = await other.progress(id, contract.id);
  check("but not with other words", progress.state === "elsewhere");
}

// This is what her browser does when a push wakes it up.
const benPaid = { id, contractId: contract.id, buyer: ben.wallet.address };
const annaWoken = new Person(anna.wallet, createStorage(), API);
check("Anna tells Ben, the author is offline", await annaWoken.answerFor(benPaid));
check("nobody answers twice", !(await authorAgain.answerFor(benPaid)));
progress = await ben.person.progress(id, contract.id);
check(
  "Ben is number 2 and heard it from number 1",
  progress.state === "known" && progress.number === 2 && progress.heardFrom === 1,
);
check("Ben reads it", (await ben.person.read(id)) === text);
await checkMoved("the author gets 90%, Anna 10%", before, [900_000n, 100_000n, -PRICE - FEE]);
await refund;
console.log(failures === 0 ? "\nAll passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
