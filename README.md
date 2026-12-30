<p align="center">
  <a href="https://ink402.pages.dev"><img src="docs/images/banner.webp" alt="Sell a secret I can't read. Four folded paper notes, each sealed with an ink mark." width="100%"></a>
</p>

<h1 align="center">ink402 secrets</h1>

<p align="center">
  Sell a secret on a folded paper note. Strangers pay a few cents to open it.<br>
  The server that sells it can't read it.
</p>

<p align="center">
  <a href="https://ink402.pages.dev"><b>Try it</b></a> ·
  <a href="https://ink402.pages.dev/#/about"><b>What is this?</b></a> ·
  <a href="https://ink402.pages.dev/#/about/advanced"><b>How it's built</b></a> ·
  <a href="docs/whisper-lock.md"><b>The lock</b></a>
</p>

<p align="center">
  <a href="https://github.com/syntaxval/ink402-secrets/actions/workflows/ci.yml"><img src="https://github.com/syntaxval/ink402-secrets/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-4c6f62" alt="License: Apache 2.0"></a>
  <a href="https://ink402.pages.dev"><img src="https://img.shields.io/badge/live-ink402.pages.dev-141d3a" alt="Live at ink402.pages.dev"></a>
  <a href="https://stellar.expert/explorer/testnet/contract/CBJKHR4USGZWWY7GUVWDUQZHZIR25SIIY6LKTREF4EZF3CQAJWF7XYVE"><img src="https://img.shields.io/badge/Stellar-testnet-141d3a?logo=stellar&logoColor=white" alt="Stellar testnet"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Rust-Soroban-b9654f?logo=rust&logoColor=white" alt="Rust and Soroban">
  <img src="https://img.shields.io/badge/TypeScript-5268a8?logo=typescript&logoColor=white" alt="TypeScript">
  <img src="https://img.shields.io/badge/React_19-5268a8?logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/three.js-1d1d1f?logo=threedotjs&logoColor=white" alt="three.js">
  <img src="https://img.shields.io/badge/Cloudflare-b5803c?logo=cloudflare&logoColor=white" alt="Cloudflare">
</p>

> [!NOTE]
> This is an experiment with play money. It runs on Stellar's test network, and nobody outside the project has reviewed the contracts. Don't use it with real money.

## What it does

- **The server can't read what it sells.** Your browser locks the secret first. The server gets scrambled text and never the key.
- **Buyers become sellers.** Whoever bought a secret can pass it on to the next buyer, and keeps 10% of the price. It works while the author is asleep.
- **The contract checks a key it never sees.** It verifies the wrapped key on Stellar and pays the author in the same step. If no key arrives in time, the buyer gets the price back.
- **Nobody owns the contract.** It has no admin, no upgrade and no way for me to take the money out.
- **No email, no password, no coins to buy first.** Approve with Touch ID or a PIN. Twelve words bring back your account and every secret you wrote or bought.
- **Notes sell while the page is closed.** A push wakes a small worker in the seller's browser. It checks the payment on Stellar, wraps the key and sends it.

## The notes

Every secret is written on 3D paper that folds. There are twelve designs, drawn in code from a seed number, and three of them are rare. You don't pick one. You get dealt one.

<p align="center">
  <img src="docs/images/notes.webp" alt="The same secret dealt on different papers: night blue, washi, a banknote, graph paper and a map." width="100%">
</p>

<p align="center">
  <img src="docs/images/wall.webp" alt="The wall of sealed notes, with titles, prices and how many people already know." width="100%">
  <br><sub>The wall, filled with example notes. Every ink mark belongs to one account.</sub>
</p>

## How it works

<p align="center">
  <img src="docs/images/architecture.webp" alt="The browser sends locked text and signed orders to the server. The server sends transactions to Stellar and pays the network. The browser reads Stellar directly to check on the server." width="100%">
</p>

One sale, when the author's browser passes on the key:

```mermaid
sequenceDiagram
    participant A as Author
    participant S as Server
    participant C as Contract on Stellar
    participant B as Buyer
    A->>S: Scrambled text, signed order
    S->>C: seal() with lock, price, fingerprint
    B->>C: Compare price and fingerprint
    B->>S: Signed order to pay
    S->>C: ask() puts the price in the contract
    S-->>A: Someone paid
    A->>C: Check that they did
    A->>S: The key, wrapped for this buyer
    S->>C: tell() checks the wrapped key
    C->>A: The price, in the same step
    B->>C: Read the wrapped key
    Note over B: Unwrap it and open the text
```

