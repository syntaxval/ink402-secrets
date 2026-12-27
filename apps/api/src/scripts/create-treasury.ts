import { execFileSync } from "node:child_process";
import { Horizon, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { Relayer } from "../relayer.js";
import { Store } from "../store.js";

/**
 * Create the server's wallets on testnet and the contract for its test USDC. Run this first. It's
 * safe to run again. The treasury receives the fees, and the server only needs its address. So it's
 * safest to set INK402_TREASURY_ADDRESS to a wallet that you hold the key to yourself.
 */
const ROLE = "treasury";
const horizon = new Horizon.Server(
  process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org",
);
const store = new Store();
const { keypair: relayer, testUsdc, usdcContractId } = await new Relayer(store).ready();

async function canReceiveUsdc(address: string) {
  const account = await horizon.loadAccount(address).catch(() => null);
  return account?.balances.some(
    (line) =>
      "asset_issuer" in line &&
      line.asset_code === testUsdc.getCode() &&
      line.asset_issuer === testUsdc.getIssuer(),
  );
}

async function createTreasury() {
  const treasury = Keypair.random();
  const address = treasury.publicKey();
  const account = await horizon.loadAccount(relayer.publicKey());
  const transaction = new TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: address }))
    .addOperation(Operation.createAccount({ destination: address, startingBalance: "0" }))
    .addOperation(Operation.changeTrust({ source: address, asset: testUsdc }))
    .addOperation(Operation.endSponsoringFutureReserves({ source: address }))
    .setTimeout(60)
    .build();
  transaction.sign(relayer, treasury);
  const { hash } = await horizon.submitTransaction(transaction);
  await store.saveSystemAccount({
    role: ROLE,
    publicKey: address,
    secretKey: treasury.secret(),
    creationTxHash: hash,
  });
}

const own = process.env.INK402_TREASURY_ADDRESS;
const current = await store.getSystemAccount(ROLE);
if (own && own !== current?.publicKey) {
  if (!(await canReceiveUsdc(own))) {
    throw new Error(
      `INK402_TREASURY_ADDRESS can't receive this server's USDC yet. Add a trustline to USDC:${testUsdc.getIssuer()} first.`,
    );
  }
  // The old one may still hold money, so keep its key.
  if (current) {
    await store.saveSystemAccount({ ...current, role: `${ROLE}:${current.publicKey}` });
  }
  await store.saveSystemAccount({
    role: ROLE,
    publicKey: own,
    secretKey: "n/a",
    creationTxHash: null,
  });
} else if (!current || !(await canReceiveUsdc(current.publicKey))) {
  await createTreasury();
}
console.log(`Treasury: ${(await store.getSystemAccount(ROLE))?.publicKey}`);

try {
  execFileSync(
    "stellar",
    [
      ...["contract", "asset", "deploy", "--network", "testnet"],
      ...["--asset", `${testUsdc.getCode()}:${testUsdc.getIssuer()}`],
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      // The key goes in through the environment, so other programs can't see it.
      env: { ...process.env, STELLAR_ACCOUNT: relayer.secret() },
    },
  );
} catch (err) {
  const reason = String((err as { stderr?: string }).stderr ?? err);
  if (!/already exists|ExistingValue/.test(reason)) throw new Error(reason);
}
console.log(`USDC contract: ${usdcContractId}`);
process.exit(0);
