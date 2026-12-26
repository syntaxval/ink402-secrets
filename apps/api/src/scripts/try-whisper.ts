import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  createBuyerKeys,
  MIN_LEDGERS_TO_ANSWER,
  Person,
  sealText,
  signWithKeypair,
  WhisperContract,
  wrapFor,
} from "@ink402/whisper";
import { Keypair, Networks, rpc, TransactionBuilder } from "@stellar/stellar-sdk";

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
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

async function createPerson() {
  const response = await fetch(`${API}/api/demo/account`, { method: "POST" });
  const { secretKey, error } = (await response.json()) as { secretKey?: string; error?: string };
  if (!secretKey) throw new Error(error ?? "No test wallet");
  const keypair = Keypair.fromSecret(secretKey);
  const wallet = { address: keypair.publicKey(), sign: signWithKeypair(keypair) };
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
const { treasury } = await contract.terms();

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
  const lonelyId = await ben.person.seal("Nobody will answer", "x", PRICE);
  const lonely = (await carl.person.list()).secrets.find((secret) => secret.id === lonelyId);
  if (!lonely) throw new Error("Ben's secret isn't in the list");
  const carlHad = await balance(carl.wallet.address);
  await carl.person.buy(lonely, SHORTEST_WAIT);
  check("Carl's money waits in the contract", (await waitingMoney(carl, lonelyId)) === PRICE);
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
    async () => (await balance(carl.wallet.address)) === carlHad,
  );
  check("Carl gets everything back by itself", isBack);
  const { state } = await carl.person.progress(lonelyId, contract.id);
  check("Carl can ask again", state === "new");
}

const treasuryHad = await balance(treasury);
let before = await balances();
const id = await author.person.seal("What I do at night", text, PRICE);
await checkMoved("the author pays the posting fee", before, [-200_000n, 0n, 0n]);
check("the treasury gets it", (await balance(treasury)) === treasuryHad + 200_000n);
// This one takes about 3 minutes, so everything else happens at the same time.
const benHad = await balance(ben.wallet.address);
const refund = nobodyAnswers();
await until("Ben's own posting fee", async () => (await balance(ben.wallet.address)) < benHad);
const listed = (await anna.person.list()).secrets.find((secret) => secret.id === id);
if (!listed) throw new Error("The secret isn't in the list");

before = await balances();
await anna.person.buy(listed, HOUR);
await checkMoved("Anna pays", before, [0n, -PRICE, 0n]);
check("her money waits in the contract", (await waitingMoney(anna, id)) === PRICE);
await refuses("Anna can't pay twice", anna.person.buy(listed, HOUR), /already paid/);
const hasAccount = (address: string) =>
  contract.server.getAccount(address).then(
    () => true,
    () => false,
  );
await until("the author's voice", () => hasAccount(author.person.voice));
const first = await until(
  "the author's answer",
  async () => (await author.person.answerWaiting())[0],
);
check("the author answers by itself", Boolean(first.txHash), first.error ?? first.txHash);
let progress = await anna.person.progress(id, contract.id);
check(
  "Anna is number 1 and heard it from the author",
  progress.state === "known" && progress.number === 1 && progress.heardFrom === 0,
);
check("Anna reads it", (await anna.person.read(id)) === text);
await checkMoved("the author gets all of it", before, [PRICE, -PRICE, 0n]);

// Ben pays and the author stays offline from here on.
before = await balances();
await ben.person.buy(listed, HOUR);
await until("Anna's voice", () => hasAccount(anna.person.voice));
const annaMemory = JSON.parse(anna.storage.getItem(`ink402_whisper_${anna.wallet.address}`) ?? "");
const annaVoice = Keypair.fromSecret(annaMemory.voice);
const annaKey: string = annaMemory.known[id].key;
const [benAsk, junk] = await Promise.all([contract.asked(id, ben.wallet.address), sealText("x")]);
if (!benAsk) throw new Error("Ben's money isn't in the contract");
const tellBen = (voice: Keypair, teller: string, key: string) =>
  contract.tell(voice, id, ben.wallet.address, teller, wrapFor(key, benAsk));
await refuses(
  "Anna can't sell a wrong key",
  tellBen(annaVoice, anna.wallet.address, junk.key),
  /Contract, #12\)/,
);
await refuses(
  "Carl can't answer without having bought it, even with a leaked key",
  tellBen(annaVoice, carl.wallet.address, annaKey),
  /Contract, #11\)/,
);
await refuses(
  "nobody can answer in the author's name",
  tellBen(annaVoice, author.wallet.address, annaKey),
  // Trying it out doesn't check who signed. Stellar itself does.
  /FAILED/,
);
const wrongBuyer = wrapFor(annaKey, createBuyerKeys());
await refuses(
  "Anna can't send Ben something he can't open",
  contract.tell(annaVoice, id, ben.wallet.address, anna.wallet.address, wrongBuyer),
  /Contract, #12\)/,
);
const refundEarly = new TransactionBuilder(
  await contract.server.getAccount(annaVoice.publicKey()),
  { fee: "100", networkPassphrase: Networks.TESTNET },
)
  .addOperation(contract.refundOperation(id, ben.wallet.address))
  .setTimeout(60)
  .build();
await refuses(
  "nobody can take Ben's money back early",
  contract.server.prepareTransaction(refundEarly),
  /Contract, #10\)/,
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
  !tricked?.txHash && /hasn't paid/.test(tricked?.error ?? ""),
  tricked?.error,
);
const carlOnLiar = new Person(carl.wallet, createStorage(), liarUrl);
const realBox = (await (await fetch(`${API}/api/whisper/secrets/${id}`)).json()) as { box: string };
lie = { "/api/whisper/secrets/": { box: junk.box } };
await refuses("Carl won't pay for a swapped text", carlOnLiar.buy(listed, HOUR), /was changed/);
lie = { "/api/whisper/secrets/": realBox };
await refuses(
  "Carl won't pay a price that isn't on Stellar",
  carlOnLiar.buy({ ...listed, price: "5" }, HOUR),
  /price shown is wrong/,
);
liar.close();

const second = await until("Anna's answer", async () => (await anna.person.answerWaiting())[0]);
check(
  "Anna tells Ben, the author is offline",
  Boolean(second.txHash),
  second.error ?? second.txHash,
);
progress = await ben.person.progress(id, contract.id);
check(
  "Ben is number 2 and heard it from number 1",
  progress.state === "known" && progress.number === 2 && progress.heardFrom === 1,
);
check("Ben reads it", (await ben.person.read(id)) === text);
await checkMoved("the author gets 90%, Anna 10%", before, [900_000n, 100_000n, -PRICE]);
if (second.txHash) {
  const sent = await contract.server.getTransaction(second.txHash);
  if (sent.status === rpc.Api.GetTransactionStatus.SUCCESS) {
    console.log(
      `     network fee for Anna's answer: ${Number(sent.resultXdr.feeCharged) / 1e7} XLM`,
    );
  }
}

await refund;
console.log(failures === 0 ? "\nAll passed" : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
