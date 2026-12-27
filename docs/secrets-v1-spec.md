# ink402 secrets: version 1 spec

> This describes an older version of ink402. [`whisper-lock.md`](./whisper-lock.md) describes what the app does now.

Status: draft for review. No product code has changed yet.

This repo started as a copy of `syntaxval/ink402` at the tag `media-platform-final`. `docs/architecture.md` still describes that older product. Where the two disagree, this file wins.

## What it is

Anonymous people write down a secret, decide what it is worth and sell it one reveal at a time. A person or an AI agent pays a small amount of USDC on Stellar. They get a card made for them, signed by the author's inkblot and numbered: "You are the 7th person to know."

Tagline: **Secrets for sale. Find out you're not the only one.**

It runs on testnet. It is a showcase, not a business.

## The flow

1. The author writes a secret and a separate public teaser.
2. They pick a paper, an ink color and a handwriting style.
3. They set a price, and optionally a limit on how many people can ever know.
4. They read one warning that a sold secret can't be unsold, pay the $0.02 posting fee and seal it.
5. The sealed card appears on the wall.
6. A buyer pays through x402. The money goes straight to the author through the splitter contract.
7. The buyer gets their own card and can tap "me too".

## Rules

- Every post costs $0.02, the first one too. Nothing is free, so spam costs money.
- You can only sell your own secrets. Secrets about other identifiable people are removed.
- The teaser is never generated from the secret.
- Each person has one account by default. They can create more, but the app doesn't suggest it.
- Money never sits with ink402.
- The hidden autograph identifies whose copy a card is. It does not stop anyone from retyping a secret, and the app never claims it does.

## The card

- The server draws it from text. There are no uploads of any kind.
- A secret is 1 to 280 characters. A teaser is 1 to 80 characters.
- It shows the secret, the author's inkblot, the buyer's number, an optional dedication name and the date.
- The image watermark in `services/autograph` embeds the autograph ID.
- The API also returns the plain text, for agents and screen readers.

## The inkblot

- Every account has one inkblot, and it is the author's signature on every card they sell.
- It is generated from the wallet address and a server key, so nobody can compute it from a public address.
- The wall shows only a fragment, different for each secret. The full blot appears on purchased cards.
- This is deliberate. Showing the whole blot on the wall would give away for free the link that version 3 sells.

## The seal

- When a secret is published, the server stores `sha256(salt + secret)` on Stellar.
- The random salt matters. Without it, anyone could guess a short secret and check the guess.
- Each buyer receives the salt, so they can confirm the secret didn't change after it was sealed.
- The app's own account submits the seal, so the seal doesn't point to the author.

## The wall

| View         | Order                                                                  |
| ------------ | ---------------------------------------------------------------------- |
| Most shared  | "Me too" taps divided by reveals, once a secret has at least 5 reveals |
| Barely known | Secrets with 0 to 2 reveals                                            |
| New          | Newest first                                                           |

There is no ranking by sales, because that would reward shocking teasers and invented secrets.

Each sealed card shows the teaser, the price, the inkblot fragment, how many people know and how many said "me too".

## Counting

- A reveal counts once per wallet. Opening a secret you already own doesn't raise the number.
- An author's own purchases don't count.
- Only a buyer can tap "me too", once per secret.
- A limit of 10 means the 11th payment is refused before any money moves.

## Privacy and safety

- **Public address.** Previews must stop returning `creatorAddress`. The x402 payment request still contains the author's address, because the payment goes there. A determined person can link one wallet's secrets, and the app tells authors so before they publish.
- **Buyers are visible too.** Payments on Stellar are public. The app says this before the first purchase.
- **Reports.** Every card has a report button. A reported secret can be hidden from the wall and from existing buyers. Today, archived items stay visible to buyers, so that has to change.
- **Self-harm.** If a draft suggests the author may hurt themselves, the app shows where to get help before anything about price.
- **Adults only.** A checkbox is enough for a testnet demo. It is not enough for a public launch.

## What stays, goes and waits

| Part                                               | Decision                                            |
| -------------------------------------------------- | --------------------------------------------------- |
| x402 payments, splitter, passkeys, recovery phrase | Keep                                                |
| Agent budgets and Ledger approval                  | Keep                                                |
| MCP server (`apps/mcp`)                            | Keep, rename its tools for secrets                  |
| Image watermark                                    | Keep                                                |
| Fixed price and tips                               | Keep                                                |
| Audio and video watermarks and players             | Remove                                              |
| Photo, recipe, dataset and essay types             | Remove                                              |
| File uploads and media storage                     | Remove                                              |
| Falling prices (Dutch auctions)                    | Remove                                              |
| English auctions                                   | Remove from the app, leave the contract in the repo |

## Changes to the code

1. Remove the media types, uploads, players and the audio and video services.
2. Replace the content kinds with one `secret` model: teaser, text, salt, style, reveal limit and seal transaction.
3. Require a separate teaser. The current text path in `apps/api/src/app.ts` uses the first 140 characters of the content, which would reveal a short secret for free.
4. Draw the card and run it through the watermark service.
5. Add reveal numbers, limits, "me too" and reports.
6. Rebuild the wall and the writing screen.
7. Update the MCP tools, the `llms.txt` route and the README.

Each step should land as its own commit with passing checks.

## Done when

- A new visitor can publish a secret and see it sealed on the wall.
- A second visitor can pay, get a numbered card and tap "me too".
- An AI agent can do the same through the MCP server within its budget.
- "Verify autograph" matches a downloaded card to its Stellar payment.
- No public endpoint returns the secret's text, or its author's address, before payment. The x402 payment request is the one exception for the address.
- When two people race for the last allowed reveal, only one of them pays.

## To check early

- **Watermark on flat cards.** It was built for photos. We need to test it on plain paper backgrounds, and add paper grain if detection is weak.
- **Speed.** Drawing and marking a card should not add a noticeable wait after payment.
- **Secrets at rest.** Text is stored unencrypted in Postgres today. The whisper lock changes that, so that not even the server can read it. A test version works, see `docs/whisper-lock.md`.

## Later

- **Version 2, knocking.** After "me too", a buyer can offer the author a secret of their own. The author answers with a new one or stays silent. Knocking costs a secret, never money.
- **Version 3, the thread.** An author can choose to sell the link between their secrets. A buyer sees which sealed cards belong to the same person, but not what they say. It is off by default.
- **Before mainnet.** A separate hidden payment address for each secret, encrypted storage, real age checks and legal advice.
