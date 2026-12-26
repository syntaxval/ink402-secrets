# The whisper lock

Status: a small version works on Stellar testnet, tried on 2026-12-26. The normal way of selling is unchanged. The test page is at `/whisper` and nothing links to it.

## The idea

A real secret has no vault. It lives in the heads of the people who know it, and it spreads when one of them tells someone.

The app will work the same way. The only people who can open a secret are its author and the people who already paid for it. When someone new pays, one of them passes the key on. The server never has the key, so whoever runs the server can't read a secret without buying it.

Each card can then say how the secret reached you: "You are the 7th person to know. You heard it from the 3rd."

## How a sale works

1. **Seal.** The author's browser scrambles the secret and makes a key for it. The server gets only the scrambled text. A public lock goes on Stellar. It can check whether a key is right, but it can't open anything. The author pays a small network fee in the same step.
2. **Ask.** The buyer pays the price into the contract, plus a small network fee, and says how long to wait, between 2.5 minutes and 7 days.
3. **Tell.** Someone who knows the secret wraps the key so that only this buyer can unwrap it, and sends it to the contract. Their page does this by itself while it is open. The contract checks that the right key is inside, without seeing it. Then it pays the author and the teller.
4. **Read.** The buyer's browser takes the wrapped key from Stellar, unwraps it and opens the text. The buyer can now pass it on too.
5. **Refund.** If nobody answers in time, the price goes back to the buyer. The network fee doesn't, because it has been spent. The server starts this, but anyone can, and the contract only pays the buyer.

Nobody owns the contract. It has no admin, no upgrade and no way to take the money out.

## Why the money waits in the contract

The first design moved money only when the key arrived. It had a hole. A buyer can read a wrapped key as soon as it leaves the teller's browser. If the payment then failed, for example because the buyer had emptied their wallet, they had read the secret for free. A dishonest server could do the same with a made-up buyer.

So the money has to be locked before anyone answers. This has two costs. The contract holds the buyer's money for up to the time they chose, and the buyer can't cancel early. Whether holding it this way matters legally is a question for a lawyer.

The teller's page also doesn't trust the server:

- It checks on Stellar itself that the buyer has paid.
- It checks that the buyer's two keys belong together.
- It doesn't answer in the last 2 minutes, because the answer could arrive too late.
- After each answer it checks that the answer is on Stellar. If it isn't, it answers nobody else.

The buyer's page compares the price and the scrambled text with Stellar before it pays.

## Who gets paid

When a buyer passes a secret on, they get 10% and the author gets 90%. When the author does it, the author keeps everything. Hosting is paid from posting fees. These numbers are a proposal.

The 10% is what keeps people's apps answering. It also gives someone who could leak a secret for free a reason to pass it on through the app.

The last check is there because the server sends the answers, so that nobody needs XLM. A dishonest server could keep an answer, read it as the buyer, and let the money go back. It can do that once to each person before their page stops and says so. An earlier version prevented this by giving everyone a Stellar account of their own, but that cost about 23 cents per person. Whoever runs the website could also change its code, so this adds little to what visitors already have to trust. Someone who runs their own copy of the code can send answers without the server.

## What we tried

`apps/api/src/scripts/try-whisper.ts` runs all of this on testnet. It uses the same code as the web page.

| Test                                                     | Result                             |
| -------------------------------------------------------- | ---------------------------------- |
| The author sells to Anna for $0.10                       | Anna reads it, the author gets all |
| Anna tells Ben while the author is offline               | Ben reads it, $0.09 and $0.01      |
| Nobody answers Carl                                      | He gets the price back by itself   |
| Someone tries to return Ben's money early                | Refused                            |
| Anna pays twice                                          | Refused                            |
| Anna sends a wrong key, or one that Ben can't open       | Refused                            |
| Carl answers with a leaked key, without having bought it | Refused                            |
| Someone tries to buy without the fee, or keep it         | Refused                            |
| The server keeps Anna's answer                           | Her page notices and stops         |
| The server makes up a buyer                              | Anna's page doesn't answer         |
| The server shows another price or another text           | Carl's page doesn't pay            |
| Too little time is left                                  | Ben's page doesn't answer          |
| Seal and buy in a browser, with a software passkey       | Works, the key takes 7 to 17 s      |
| Look for the texts in a copy of the server's database    | Only the scrambled texts are there |

## What it costs, and who pays

Stellar charges rent for everything it stores, and nearly all of the cost is that. The server pays the network in XLM and gets the fee back in USDC in the same step.

