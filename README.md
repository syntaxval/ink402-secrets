# ink402

Anonymous secrets for sale, paid with HTTP 402 in USDC on **Stellar**.

## Where this is going

This repo is a copy of the media version of ink402 and is being cut down to one idea: anonymous secrets, sold one reveal at a time. See [`docs/secrets-v1-spec.md`](./docs/secrets-v1-spec.md). The rest of this README still describes the media version.

## Architecture & Roadmap

See [`docs/architecture.md`](./docs/architecture.md) for the complete architecture, decisions log, and 4-milestone MVP roadmap.

## Workspace Layout

```text
apps/
  web/              # Vite + React 19 + Tailwind CSS v4 frontend & Live Testnet Demo
  api/              # Node + Hono + Zod + Drizzle x402 Resource Server
  mcp/              # Optional tool that lets an AI agent buy secrets
packages/
  shared/           # Shared Zod schemas, x402 types, pricing & catalog models
  signers/          # Unified AppSigner interface (SessionKey, Passkey, Ledger DMK)
  whisper/          # The whisper lock: secrets that the server can't read
docs/
  architecture.md   # Living architecture specification & decisions log
```

## Quick Start (Local Dev)

```bash
# 1. Start PostgreSQL (optional — API falls back to in-memory store if DATABASE_URL is unset)
docker compose up -d

# 2. Install dependencies
pnpm install

# 3. Run API + Web in parallel
pnpm dev
```

- **Web UI:** http://localhost:5273
- **API Server:** http://localhost:4120

## Scripts

- `pnpm dev` — Run `apps/api` and `apps/web` concurrently
- `pnpm test` — Run Vitest test suites across all packages
- `pnpm typecheck` — Run TypeScript typechecking across all packages
- `pnpm lint` — Run Biome lint & format checks
- `pnpm build` — Build all packages and apps

## Running a server for other people

Testnet only for now. The contracts still have known problems and nobody outside the project has reviewed them.

| Variable             | Meaning                                                                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `WEBAUTHN_RP_ID`     | Your domain, for example `secrets.example`. Sign-in messages name it, so set it before anyone else uses the server.                            |
| `ENTITLEMENT_SECRET` | A long random value. Without it, proofs of purchase stop working when the server restarts, and buyers have to sign in again.                   |
| `INK402_XLM_USD`     | The price of 1 XLM in dollars, for working out network fees. Without it, the server reads the price from Stellar's exchange.                   |
| `INK402_TRUST_PROXY` | Set to `1` only if a proxy you control adds the last `X-Forwarded-For` entry. Request limits then count the real visitor instead of the proxy. |

After pulling changes, run `pnpm --filter @ink402/api exec drizzle-kit push` to update the database.

### The server's wallets

The server creates two wallets on its first start and when you deploy the splitter.

- The **relayer** pays the network fees, so users don't need XLM. The server needs its key to do that.
- The **treasury** receives the 2% sale fee and the $0.02 posting fee. For notes it receives the network fees that authors and buyers pay. The server only needs its address.

Their keys are locked before they go into the database. The lock key is in `INK402_LOCK_KEY` (64 hex characters) or, without that, in `~/.ink402-secrets/lock-key`, which the server creates. Back it up, and don't store it next to database backups. Without it, nobody can open the wallets again. `INK402_LOCK_KEY_FILE` changes where the file is.

This protects the wallets if someone copies the database. It doesn't protect them from someone who controls the running server.

To keep the treasury key off the server completely, set `INK402_TREASURY_ADDRESS` to a wallet of your own before you run `deploy-splitter.ts`.

Keys saved by older versions are locked on the next start. Old backups may still contain the unlocked ones.

The server saves each payment before sending it to Stellar. If it stops halfway, it checks the payment again on the next start and gives the buyer their secret.

The notes at `/` are locked so that the server can't read them. See `docs/whisper-lock.md`. The old way of selling is still at `/old`, and whoever runs the server can read every secret that is sold there.

## The AI agent tool

`apps/mcp` lets an AI agent search, preview and buy. The website doesn't use it.

| Variable                | Default                 | Meaning                                                              |
| ----------------------- | ----------------------- | -------------------------------------------------------------------- |
| `INK402_API_URL`        | `http://localhost:4120` | The server to buy from                                               |
| `INK402_AGENT_SECRET`   | none                    | Secret key of the agent's own wallet. Keep only small amounts in it. |
| `INK402_MAX_PRICE_USDC` | `1.00`                  | The most one purchase may cost, tip included                         |
| `INK402_MAX_TOTAL_USDC` | `5.00`                  | The most the tool may spend until it restarts                        |
| `INK402_DOWNLOAD_DIR`   | `~/ink402-downloads`    | The only folder it saves to. It never replaces a file.               |

Agent budgets in a shared vault contract are switched off. The contract in `contracts/budget-vault` let anyone freeze or misuse deposits, so nothing calls it anymore.
