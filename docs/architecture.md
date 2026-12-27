# `ink402` — Permissionless x402 Content, Autographs & Ledger-Governed Budgets on Stellar

> This describes an older version of ink402. [`whisper-lock.md`](./whisper-lock.md) describes what the app does now.

> [!NOTE]
> Living design notebook. We'll evolve this as we explore technical "fractals" and move it into a fresh repository's `docs/` folder once the concept and stack solidify.

> [!WARNING]
> This describes the original media version. Agent budgets and the budget vault are switched off. See the README for what runs today.

---

## 1. Core Vision

A **permissionless, HTTP-native paywall and micropayment platform** built on **Stellar + x402 + Ledger**:

- **Creators (Supply):** Publish recipes, articles, breaking-news photos, datasets, or APIs behind an instant `HTTP 402 Payment Required` paywall priced in **USDC** (fixed or dynamic/auction pricing). No payment processor gatekeeping, no 30¢ card fees, ~5-second finality.
- **Buyers — Humans & AI Agents (Demand):**
  - **Humans** can unlock content in a browser without needing XLM for gas (gasless via Facilitator / sponsored fees).
  - **AI Agents** can hit the exact same URL, parse the `402` challenge, pay autonomously within a **Ledger-approved on-chain budget**, and receive the content in one round trip.
- **Ledger Hardware Governance:** A user's **Ledger** acts as the cold root authority — approving bounded spending budgets (session keys / smart-account policies) for agents or browser sessions, and stepping in for direct hardware confirmation on high-value purchases.

---

## 2. End-to-End Architecture (High-Level)

```mermaid
flowchart LR
    subgraph Buyers["Buyers (Demand)"]
        Human["Human Browser<br/>(Passkey / Freighter / Ledger)"]
        Agent["AI Agent / CLI<br/>(Scoped Session Key)"]
        Ledger["Ledger Hardware Wallet<br/>(WebHID / DMK Root Signer)"]
    end

    subgraph Platform["Creator Platform (Supply)"]
        Server["Resource Server<br/>(HTTP 402 Paywall + Content)"]
        DB["Metadata & Content Store<br/>(Previews, Pricing, Receipts)"]
    end

    subgraph Settlement["Stellar x402 Settlement Layer"]
        Facilitator["x402 Facilitator<br/>(Verify + Gas-Sponsored Settle)"]
        USDC["Circle USDC<br/>(Stellar Asset Contract)"]
        Vault["Soroban Budget Vault<br/>(Spend Limits & Session Keys)"]
    end

    Ledger -->|"1. Approve Budget Policy"| Vault
    Human -->|"GET /recipe/banana-cake"| Server
    Agent -->|"GET /recipe/banana-cake"| Server
    Server <--> DB
    Server -->|"2. 402 PAYMENT-REQUIRED"| Human
    Server -->|"2. 402 PAYMENT-REQUIRED"| Agent
    Agent -->|"3. Retry + PAYMENT-SIGNATURE"| Server
    Human -->|"3. Retry + PAYMENT-SIGNATURE"| Server
    Server -->|"4. POST /settle"| Facilitator
    Facilitator -->|"5. Sponsored Tx (~5s)"| Vault
    Vault -->|"6. Enforce Cap & Transfer"| USDC
```

---

## 3. The HTTP 402 Payment Loop

```mermaid
sequenceDiagram
    participant C as Client (Human or Agent)
    participant S as Creator Resource Server
    participant F as x402 Facilitator
    participant N as Stellar / Soroban

    C->>S: GET /content/banana-cake
    S-->>C: 402 Payment Required (PAYMENT-REQUIRED: 0.50 USDC, payTo, network)
    Note over C: Signs Soroban Auth Entry<br/>(within Ledger-approved budget<br/>or directly via Ledger/Passkey)
    C->>S: GET /content/banana-cake (PAYMENT-SIGNATURE header)
    S->>F: POST /settle (signed auth entry + payment terms)
    F->>N: Submit gas-sponsored Soroban tx
    N-->>F: Ledger closed (~5s) + tx hash
    F-->>S: Settlement confirmed
    S-->>C: 200 OK (PAYMENT-RESPONSE receipt + full content)
```

---

## 4. Open "Fractals" (Topics to Explore Deeply)

We'll unpack these one by one as we go:

