# The whisper lock

Status: design, not built yet. The risky part was tried on Stellar testnet on 2026-12-26 and worked.

## The idea

A real secret has no vault. It lives in the heads of the people who know it, and it spreads when one of them tells someone.

The app will work the same way. The only people who can open a secret are its author and the people who already paid for it. When someone new pays, one of them passes the key on. The server never has the key, so whoever runs the server can't read a secret without buying it.

Each card can then say how the secret reached you: "You are the 7th person to know. You heard it from the 3rd."

## How a sale works

1. **Seal.** The author's browser scrambles the secret and makes a key for it. The server gets only the scrambled text. A public lock goes on Stellar. It can check whether a key is right, but it can't open anything.
2. **Offer.** The buyer signs "I'll pay $0.10 for the key to this secret". No money moves yet. The offer runs out after a day, or when the buyer cancels it.
3. **Whisper.** Someone who knows the secret wraps the key so that only this buyer can unwrap it, and sends it to the contract. Their app does this by itself.
4. **Swap.** The contract checks that the right key is inside, without seeing it. Then it hands over the wrapped key and moves the money, in one step. If the key is wrong, nothing moves.
5. **Read.** The buyer's browser unwraps the key and opens the text. The buyer can now pass it on too.

The contract holds the money only within that one step, so there is nothing to refund and nobody keeps anyone's funds.

## Who gets paid

When a buyer passes a secret on, they get 10% and the author gets 90%. When the author does it, the author keeps everything. Hosting is paid from posting fees. These numbers are a proposal.

The 10% is what keeps people's apps answering. It also gives someone who could leak a secret for free a reason to pass it on through the app.

## What we tried

| Test                                                 | Result                         |
| ---------------------------------------------------- | ------------------------------ |
| The author sells to Anna                             | Anna can read it               |
| Anna passes it to Ben while the author is offline    | Ben can read it                |
| Money for Ben's 1 XLM purchase                       | 0.9 to the author, 0.1 to Anna |
| Ben tries to open Anna's copy of the key             | Fails                          |
| The author or Anna sends a wrong key                 | Refused, no money moves        |
| Someone who hasn't bought the secret tries to answer | Refused                        |
| Ben's offer is used a second time                    | Refused                        |
| Network fee for one sale                             | 0.0053 XLM                     |
| Network fee for sealing one secret                   | 0.0084 XLM                     |

[Ben's purchase on Stellar](https://stellar.expert/explorer/testnet/tx/3330b60aa88bb2f5133a02d75def4be696a4a07e75646bc5b5702bba980f1b7a). The code is in `prototypes/whisper`.

## What it can't do

- **Someone who knows has to be online.** The first sale waits for the author. After that, any earlier buyer will do, and AI agents can stay on all day. The buyer isn't charged while they wait. Waking a phone or a closed browser with a notification still has to be tried.
- **Buyers can still leak.** Anyone who paid can retype a secret.
- **An author can seal nonsense.** The lock proves that the key fits, not that the secret is true or worth it.
- **You still have to trust the website's code.** The server can't read secrets, but it sends the page that can. A dishonest server could send a changed page that copies the text. The code is public, so the answer is to publish a fingerprint of each release that anyone can compare. An AI agent that runs its own copy of the code doesn't have this problem.
- **The operator can't check what is posted.** A buyer can report a secret by revealing its key. The server can then confirm that the reported text is the real one and hide the secret. Whether that is enough for a public launch is a question for a lawyer.
- **Losing the key loses the secret.** If the author loses every device before the first sale, nobody can open it. A passkey can recreate the key on some devices, but browser support is uneven, so it needs a backup.
- **Purchases stay public.** Stellar shows which wallet bought which secret, and who passed it on.

## How the lock works, for reviewers

It uses BLS12-381, which Stellar contracts support directly.

- For a secret with the random ID `id`, the author picks a random number `s`. The lock is `V = s·G2`. The key is `K = s·H(id)`, a BLS signature on the ID. The text is encrypted with AES-256-GCM under a key derived from `K`.
- A buyer picks a random `b` for each purchase and publishes `B = b·G2`. They give `b·G1` to whoever answers.
- Whoever answers picks a random `r` and sends `P = K + r·b·G1` and `R = r·G1`.
- The contract accepts only if `e(P, G2) = e(H(id), V) · e(R, B)`. This holds only if `P - b·R` is exactly `K`.
- The buyer computes `K = P - b·R`.

This is the verifiably encrypted signature of Boneh, Gentry, Lynn and Shacham (2003). The mathematics isn't new. Letting earlier buyers deliver the key is the part we haven't found elsewhere, though we only did a short search.

Open questions for the build:

- `b·G1` has to be checked against `B` before answering. A buyer who sends a mismatched pair only hurts themselves, but they would waste the sender's network fee.
- Someone could copy a waiting answer and send it first to take the 10%. They must already have bought the secret, and the buyer still gets the right key.
- The contract needs a way to cancel an offer.
- The hidden mark that identifies a leaked copy is added by the server today. The browser would have to add it instead, and a buyer could remove it.
- Someone outside the project has to review the contract before real money goes through it.

## Order of work

1. The contract, with tests.
2. Sealing and reading in the browser.
3. Offers, and answering while the page is open.
4. Answering while the page is closed, and through the AI agent tool.
5. The card that shows who told you.
