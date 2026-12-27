import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { Store } from "../store.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WASM_PATH = join(
  __dirname,
  "../../../../contracts/target/wasm32v1-none/release/ink402_passkey_account.wasm",
);

async function main() {
  if (!existsSync(WASM_PATH)) {
    throw new Error(
      `Missing compiled WASM at ${WASM_PATH}. Run "cd contracts && stellar contract build --package ink402-passkey-account" first.`,
    );
  }

  const store = new Store();
  const relayerRecord = await store.getSystemAccount("relayer");
  if (!relayerRecord) {
    throw new Error("Run create-treasury.ts first");
  }

  const relayerKeypair = Keypair.fromSecret(relayerRecord.secretKey);
  console.log("[upload-passkey-wasm] Uploading ink402_passkey_account.wasm to Stellar Testnet...");

  const wasmHash = execFileSync(
    "stellar",
    [
      "contract",
      "upload",
      "--wasm",
      WASM_PATH,
      "--network",
      "testnet",
      "--source-account",
      relayerKeypair.secret(),
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  )
    .trim()
    .split(/\s+/)
    .pop();

  if (!wasmHash || !/^[0-9a-f]{64}$/i.test(wasmHash)) {
    throw new Error(`Unexpected WASM hash from stellar upload: "${wasmHash}"`);
  }

  await store.saveSystemAccount({
    role: "wasm:passkey_account",
    publicKey: wasmHash,
    secretKey: "v2",
    creationTxHash: null,
  });

  console.log(`[upload-passkey-wasm] Uploaded PasskeyAccount WASM hash: ${wasmHash}`);
  process.exit(0);
}

main().catch((err) => {
  console.error("[upload-passkey-wasm] Error:", err);
  process.exit(1);
});
