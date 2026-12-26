import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { POSTING_FEE_USDC, usdcToAtomicUnits } from "@ink402/shared";
import { Asset, Networks } from "@stellar/stellar-sdk";
import { PostgresStore } from "../store.js";
import { WHISPER_CONTRACT_ROLE } from "../whisper.js";

/**
 * Deploy the whisper contract to testnet. Run `stellar contract build` in `contracts/` and
 * `deploy-splitter.ts` first. That script creates the treasury and the USDC contract.
 */
const WASM = fileURLToPath(
  new URL(
    "../../../../contracts/target/wasm32v1-none/release/ink402_whisper.wasm",
    import.meta.url,
  ),
);

const store = new PostgresStore();
const [relayer, treasury] = await Promise.all([
  store.getSystemAccount("relayer"),
  store.getSystemAccount("treasury"),
]);
if (!relayer || !treasury) throw new Error("Run deploy-splitter.ts first");

const token = new Asset("USDC", relayer.publicKey).contractId(Networks.TESTNET);
const output = execFileSync(
  "stellar",
  [
    ...["contract", "deploy", "--wasm", WASM, "--network", "testnet"],
    "--",
    ...["--token", token, "--treasury", treasury.publicKey],
    ...["--posting_fee", String(usdcToAtomicUnits(POSTING_FEE_USDC))],
  ],
  // The key goes in through the environment, so other programs can't see it in the process list.
  { encoding: "utf8", env: { ...process.env, STELLAR_ACCOUNT: relayer.secretKey } },
);
const contractId = output.trim().split(/\s+/).pop();
if (!contractId?.startsWith("C")) throw new Error(`Unexpected answer: ${output}`);

await store.saveSystemAccount({
  role: WHISPER_CONTRACT_ROLE,
  publicKey: contractId,
  secretKey: "n/a",
  creationTxHash: null,
});
console.log(`Whisper contract: https://stellar.expert/explorer/testnet/contract/${contractId}`);
process.exit(0);
