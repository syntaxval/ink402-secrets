# ink402

Anonymous secrets for sale on **Stellar**. A secret is a folded paper note. Its author sets the price, and only the people who pay can open it.

The author's browser locks each secret before it sends it. The server stores only scrambled text, so whoever runs it can't read a secret without buying it. [`docs/whisper-lock.md`](./docs/whisper-lock.md) explains how that works, what it costs and what it can't do.

It runs on Stellar's test network with test money.

## What is in here

```text
apps/
  web/              # The website: Vite, React and three.js
  api/              # The server: Hono, Drizzle and a Cloudflare Durable Object
packages/
  shared/           # Prices and limits that the website and the server share
  signers/          # Passkeys and the signatures that a wallet accepts
  whisper/          # The whisper lock
contracts/
  whisper/          # Holds a buyer's money until the key arrives
  passkey-account/  # The wallet
docs/
  whisper-lock.md   # How selling a secret works
```

## Set it up

You need Node, pnpm, Rust and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli).

```bash
# 1. Install the packages and build the contracts
pnpm install
(cd contracts && stellar contract build)

# 2. Make the server's wallets, keys and contract on the test network. You need this once.
pnpm --filter @ink402/api set-up local

# 3. Start the website and the server
pnpm dev
```

- **Web UI:** http://localhost:5273
- **API Server:** http://localhost:4120

The keys are in `~/.ink402-secrets`, outside this folder. The local database is in `apps/api/.wrangler`.

## Scripts

- `pnpm dev` starts the website and the server.
- `pnpm test` runs the tests.
- `pnpm typecheck` checks the types.
- `pnpm lint` checks the style.
- `pnpm build` builds everything.

## Running it for other people

Testnet only for now. Nobody outside the project has reviewed the contracts.

It runs on a free Cloudflare account. The website is a Pages project. The server is a Worker with one Durable Object, which holds the database. Visitors reach it only through the website, at `/api`.

```bash
# 1. Make the wallets, keys and contract. Use the address people will type.
pnpm --filter @ink402/api set-up production https://your-project.pages.dev

# 2. Upload the server, then its keys
cd apps/api
pnpm ship --secrets-file ~/.ink402-secrets/production.env

# 3. Build and upload the website
cd ../web
pnpm build
pnpm ship
```

`set-up production` writes the contract's address to `apps/web/.env.production`. It is part of the page and isn't a secret, so commit it. Without it, the page doesn't build.

Things to know:

- **Passkeys belong to the address.** If the site moves to another domain, existing passkeys stop working there. The 12 words still work.
- **Stellar wipes its test network about four times a year.** All wallets, notes and money are gone then. Then delete the old server and its database with `wrangler delete` in `apps/api`, delete `production.env`, and run every step again.
- **The free plan has daily limits.** It takes 100,000 requests a day from everyone together. An open page with a wallet makes about 700 an hour, so that is about 140 hours of open pages a day. After that the site stops until midnight UTC. It doesn't cost anything.
- **Limits per visitor and hour:** 10 new wallets, 20 notes and 60 purchases. For everyone together it is 300, 500 and 1,000. They protect the wallet that pays the network fees.

### Messages and reports

Visitors can write to you on the contact page and report a note. Nothing tells you that something came in, so look regularly.

```bash
pnpm --filter @ink402/api inbox production
pnpm --filter @ink402/api inbox production delete NUMBER
pnpm --filter @ink402/api inbox production take-down NOTE_ID
```

You can't open a note yourself. Someone who knows it can show it to you in their report, and then the inbox prints what it says. `take-down` hides a note and stops its sale. People who already bought it keep it. The server deletes messages after 90 days.

### The server's wallets

`set-up` creates two wallets.

- The **relayer** pays the network fees, so users don't need XLM. The server needs its key to do that. Eight more accounts, worked out from the same key, take turns so that several people can pay at once.
- The **treasury** receives the network fees that authors and buyers pay. The server only knows its address. Its key stays on your computer, in `production.treasury-key`. Never upload it.

Back up `~/.ink402-secrets`. Without it, nobody can get at the treasury's money.
