import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WALLET_CODE_HASH } from "@ink402/whisper";
import {
  Keypair,
  Networks,
  NotFoundError,
  Operation,
  rpc,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { generateVAPIDKeys } from "web-push";
import { laneKeys, Relayer, SOROBAN_RPC_URL, testUsdc } from "../relayer.js";

/**
 * Create the server's wallets and contracts on testnet. It's safe to run again, because it only
 * makes what is missing. Run `stellar contract build` in `contracts/` first.
 *
 *   pnpm --filter @ink402/api set-up local
 *   pnpm --filter @ink402/api set-up production https://your.site
 */
const [name, site] = process.argv.slice(2);
if (!name || !/^[a-z-]+$/.test(name)) throw new Error("Name it, for example: set-up local");

/** Outside the project folder, so it can't end up in a commit. */
const FOLDER = process.env.INK402_KEYS_FOLDER ?? join(homedir(), ".ink402-secrets");
const FILE = join(FOLDER, `${name}.env`);
/** The server only needs the treasury's address, so its key is in another file. */
const TREASURY_FILE = join(FOLDER, `${name}.treasury-key`);

mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
const settings = new Map<string, string>(
  existsSync(FILE)
    ? readFileSync(FILE, "utf8")
        .split("\n")
        .filter((line) => line.includes("="))
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])
    : [],
);

/** Save every step, so that nothing is lost if a later one fails. */
function save(key: string, value: string) {
  settings.set(key, value);
  const lines = [...settings].map(([setting, saved]) => `${setting}=${saved}\n`);
  writeFileSync(FILE, lines.join(""), { mode: 0o600 });
}

const server = new rpc.Server(SOROBAN_RPC_URL);

async function exists(address: string): Promise<boolean> {
  return server.getAccount(address).then(
    () => true,
    (err) => {
      // Any other failure says nothing, and then this must not make a new wallet.
      if (err instanceof NotFoundError || /not found/i.test(String(err))) return false;
      throw err;
    },
  );
}

async function send(
  operations: Parameters<TransactionBuilder["addOperation"]>[0][],
  by: Keypair[],
) {
  const [payer] = by;
  if (!payer) throw new Error("Someone has to pay");
  const builder = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  });
  for (const operation of operations) builder.addOperation(operation);
  const transaction: Transaction = builder.setTimeout(60).build();
  transaction.sign(...by);
  const sent = await server.sendTransaction(transaction);
  const result = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (result.status !== "SUCCESS") throw new Error(`The transaction failed (${sent.hash})`);
}

const wasm = (contract: string) =>
  fileURLToPath(
    new URL(
      `../../../../contracts/target/wasm32v1-none/release/ink402_${contract}.wasm`,
      import.meta.url,
    ),
  );

function stellar(args: string[]): string {
  return execFileSync("stellar", ["contract", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // The key goes in through the environment, so other programs can't see it.
    env: { ...process.env, STELLAR_ACCOUNT: relayer.secret() },
  }).trim();
}

// The relayer pays the network fees, and gives out the test money.
const relayer = Keypair.fromSecret(
  settings.get("INK402_RELAYER_SECRET") ?? Keypair.random().secret(),
);
save("INK402_RELAYER_SECRET", relayer.secret());
if (!(await exists(relayer.publicKey()))) {
  const response = await fetch(`https://friendbot.stellar.org?addr=${relayer.publicKey()}`);
  if (!response.ok) throw new Error(`The test faucet said no (${response.status})`);
  // Testnet was wiped, or this is new. Either way there are no contracts yet.
  settings.delete("INK402_CONTRACT");
}
console.log(`Relayer: ${relayer.publicKey()}`);

const lanes = laneKeys(relayer);
const found = await Promise.all(lanes.map((lane) => exists(lane.publicKey())));
const missing = lanes.filter((_, index) => !found[index]);
if (missing.length > 0) {
  await send(
    missing.map((lane) =>
      Operation.createAccount({ destination: lane.publicKey(), startingBalance: "2" }),
    ),
    [relayer],
  );
}
console.log(`Accounts that take turns: ${lanes.length}`);

