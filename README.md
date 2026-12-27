# ink402

Anonymous secrets for sale on **Stellar**. A secret is a folded paper note. Its author sets the price, and only the people who pay can open it.

The author's browser locks each secret before it sends it. The server stores only scrambled text, so whoever runs it can't read a secret without buying it. [`docs/whisper-lock.md`](./docs/whisper-lock.md) explains how that works, what it costs and what it can't do.

It runs on Stellar's test network with test money.

## What is in here

```text
apps/
  web/              # The website: Vite, React and three.js
  api/              # The server: Hono, Drizzle and PostgreSQL
packages/
  shared/           # Prices and limits that the website and the server share
  signers/          # Passkeys and the signatures that a wallet accepts
  whisper/          # The whisper lock
contracts/
  whisper/          # Holds a buyer's money until the key arrives
  passkey-account/  # The wallet
  auction/          # Not used
  budget-vault/     # Not used. It has known problems.
docs/
  whisper-lock.md   # How selling a secret works
```

The other files in `docs/` describe older versions.

## Set it up

You need Node, pnpm, Docker, Rust and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli).

```bash
# 1. Start PostgreSQL and install the packages
docker compose up -d
pnpm install

# 2. Create the tables, the server's wallets and the contracts. You need this once.
pnpm --filter @ink402/api exec drizzle-kit push
(cd contracts && stellar contract build)
pnpm --filter @ink402/api exec tsx src/scripts/create-treasury.ts
pnpm --filter @ink402/api exec tsx src/scripts/upload-passkey-wasm.ts
pnpm --filter @ink402/api exec tsx src/scripts/deploy-whisper.ts
pnpm --filter @ink402/api exec tsx src/scripts/pay-code-rent.ts

# 3. Start the website and the server
pnpm dev
```

- **Web UI:** http://localhost:5273
- **API Server:** http://localhost:4120

## Scripts

- `pnpm dev` starts the website and the server.
- `pnpm test` runs the tests.
- `pnpm typecheck` checks the types.
- `pnpm lint` checks the style.
- `pnpm build` builds everything.

## Running a server for other people

Testnet only for now. The contracts still have known problems and nobody outside the project has reviewed them.

| Variable             | Meaning                                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBAUTHN_RP_ID`     | Your domain, for example `secrets.example`. Passkeys belong to it, so set it before anyone else uses the server. Changing it later makes existing passkeys useless. |
| `INK402_XLM_USD`     | The price of 1 XLM in dollars, for working out network fees. Without it, the server reads the price from Stellar's exchange.                                        |
| `INK402_TRUST_PROXY` | Set to `1` only if a proxy you control adds the last `X-Forwarded-For` entry. Request limits then count the real visitor instead of the proxy.                      |

After pulling changes, run `pnpm --filter @ink402/api exec drizzle-kit push` to update the database.

### The server's wallets

`create-treasury.ts` creates two wallets.

- The **relayer** pays the network fees, so users don't need XLM. The server needs its key to do that.
- The **treasury** receives the network fees that authors and buyers pay. The server only needs its address.

Their keys are locked before they go into the database. The lock key is in `INK402_LOCK_KEY` (64 hex characters) or, without that, in `~/.ink402-secrets/lock-key`, which the server creates. Back it up, and don't store it next to database backups. Without it, nobody can open the wallets again. `INK402_LOCK_KEY_FILE` changes where the file is.

This protects the wallets if someone copies the database. It doesn't protect them from someone who controls the running server.

To keep the treasury key off the server completely, set `INK402_TREASURY_ADDRESS` to a wallet of your own before you run `create-treasury.ts`.

Keys saved by older versions are locked on the next start. Old backups may still contain the unlocked ones.