### The lock

The key to a secret is a BLS signature, and the buyer gets it as a [verifiably encrypted signature](https://crypto.stanford.edu/~dabo/abstracts/aggreg.html) on the curve BLS12-381.

| Step                    |                                    |                                            |
| :---------------------- | :--------------------------------- | :----------------------------------------- |
| The author locks        | `V = s·G2` and `K = s·H(id)`       | V goes on Stellar. K stays in the browser. |
| The buyer asks          | `B = b·G2` and `W = b·G1`          | The price goes into the contract.          |
| Someone who knows wraps | `P = K + r·W` and `R = r·G1`       | Only the buyer can undo this.              |
| The contract checks     | `e(P, G2) = e(H(id), V) · e(R, B)` | True only if K is inside P.                |
| The buyer unwraps       | `K = P - b·R`                      | Now they can pass it on too.               |

You can run this on a secret of your own [on the site](https://ink402.pages.dev/#/about/advanced):

<p align="center">
  <img src="docs/images/lock.webp" alt="A text box with a secret, and below it what the server stores, what Stellar stores, what one buyer reads and what a stranger gets." width="100%">
</p>

### If the server cheats

| The server                                | What happens                                                                   |
| :---------------------------------------- | :----------------------------------------------------------------------------- |
| invents a buyer                           | The seller's browser looks for the payment on Stellar and doesn't answer.      |
| shows a wrong price or another text       | The buyer's browser compares both with Stellar and doesn't pay.                |
| keeps a wrapped key for itself            | It can read that one secret. The seller's browser notices and stops answering. |
| hands out an account that it can open too | The browser checks the account's code and keys on Stellar and refuses it.      |
| sends a changed website                   | **This works.** You have to trust the page you load, or run your own.          |

A script tries the first four on the test network. [The lock's own page](docs/whisper-lock.md) has the full list, the costs and what is still unsolved.

## Run it

You need Node 24, pnpm, Rust and the [Stellar CLI](https://developers.stellar.org/docs/tools/cli).

```bash
pnpm install
(cd contracts && stellar contract build)

# Makes wallets, keys and a contract on the test network. You need this once.
pnpm --filter @ink402/api set-up local

pnpm dev
```

Open http://localhost:5273. To buy your own secret, open it in a private window too. The keys are in `~/.ink402-secrets`, outside this folder.

`pnpm test`, `pnpm typecheck`, `pnpm lint` and `pnpm build` do what they say. `cargo test` in `contracts` tests the contracts.

To put it online for other people, read [Running your own](docs/running-your-own.md). It fits in Cloudflare's free plan.

## What is in here

| Folder                                                   |                                                                         |
| :------------------------------------------------------- | :---------------------------------------------------------------------- |
| [`contracts/whisper`](contracts/whisper)                 | Holds a buyer's money until the right key arrives. Rust, Soroban        |
| [`contracts/passkey-account`](contracts/passkey-account) | Everyone's account. It accepts passkeys and the 12 words. Rust, Soroban |
| [`packages/whisper`](packages/whisper)                   | The lock, in the browser                                                |
| [`packages/signers`](packages/signers)                   | Passkeys and signatures                                                 |
| [`packages/shared`](packages/shared)                     | Prices and limits                                                       |
| [`apps/web`](apps/web)                                   | The website. React, three.js, Vite                                      |
| [`apps/api`](apps/api)                                   | The server. Hono, Drizzle and one Cloudflare Durable Object             |

## Where it comes from

This started as a copy of [ink402 originals](https://github.com/syntaxval/ink402-originals), my shop for photos, films and recipes on Stellar, where every copy is signed for its buyer. The history here shows how one became the other. The tag [`media-platform-final`](https://github.com/syntaxval/ink402-secrets/tree/media-platform-final) is the last commit they share, and [this comparison](https://github.com/syntaxval/ink402-secrets/compare/media-platform-final...main) shows everything that changed since.

## License

[Apache 2.0](LICENSE). The handwriting fonts have [their own licenses](apps/web/src/notes/fonts/LICENSE.txt).

Made by [syntaxval](https://github.com/syntaxval).
