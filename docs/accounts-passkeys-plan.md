# `ink402` — User Accounts, Multi-Passkey & Identity Plan

> This describes an older version of ink402. [`whisper-lock.md`](./whisper-lock.md) describes what the app does now.

> Living architecture & implementation plan captured from our design session.
> Guiding principle: **"Smart Safe on Soroban + Lightweight Storefront Card in Postgres — zero passwords, zero KYC, instant UX."**

---

## Phase 1 — Soroban `PasskeyAccount` v2 (Multi-Signer Smart Safe)

Upgrade `contracts/passkey-account/src/lib.rs` from a single stored public key to a **multi-signer registry** enforced directly on-chain:

- **Storage:** `Map<Bytes, SignerRecord>` keyed by `signer_id` (`credential_id` for WebAuthn passkeys, or `ed25519:<id>` for printable Emergency Recovery Keys).
  - `SignerKind::WebAuthn(BytesN<65>)` — uncompressed secp256r1 WebAuthn public key (`0x04 || x || y`).
  - `SignerKind::Ed25519(BytesN<32>)` — optional backup/recovery keypair (for Emergency Recovery Cards).
  - `label: String` — human-friendly device name (e.g. `"MacBook Pro"`, `"iPhone"`, `"Emergency Recovery Card"`).
- **Auth (`__check_auth`):**
  - `AccountSignature` enum supports:
    - `WebAuthn(WebAuthnSigData)` — includes `credential_id` for O(1) lookup in the signer map, validates UP flag, `clientDataJSON` base64url challenge binding, and `secp256r1_verify`.
    - `Ed25519(Ed25519SigData)` — includes `signer_id` + 64-byte signature verified via `ed25519_verify`.
- **Self-Governed Management Methods (gated by `env.current_contract_address().require_auth()`):**
  - `add_signer(signer_id, signer_kind, label)` — an existing registered signer vouches for a new device or recovery key.
  - `remove_signer(signer_id)` — revokes a lost/stolen device while **refusing to remove the last remaining signer** (`CannotRemoveLastSigner`).
  - `list_signers()` — returns all active signers so the UI can display connected devices and let users revoke lost ones.
  - `get_info()` — kept for backwards compatibility (returns primary/first WebAuthn signer).

---

## Phase 2 — Lightweight App Account + Cygnus-Style Handle Attestation

- **Postgres Schema (`users`, `user_passkeys`, `user_sessions`):**
  - **No passwords.** Sign-in uses a WebAuthn assertion challenge → `HttpOnly` signed session cookie.
  - **Buyers** stay zero-friction (1-tap Passkey works immediately without signup); optional verified email lets them sync/re-download their library across devices.
  - **Creators** claim a `@handle` + display name (and optional email) in Studio so drops belong to a real creator identity.
- **Cryptographic `@handle` Attestation (Proof of Key Ownership, Zero KYC):**
  - Inspired by Cygnus's 2019 bidirectional alias ↔ address verification.
  - Claiming `@handle` requires 1 Touch ID tap signing `"ink402:claim:@handle → C..."`.
  - **Optimistic Instant UX + Background On-Chain Anchor:**
    1. **~0.5s (Instant):** Backend verifies signature, saves `@handle` + `attestation_signature` in Postgres, UI immediately shows _"Handle claimed · anchoring on Stellar…"_.
    2. **~5s (Background):** Relayer submits a `$0`-gas Soroban `HandleRegistry` tx; once the ledger closes, Postgres stores the `anchor_tx_hash` and the badge flips to **On-Chain Verified ✓** (with Stellar Expert link).
  - **Bidirectional Resolution:** `@handle ↔ C...` works across Discover cards, Creator Studio, and our MCP server for AI agents.

---

## Phase 3 — Multi-Device Onboarding ("Add Another Device")

- **QR Pairing Flow (Zero Native App Required — works in iOS Safari & Android Chrome):**
  1. Signed-in laptop opens a 2-minute one-time pairing ticket and displays a QR code (`https://<origin>/pair?code=…`).
  2. Phone scans QR → opens web page → creates a new local passkey via `navigator.credentials.create()` → sends **only** `public_key` + `credential_id` to the pairing ticket.
  3. Laptop sees the new device appear → 1 Touch ID tap signs `add_signer(...)` on-chain ($0 gas via relayer).
  4. Phone automatically joins the same `C...` smart account, balance, and library as an independent peer.
- **Same-Device Shortcut:** Plug in a YubiKey / secondary authenticator on the same laptop → skip QR, register locally, approve with Touch ID.

---

## Phase 4 — Lost-All-Devices Recovery

- **Off-Chain Library & Studio:** Recovered via optional verified email (entitlements, re-downloads, and Studio management remain intact even if all passkeys are lost).
- **On-Chain Safe (`C...`) — v1 (100% Trustless):**
  - Gentle nudge once a user publishes or holds > \$20: add a 2nd device or print a 1-time **Emergency Recovery Card** (an Ed25519 backup key registered via `add_signer` on `PasskeyAccount`, with built-in StrKey CRC-16 checksum validation and browser-only signing during restore).
- **On-Chain Safe (`C...`) — v2/v3 Backlog:**
  - **12-Word BIP-39 / SEP-0005 Recovery Phrase** (128-bit entropy + built-in checksum, derived via `m/44'/148'/0'`) as a more human-friendly alternative to raw `S...` keys for paper backups (inspired by Redshift).
  - **Time-Locked Guardian:** Opt-in designated Guardian (email-verified `ink402` recovery key or trusted friend) that **cannot spend funds** — can only propose a new passkey with a **48–72h on-chain timelock** that the real owner can cancel anytime.

---

## Future UX Innovation Backlog — Optimistic Temporal Streaming

- **Core insight ("Temporal Factor"):**
  - **Static assets** (photos, recipes, JSON) must wait for full ~5s Stellar ledger finality before releasing bytes.
  - **Temporal media** (video, audio) cannot be grabbed in 5 seconds. Once Soroban `simulateTransaction` (~150ms) confirms valid Touch ID signature, sufficient USDC balance, and `Ink402Splitter` success, the server can immediately start streaming the **first ~6–8 seconds** (chunks 0–2) for Netflix-instant playback while Stellar closes the ledger in the background.
  - If ledger confirmation ever fails, streaming halts before chunk 3 and surfaces an error.
  - Fits naturally with our segmented 64-bit A/B video watermarking pipeline (`services/autograph/video_ab.py`) once we move from inline base64 previews to progressive chunked/HLS delivery.