| Step                           | Network cost on testnet | Fee   | Who pays                            |
| ------------------------------ | ----------------------- | ----- | ----------------------------------- |
| Opening a wallet               | about 0.033 XLM         | $0.02 | Its owner, with their first payment |
| Seal                           | about 0.04 XLM          | $0.02 | The author                          |
| Ask, with the answer or refund | about 0.04 XLM          | $0.02 | The buyer                           |

At $0.116 per XLM, the network costs are about half a cent each. The contract pays for 30 days of storage. The main network has the same prices but a minimum of 120 days, so it costs about 4 times as much there. The fees would then be about 3 cents to seal, 3 to ask and 2 to open a wallet. That is a calculation, not a measurement, and `NETWORK_COST` in `apps/api/src/whisper.ts` has to be measured again there.

The server works out the fee from the current XLM price, adds 25% and rounds up to a full cent. The payer signs the exact fee. If the network wants more than the fee covers, the server refuses to send the transaction.

What the operator still pays:

- Deploying the contracts, once. That was about 8 XLM on testnet, mostly rent for the wallet code.
- Wallets that are opened and never used, about half a cent each. The server limits how many it opens.
- The machine it runs on. The 25% may cover some of that.
- Changing the collected USDC into XLM now and then.

## What it can't do

- **Someone who knows has to be online.** The first sale waits for the author. After that, any earlier buyer will do, and AI agents can stay on all day. The buyer's money waits in the contract until then. Waking a phone or a closed browser with a notification still has to be tried.
- **Buyers can still leak.** Anyone who paid can retype a secret.
- **An author can seal nonsense.** The lock proves that the key fits, not that the secret is true or worth it.
- **You still have to trust the website's code.** The server can't read secrets, but it sends the page that can. A dishonest server could send a changed page that copies the text. The code is public, so the answer is to publish a fingerprint of each release that anyone can compare. An AI agent that runs its own copy of the code doesn't have this problem.
- **The operator can't check what is posted.** A buyer can report a secret by revealing its key. The server can then confirm that the reported text is the real one and hide the secret. Whether that is enough for a public launch is a question for a lawyer.
- **Losing the key loses the secret.** Keys are saved in one browser. If the author clears it before the first sale, nobody can open the secret. A buyer who clears theirs has paid and can't read it any more. The recovery phrase brings back the wallet and its money, but not these keys yet. It could, if every key were made from one master key that the phrase unlocks.
- **Purchases stay public.** Stellar shows which wallet bought which secret, and who passed it on.

## How the lock works, for reviewers

It uses BLS12-381, which Stellar contracts support directly.

- For a secret with the random ID `id`, the author picks a random number `s`. The lock is `V = s·G2`. The key is `K = s·H(id)`, a BLS signature on the ID. The text is encrypted with AES-256-GCM under a key derived from `K`.
- A buyer picks a random `b` for each secret and publishes `B = b·G2` and `W = b·G1`.
- Whoever answers checks `e(W, G2) = e(G1, B)`, picks a random `r` and sends `P = K + r·W` and `R = r·G1`.
- The contract accepts only if `e(P, G2) = e(H(id), V) · e(R, B)`. This holds only if `P - b·R` is exactly `K`.
- The buyer computes `K = P - b·R`.

This is the verifiably encrypted signature of Boneh, Gentry, Lynn and Shacham (2003). The mathematics isn't new. Letting earlier buyers deliver the key is the part we haven't found elsewhere, though we only did a short search.

The contract is in `contracts/whisper`, the browser code in `packages/whisper` and the server's part in `apps/api/src/whisper.ts`.

Open questions:

- A page has to know the right contract. It takes the address from the server when it seals or buys, and keeps it. A dishonest server could name a false contract. The address should be part of the published page.
- The hidden mark that identifies a leaked copy is added by the server today. The browser would have to add it instead, and a buyer could remove it.
- Someone outside the project has to review the contract before real money goes through it.

## Order of work

1. Done: the contract, sealing and reading in the browser, and answering while the page is open.
2. Answering while the page is closed, and through the AI agent tool.
3. A backup for the keys.
4. The card that shows who told you, and replacing the normal way of selling.

## Try it yourself

Start the server once, then run:

```bash
(cd contracts && stellar contract build)
pnpm --filter @ink402/api exec drizzle-kit push
pnpm --filter @ink402/api exec tsx src/scripts/deploy-splitter.ts
pnpm --filter @ink402/api exec tsx src/scripts/upload-passkey-wasm.ts
pnpm --filter @ink402/api exec tsx src/scripts/deploy-whisper.ts
```

Restart the server and open http://localhost:5273/whisper. Buying needs a second wallet, for example in another browser, while the first page stays open.
