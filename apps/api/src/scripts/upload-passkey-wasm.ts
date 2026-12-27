import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WALLET_CODE_HASH } from "@ink402/whisper";
import { Store } from "../store.js";

/**
 * Put the wallet's code on testnet. Run `stellar contract build` in `contracts/` and
 * `create-treasury.ts` first.
 */
const WASM = fileURLToPath(
  new URL(
    "../../../../contracts/target/wasm32v1-none/release/ink402_passkey_account.wasm",
    import.meta.url,
  ),
);
const hash = createHash("sha256").update(readFileSync(WASM)).digest("hex");
if (hash !== WALLET_CODE_HASH) {
  throw new Error(
    `The website only accepts wallets with the code ${WALLET_CODE_HASH}, and this is ${hash}. If you changed the contract or built it with other versions of Rust or the Stellar CLI, put the new value in WALLET_CODE_HASH in packages/whisper/src/wallet.ts.`,
  );
}

const relayer = await new Store().getSystemAccount("relayer");
if (!relayer) throw new Error("Run create-treasury.ts first");
execFileSync("stellar", ["contract", "upload", "--wasm", WASM, "--network", "testnet"], {
  stdio: ["ignore", "ignore", "inherit"],
  // The key goes in through the environment, so other programs can't see it.
  env: { ...process.env, STELLAR_ACCOUNT: relayer.secretKey },
});
console.log(`Uploaded the wallet's code ${hash}`);
process.exit(0);