// The treasury receives the fees that people pay.
const usdc = testUsdc(relayer);
let treasury = settings.get("INK402_TREASURY");
if (!treasury || !(await exists(treasury))) {
  const keypair = existsSync(TREASURY_FILE)
    ? Keypair.fromSecret(readFileSync(TREASURY_FILE, "utf8").trim())
    : Keypair.random();
  writeFileSync(TREASURY_FILE, `${keypair.secret()}\n`, { mode: 0o600 });
  treasury = keypair.publicKey();
  await send(
    [
      Operation.createAccount({ destination: treasury, startingBalance: "2" }),
      Operation.changeTrust({ source: treasury, asset: usdc }),
    ],
    [relayer, keypair],
  );
  save("INK402_TREASURY", treasury);
}
console.log(`Treasury: ${treasury}`);

const token = usdc.contractId(Networks.TESTNET);
try {
  const asset = `${usdc.getCode()}:${usdc.getIssuer()}`;
  stellar(["asset", "deploy", "--network", "testnet", "--asset", asset]);
} catch (err) {
  const reason = String((err as { stderr?: string }).stderr ?? err);
  if (!/already exists|ExistingValue/.test(reason)) throw new Error(reason);
}
console.log(`Test USDC: ${token}`);

const walletCode = createHash("sha256")
  .update(readFileSync(wasm("passkey_account")))
  .digest("hex");
if (walletCode !== WALLET_CODE_HASH) {
  throw new Error(
    `The website only accepts wallets with the code ${WALLET_CODE_HASH}, and this is ${walletCode}. If you changed the contract or built it with other versions of Rust or the Stellar CLI, put the new value in WALLET_CODE_HASH in packages/whisper/src/wallet.ts.`,
  );
}
const code = await server.getLedgerEntries(
  xdr.LedgerKey.contractCode(
    new xdr.LedgerKeyContractCode({ hash: Buffer.from(WALLET_CODE_HASH, "hex") }),
  ),
);
if (code.entries.length === 0) {
  stellar(["upload", "--wasm", wasm("passkey_account"), "--network", "testnet"]);
}
if (!settings.get("INK402_CONTRACT")) {
  const contractId = stellar([
    ...["deploy", "--wasm", wasm("whisper"), "--network", "testnet"],
    ...["--", "--token", token],
  ])
    .split(/\s+/)
    .pop();
  if (!contractId?.startsWith("C")) throw new Error(`Unexpected answer: ${contractId}`);
  save("INK402_CONTRACT", contractId);
}
const contractId = settings.get("INK402_CONTRACT") ?? "";
await new Relayer(relayer).keepCode(contractId);
console.log(`Whisper contract: ${contractId}`);
// The page only pays into this contract. `vite` reads it from here, and it isn't a secret.
if (name === "local" || name === "production") {
  const mode = name === "local" ? "development" : "production";
  const page = fileURLToPath(new URL(`../../../web/.env.${mode}`, import.meta.url));
  writeFileSync(name === "local" ? `${page}.local` : page, `VITE_INK402_CONTRACT=${contractId}\n`);
}

if (!settings.get("INK402_PUSH_PRIVATE")) {
  const { publicKey, privateKey } = generateVAPIDKeys();
  save("INK402_PUSH_PUBLIC", publicKey);
  save("INK402_PUSH_PRIVATE", privateKey);
}
if (!settings.get("INK402_ADMIN_KEY")) {
  save("INK402_ADMIN_KEY", randomBytes(32).toString("base64url"));
}
if (site || !settings.get("INK402_PUSH_CONTACT")) {
  save("INK402_PUSH_CONTACT", site ?? "https://example.com");
}
console.log(`\nSaved in ${FILE}. Back up this folder, and keep it private.`);
