import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { usdcToAtomicUnits } from "@ink402/shared";
import {
  buyerKeys,
  findWallet,
  MIN_LEDGERS_TO_ANSWER,
  openWallet,
  Person,
  sealText,
  signNotice,
  signWithWords,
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
  const words = Keypair.random();
  const master = randomMaster();
  const address = await openWallet(words, master, null, API);
  const wallet = { address, sign: signWithWords(words), master };
  const storage = createStorage();
  return { words, wallet, storage, person: new Person(wallet, storage, API) };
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
/** What someone pays now. Their first payment also covers the opening of their wallet. */
const feeOf = async (who: typeof anna, action: "seal" | "ask") =>
  BigInt((await who.person.fees())[action]);

/** USDC in units of 0.0000001. */
async function balance(owner: string): Promise<bigint> {
  const response = await fetch(`${API}/api/wallets/${owner}/balance`);
  const { balanceUsdc } = (await response.json()) as { balanceUsdc: string };
  return BigInt(usdcToAtomicUnits(balanceUsdc));
}
const balances = () =>
  Promise.all([author, anna, ben].map(({ wallet }) => balance(wallet.address)));
const waitingMoney = async (who: typeof anna, secretId: string) =>
  (await contract.asked(secretId, who.wallet.address))?.paid;

/** The public server can be a few seconds behind, so wait for the numbers we expect. */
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
  const lonelyId = await ben.person.seal("Nobody will answer", "x", PRICE, await ben.person.fees());
  const lonely = (await carl.person.list()).secrets.find((secret) => secret.id === lonelyId);
  if (!lonely) throw new Error("Ben's secret isn't in the list");
  const carlHad = await balance(carl.wallet.address);
  const fee = await feeOf(carl, "ask");
  await carl.person.buy(lonely, SHORTEST_WAIT, await carl.person.fees());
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
    async () => (await balance(carl.wallet.address)) === carlHad - fee,
  );
  check("Carl gets the price back by itself, but not the fee", isBack);
  const { state } = await carl.person.progress(lonelyId, contract.id);
  check("Carl can ask again", state === "new");
}

const treasuryHad = await balance(treasury);
let before = await balances();
const authorFee = await feeOf(author, "seal");
const id = await author.person.seal("What I do at night", text, PRICE, await author.person.fees());
await checkMoved("the author pays the fee", before, [-authorFee, 0n, 0n]);
check("the treasury gets it", (await balance(treasury)) === treasuryHad + authorFee);
// This one takes about 3 minutes, so everything else happens at the same time.
const benHad = await balance(ben.wallet.address);
const refund = nobodyAnswers();
await until("Ben's own fee", async () => (await balance(ben.wallet.address)) < benHad);
const listed = (await anna.person.list()).secrets.find((secret) => secret.id === id);
if (!listed) throw new Error("The secret isn't in the list");

before = await balances();
const annaFee = await feeOf(anna, "ask");
await anna.person.buy(listed, HOUR, await anna.person.fees());
await checkMoved("Anna pays the price and the fee", before, [0n, -PRICE - annaFee, 0n]);
check("the price waits in the contract", (await waitingMoney(anna, id)) === PRICE);
await refuses(
  "Anna can't pay twice",
  anna.person.buy(listed, HOUR, await anna.person.fees()),
  /already paid/,
);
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
await checkMoved("the author gets all of it", before, [PRICE, -PRICE - annaFee, 0n]);

// Ben pays and the author stays offline from here on.
before = await balances();
const benFee = await feeOf(ben, "ask");
await ben.person.buy(listed, HOUR, await ben.person.fees());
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
const carlFees = await carl.person.fees();
await refuses(
  "nobody gets around the fee",
  carl.person.buy(listed, HOUR, { ...carlFees, ask: "0" }),
  /price has changed/,
);
await refuses(
  "nobody pays the fee to themselves",
  carl.person.buy(listed, HOUR, { ...carlFees, helper: carl.wallet.address }),
  /price has changed/,
);

// A dishonest server.
let lie: Record<string, unknown> = {};
const liar = createServer((request, response) => {
  const path = Object.keys(lie).find((prefix) => request.url?.startsWith(prefix));
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(path ? lie[path] : {}));
}).listen(0);
const liarUrl = `http://localhost:${(liar.address() as AddressInfo).port}`;
lie = { "/api/whisper/waiting/": { waiting: [{ id, buyer: carl.wallet.address }] } };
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
  carlOnLiar.buy(listed, HOUR, carlFees),
  /was changed/,
);
lie = { "/api/whisper/secrets/": realBox };
await refuses(
  "Carl won't pay a price that isn't on Stellar",
  carlOnLiar.buy({ ...listed, price: "5" }, HOUR, carlFees),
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
  /hasn't arrived yet/,
);
await refuses(
  "and then answers nobody else",
  annaOnLiar.answer(id, carl.wallet.address),
  /hasn't delivered/,
);
// It names a wallet that isn't Carl's, when he opens one and when he brings his own back.
lie = { "/api/wallets": { address: anna.wallet.address } };
await refuses(
  "Carl won't use a wallet that someone else can sign for",
  openWallet(carl.words, carl.wallet.master, null, liarUrl),
  /isn't only yours/,
);
const carlsRecord = (await (
  await fetch(
    `${API}/api/wallets/by-words/${Buffer.from(carl.words.rawPublicKey()).toString("hex")}`,
  )
).json()) as object;
lie = { "/api/wallets/by-words": { ...carlsRecord, address: anna.wallet.address } };
await refuses(
  "Carl won't take back a wallet that isn't his",
  findWallet(carl.words, liarUrl),
  /isn't only yours/,
);
liar.close();
check(
  "Carl's words bring back his own",
  (await findWallet(carl.words, API)) === carl.wallet.address,
);

// Carl tries to push out the browsers that Anna is woken in.
const { publicKey: serverKey } = (await (await fetch(`${API}/api/whisper/push-key`)).json()) as {
  publicKey: string;
};
const browser = {
  wallet: anna.wallet.address,
  endpoint: "https://web.push.apple.com/ink402-test",
  p256dh: randomBytes(65).toString("base64url"),
  auth: randomBytes(16).toString("base64url"),
};
async function addBrowser(master: string) {
  const signature = await signNotice(master, { ...browser, serverKey });
  const response = await fetch(`${API}/api/whisper/pushes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...browser, signature }),
  });
  return response.ok;
}
check("Carl can't add a browser to Anna's wallet", !(await addBrowser(carl.wallet.master)));
check("Anna can", await addBrowser(anna.wallet.master));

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
await checkMoved("the author gets 90%, Anna 10%", before, [900_000n, 100_000n, -PRICE - benFee]);
await refund;
console.log(failures === 0 ? "\nAll passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
