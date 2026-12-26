import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PostgresStore } from "../store.js";

/**
 * Pay Stellar to keep the code of our contracts for 60 days from now. Run it after deploying, and
 * then once a month. Without the code nobody can use their wallet, buy or sell. People pay for
 * their own storage, but the code is shared, so that part is ours.
 */
const LEDGERS = 60 * 17_280;
const store = new PostgresStore();
const relayer = await store.getSystemAccount("relayer");
if (!relayer) throw new Error("Run deploy-splitter.ts first");

for (const name of ["passkey_account", "whisper", "splitter"]) {
  const wasm = fileURLToPath(
    new URL(
      `../../../../contracts/target/wasm32v1-none/release/ink402_${name}.wasm`,
      import.meta.url,
    ),
  );
  execFileSync(
    "stellar",
    [
      ...["contract", "extend", "--wasm", wasm, "--durability", "persistent"],
      ...["--ledgers-to-extend", String(LEDGERS), "--network", "testnet"],
    ],
    {
      stdio: ["ignore", "ignore", "inherit"],
      // The key goes in through the environment, so other programs can't see it.
      env: { ...process.env, STELLAR_ACCOUNT: relayer.secretKey },
    },
  );
  console.log(`Paid for the code of ${name}`);
}
process.exit(0);