| #     | Fractal                                   | Key Question                                                                                                                                                        | Status                                                                                                   |
| :---- | :---------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------- |
| **1** | **Regular-User Key Management**           | How does a non-crypto user buy a \$0.50 banana cake recipe without managing seed phrases, XLM reserves, or a Ledger?                                                | **Decided** (Passkey Smart Account + Pre-loaded USDC Pocket + Testnet Demo)                              |
| **2** | **Soroban Budget Vault & Session Keys**   | How does a Ledger approve an on-chain spending policy (daily cap, per-tx cap, expiry) that an AI agent can spend from autonomously via x402?                        | **Decided** (OZ ContextRules + `SpendingLimit` Policy + `__check_auth`)                                  |
| **3** | **Ledger WebHID / DMK + Soroban Signing** | How do we give users clean, trustworthy signing UX on Ledger when Soroban calls require hash signing?                                                               | **Decided** (Ledger DMK + custom TS `LedgerDmkSigner` behind `AppSigner`)                                |
| **4** | **x402 Facilitator Trust & Architecture** | Use OpenZeppelin's hosted Stellar Facilitator or run our own? What about replay protection, latency, and "verify vs. settle" timing?                                | **Decided** (Pluggable `FACILITATOR_URL`, OZ Hosted for MVP, sync `/settle`)                             |
| **5** | **Content Delivery & Pricing Models**     | Fixed micropayments vs. dynamic/auction pricing (e.g., journalists/photos), watermarking previews, and re-accessing already-purchased content without paying twice. | **Decided** (Entitlement JWTs + Private Storage/Previews + Fixed/Dynamic/Dutch MVP, English Auctions v2) |
| **6** | **Platform Economics & Sustainability**   | How does `ink402` collect a fractional operating fee without taking custody of creator funds?                                                                       | **Decided** (`Ink402Splitter` atomic split + Dynamic Anti-Greed Fee + Tips/Passes)                       |

---

## 5. Interactive Testnet Demo Mode (First-Touch Experience)

A built-in **Testnet Sandbox** so _anyone_ (human or AI agent) can experience the full x402 flow in seconds without real money or a Ledger:

- **Zero-Friction Provisioning:** Clicking _"Try Live Demo"_ provisions an isolated per-visitor Testnet account (Passkey Smart Account or ephemeral browser key) pre-funded with e.g. **5 Testnet USDC** via a rate-limited Testnet treasury/faucet (avoiding concurrency/drain issues of a single shared account).
- **Multi-Media Paywall Showcase:**
  - **\$0.10 USDC** — Text / Recipe (_"The Legendary Banana Cake"_)
  - **\$0.50 USDC** — High-Res Unwatermarked Photo (watermarked preview → full image)
  - **\$1.00 USDC** — Structured JSON / Agent API endpoint (with a live HTTP `402` → `PAYMENT-SIGNATURE` → `200 OK` + Stellar Explorer tx link inspector)
- **Optional Hardware Toggle:** Visitors who _do_ own a Ledger can toggle _"Sign with Ledger"_ to test real hardware signing on Testnet.
- **Core Value Props Highlighted:** Permissionless, pseudonymous/anonymous, near-zero fees (gas-sponsored), ~5s finality, and always-available USDC on/off-ramps (SEP-24 anchors / card on-ramps) for both creators and buyers.

---

## 6. Decisions Log

1. **Unified Account Model (Fractal #1):** Adopt **OpenZeppelin Soroban Smart Accounts (`smart-account-kit`)** so one contract architecture supports the full progressive security ladder:
   - _Casual Buyers:_ 1-tap **WebAuthn Passkeys (`secp256r1`)** + pre-loaded USDC pocket balance + gas-sponsored transactions.
   - _Power Users / Creators:_ Add **Ledger** as root admin/guardian (or connect BYO wallets like Freighter).
   - _AI Agents:_ Attach **policy-bounded session keys** approved by the owner's Ledger/Passkey.
2. **Demo Strategy:** Ship an interactive **Testnet Demo Mode** with per-visitor auto-funded Testnet accounts showcasing multiple media types + live x402 header/settlement inspection.
3. **Budget & Session Governance (Fractal #2):** Use **OpenZeppelin Smart Account `ContextRules` + `SpendingLimit` Policy** natively enforced via Soroban `__check_auth` (Rule 0 = Ledger/Passkey root admin; Rule 1 = Agent/session key scoped strictly to `USDC_SAC` transfers under a rolling cap, with optional custom stacked policies for per-tx caps/expiry).
4. **Signer Architecture & Ledger Integration (Fractal #3):** Define a clean internal `AppSigner` TypeScript interface (`getAddress`, `signAuthEntry`, `signTransaction`) with 4 swappable implementations: `PasskeySigner`, **`LedgerDmkSigner`** (custom ~150-line TS APDU wrapper on Ledger DMK + WebHID using `signSorobanAuthorization`), `SessionKeySigner`, and optional `FreighterSigner`. Always wake/verify Ledger readiness _before_ generating short-lived Soroban auth windows, and feature-detect `navigator.hid`.
5. **Facilitator & Settlement (Fractal #4):** Keep `FACILITATOR_URL` pluggable via standard x402 HTTP endpoints (`/supported`, `/verify`, `/settle`). Start with Hosted OpenZeppelin Facilitator for MVP velocity (zero channel-account ops), default to **synchronous `/settle`** (~5s finality, zero double-spend risk), and enforce two-layer replay protection (on-chain Soroban nonce + Resource Server DB receipt table).
6. **Content Delivery, Re-Access & Pricing (Fractal #5):** Support per-item **Unlock Once** (permanent entitlement stored in Postgres + signed Entitlement JWT cookie/header, recoverable cross-device via wallet signature) and **Pay-Per-Call** modes. Store full media privately behind auto-generated public previews (`sharp` watermarks, text teasers, JSON schemas) + short-lived signed delivery URLs. Ship **Fixed + Dynamic/Dutch-Auction** pricing in MVP, with **Soroban Exclusive English Auctions** planned for v2.
7. **Agent Interface (HTTP + MCP + Optional CLI):** Expose public catalog search & preview endpoints over standard HTTP (plus `llms.txt` / OpenAPI), and ship a thin **MCP Server** (and optional CLI) over a shared TypeScript x402 buyer client so AI agents can search, preview, and autonomously purchase within their Ledger-approved budget.
8. **Downloadable Ownership & Two-Layer "Autographs" (Buyer-Bound Forensics):** Purchased files are **downloadable** ("you bought it, it's yours") and dynamically stamped on unlock with a two-layer **Autograph**:
   - _Layer 1 — Exact Integrity & Provenance:_ Track dual hashes (`original_sha256` on creator upload + `autographed_sha256` on buyer delivery) + signed C2PA/provenance metadata linking `(creator_address, buyer_address, tx_hash, license)`.
   - _Layer 2 — Forensic Traceability (SynthID-style, in from the start):_ Embed a compact **64–100 bit `autograph_id`** invisibly into high-value media using neural perceptual watermarking (**TrustMark** ONNX for images/video frames, **AudioSeal** for audio) that survives cropping, re-compression, and metadata stripping — mapping back to the exact on-chain Stellar `tx_hash` & buyer in Postgres.
   - _Text / Recipes:_ Longer works (essays, short stories) use subtle text fingerprinting; cheap short items (e.g. \$0.50 banana cake recipe) use lightweight metadata autographs.
9. **Platform Economics, Donations & Anti-Greed Treasury (Fractal #6):**
   - **Atomic Non-Custodial Split (`Ink402Splitter`):** ~60-line Soroban contract splits every payment atomically (`Creator` + `ink402_treasury`) in one 5-second transaction with a hard on-chain fee ceiling (`MAX_FEE_BPS = 500`, max 5% — rug-pull proof by code).
   - **Dynamic Anti-Greed Fee:** Fractional fee starts small (e.g., ~1–2.5%) to cover operating costs + gas and **scales _down_ automatically as platform volume grows** (e.g., toward 0.5%–1%), transparently funding both **Infra/Gas** (including auto-swapping USDC → XLM on Stellar's DEX for Facilitator gas) and a transparent **Maintainer Stipend** for building & sustaining `ink402`.
   - **Patreon-Style Support Built In:** The exact same primitives natively support **Direct Tips/Donations**, **Pay-What-You-Want** unlocks (minimum `402` price + optional fan tip), and **Time-Based Creator Passes** (e.g., 30-day all-access entitlement to a creator's bonus content — no credit-card lock-in, no 10–30% Web2 cut).

---

## 7. Tech Stack & Hosting Architecture (Cost-Optimized)

- **Monorepo:** `pnpm` workspaces (`apps/web`, `apps/api`, `apps/mcp`, `packages/signers`, `packages/shared`, `services/autograph`, `contracts/`).
- **Web (`apps/web`):** Vite + React 19 + TypeScript + Tailwind CSS v4 + TanStack Router & Query.
- **API (`apps/api`):** Node 22 + Hono + TypeScript + Zod + PostgreSQL (Drizzle ORM) + S3-compatible client (local disk/MinIO in dev → Cloudflare R2 in prod).
- **Autograph Sidecar (`services/autograph`):** Python (`uv` + FastAPI) orchestrating C++/Rust engines (`TrustMark` ONNX, `AudioSeal`, `FFmpeg`, `c2pa`), running speculatively in parallel with Stellar `/settle` (~5s) and evolving to A/B pre-segmented video assembly for large videos.
- **Smart Contracts (`contracts/`):** Rust + `stellar-cli` (only when adding custom stacked Soroban `Policy` contracts or v2 Exclusive English Auctions).
- **Testing & CI:** Vitest + Biome + GitHub Actions CI from day 1.
- **Target Hosting Budget (~€0–€5/mo MVP):**
  - **Local Dev:** €0 (`docker compose` for Postgres + Autograph sidecar + local storage).
  - **Production MVP:** Cloudflare Pages (**€0**) + Cloudflare R2 (**€0** up to 10 GB, \$0 egress) + single Hetzner Cloud Docker box (~€4.50/mo) running `apps/api` + `services/autograph` + `postgres` (with nightly `pg_dump` to R2; or portable to Fly.io anytime).

---

## 8. Phased MVP Milestone Roadmap

### Milestone 1: Monorepo Scaffold + Live Testnet x402 Loop

- Initialize `ink402` `pnpm` monorepo (`apps/web`, `apps/api`, `packages/shared`, `packages/signers`) with Vitest, Biome, `docker-compose.yml` (Postgres), Drizzle ORM migrations, and GitHub Actions CI.
- Build `apps/api` (Hono + Zod + `@x402/stellar` + Hosted OpenZeppelin Testnet Facilitator) with Entitlement receipts (`Unlock Once` & `Pay-Per-Call`) and 3 seeded demo items (\$0.10 Banana Cake Recipe, \$0.50 High-Res Photo, \$1.00 JSON Dataset).
- Build `apps/web` (Vite + React 19 + Tailwind v4 + TanStack) with **Interactive Testnet Demo Mode** (auto-funded per-visitor Testnet account + live `402` / `PAYMENT-SIGNATURE` / Stellar Explorer tx inspector).

### Milestone 2: Passkey Smart Accounts + Custom `LedgerDmkSigner` + Agent Budgets

- Implement `AppSigner` interface in `packages/signers`: `SessionKeySigner`, `PasskeySigner` (OpenZeppelin `smart-account-kit`), and our custom TypeScript **`LedgerDmkSigner`** (Ledger DMK + WebHID + `signSorobanAuthorization` APDU + full unit tests).
- Build the **Ledger Budget Console**: connect Ledger (Rule 0) → approve an on-chain `SpendingLimit` policy for an AI agent session key (Rule 1) → demonstrate autonomous 5-second purchases and Ledger escalation when over cap.

### Milestone 3: Two-Layer "Autographs" Engine (`services/autograph`)

- Build the Python (`uv` + FastAPI) sidecar supporting **TrustMark ONNX** (images), **AudioSeal** (audio), dual `SHA-256` + C2PA provenance metadata, and text fingerprinting for long-form essays/stories.
- Wire **speculative parallel Autographing** during Stellar `/settle` + ship a public **"Verify Autograph"** drag-and-drop checker that extracts the 100-bit `autograph_id` and resolves it to the on-chain Stellar `tx_hash`.

### Milestone 4: Creator Studio, Dynamic Pricing & AI Agent MCP (`apps/mcp`)

- Add Creator upload flow (private S3/R2 storage, `sharp` watermarked previews, Fixed & Dynamic/Dutch-auction pricing).
- Ship `apps/mcp` (`ink402-mcp` server exposing `search_content`, `preview_item`, `buy_and_download`, `check_budget`) + thin CLI wrapper over the shared x402 client.
