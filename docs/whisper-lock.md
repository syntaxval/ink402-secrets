# The whisper lock

Status: a small version works on Stellar testnet, tried on 2026-12-27. The app at `/` uses it for everything, with test money.

## The idea

A real secret has no vault. It lives in the heads of the people who know it, and it spreads when one of them tells someone.

The app will work the same way. The only people who can open a secret are its author and the people who already paid for it. When someone new pays, one of them passes the key on. The server never has the key, so whoever runs the server can't read a secret without buying it.

Each card can then say how the secret reached you: "You are the 7th person to know. You heard it from the 3rd."

## How a sale works

1. **Seal.** The author's browser scrambles the secret and makes a key for it. The server gets only the scrambled text. A public lock goes on Stellar. It can check whether a key is right, but it can't open anything. The author pays a small network fee in the same step.
2. **Ask.** The buyer pays the price into the contract, plus a small network fee, and says how long to wait, between 2.5 minutes and 7 days.
3. **Tell.** Someone who knows the secret wraps the key so that only this buyer can unwrap it, and sends it to the contract. Their page does this by itself while it is open. If they allow notifications, their browser also does it while the page is closed. The contract checks that the right key is inside, without seeing it. Then it pays the author and the teller.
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

When a buyer passes a secret on, they get 10% and the author gets 90%. When the author does it, the author keeps everything. These numbers are a proposal.

The 10% is what keeps people's apps answering. It also gives someone who could leak a secret for free a reason to pass it on through the app.

The last check is there because the server sends the answers, so that nobody needs XLM. A dishonest server could keep an answer, read it as the buyer, and let the money go back. It can do that once to each person before their page stops and says so. An earlier version prevented this by giving everyone a Stellar account of their own, but that cost about 23 cents per person. Whoever runs the website could also change its code, so this adds little to what visitors already have to trust. Someone who runs their own copy of the code can send answers without the server.

## The notes

Every secret is a folded paper note. The server stores the name of its design and a seed number, and every browser draws the same note from them. Both are public and say nothing about the text.

The mark on a note is made from the author's wallet address, so all notes of one wallet have the same mark. While a buyer waits, the page shows the marks of the people who know, and then which of them answered. Stellar shows the same to anyone.

The author never picks a design. The app deals one, and "Deal me another" deals the next. Three of the twelve are rare and come up about once in 20 deals.

A note holds 650 characters. The server accepts longer texts from other programs, and "Show plain text" always shows all of it.

## Selling while the page is closed

The owner of a secret can allow notifications on the page. The server sends a test notification at once, and the page says when it has arrived. From then on:

1. Someone pays. The server sees it, because it sent the payment to Stellar.
2. The server sends a push to the author and to the 20 newest buyers who know the secret, at most 20 browsers. Nobody polls.
3. Apple, Google or Mozilla delivers it and wakes a small program in the browser, `whisper-worker.js`.
4. The program checks on Stellar that the buyer paid, wraps the key and sends it, just like the page does.
5. A notification says what happened. If it doesn't work within 20 seconds, the notification asks the owner to open the page.

If several people are woken, the first answer counts. The others are told that there is nothing to do.

The program can open secrets but can't spend money, because an answer needs no signature. The key that signs payments isn't where the program can read it.

If a device is off, the push service keeps the push until the buyer's time runs out.

What others learn from it:

- The server knows which browsers belong to which wallet.
- The push service sees that a push was sent, and when. It can't read it.

Limits:

- Safari on a Mac gets pushes even when it isn't running, according to Apple. Chrome and Brave on a computer usually have to be running. Brave refuses pushes until its owner turns on "Use Google services for push messaging" in `brave://settings/privacy`. The page says so when it happens.
- On an iPhone it only works after adding the site to the Home Screen. Private windows can't receive pushes.
- Only the 5 newest browsers of a wallet count. The server adds a browser only with a signature that the wallet's owner alone can make, so nobody else can push out theirs. The browser signs without asking, with a key that can't move money.

`INK402_PUSH_CONTACT` is the address that push services can write to if something is wrong. Set it to your own site before going public.

## The 12 words

Everyone who opens a wallet gets 12 words. The browser makes them, shows them once and never saves them or sends them to the server. The server gets only a public key.

Two things come from the words:

- **A key that signs payments.** The wallet contract accepts it next to the passkey, or instead of one. So a wallet also works on a computer that doesn't allow passkeys.
- **A key that opens secrets.** Every secret's key can be worked out again from it, together with what is on Stellar. This key can't move money.

Someone who loses everything types the words into any browser. They get back the wallet, the secrets they wrote and the ones they bought, and their page passes secrets on again. The scrambled texts still come from the server, so those have to be there.

The server opens the wallet and finds it again, so the page doesn't take its word for it. With the key from the 12 words, it signs which keys belong to the wallet, and the server keeps that signature. The page then reads the wallet from Stellar. It accepts it only if exactly those keys can sign, and if it runs the code that the page knows. That code has no way to add or change keys later. So a dishonest server can't name a wallet that it can also sign for.

Someone can also delete their account. The page signs that with the key that signs which browsers may be woken. The server then deletes the wallet's keys, its browsers and every secret that nobody paid for. A secret that someone paid for stays for its buyers, but it is off the wall and can't be bought any more. The words then find no wallet. The wallet itself stays on Stellar, because nobody can remove it, and so does the record of each purchase. Money left in it can't be reached from the page. On the main network, the page has to help its owner move the money out first.

What stays in the browser is different for each kind of wallet. With a passkey, the browser keeps only the key that opens secrets. Without one it also keeps the key that signs payments, so anyone who can use that browser can spend the money.

Whoever has the words has everything. Nobody can replace them.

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
| Anna and the author lose their browsers                  | The words bring back both keys     |
| Someone tries it with other words                        | They can't read it                 |
| Seal and buy in a browser, with 12 words and no passkey  | Works, the key takes up to 26 s    |
| The same with a software passkey                         | Works                              |
| Someone buys while the author's page is closed           | The key arrives after 22 to 27 s   |
| The passkey is lost right after paying                   | The words bring back the secret    |
| The server names a wallet that isn't Carl's              | His page refuses it                |
| Carl adds a browser to Anna's wallet                     | Refused                            |
| Look for the texts in a copy of the server's database    | Only the scrambled texts are there |

## What it costs, and who pays

Stellar charges rent for everything it stores, and nearly all of the cost is that. The server pays the network in XLM and gets the fee back in USDC in the same step.

| Step                           | Network cost on testnet | Fee   | Who pays                            |
| ------------------------------ | ----------------------- | ----- | ----------------------------------- |
| Opening a wallet               | 0.04 to 0.06 XLM        | $0.02 | Its owner, with their first payment |
| Seal                           | about 0.04 XLM          | $0.02 | The author                          |
| Ask, with the answer or refund | about 0.04 XLM          | $0.02 | The buyer                           |

At $0.116 per XLM, the network costs are about half a cent each. The contract pays for 30 days of storage. The main network has the same prices but a minimum of 120 days, so it costs about 4 times as much there. The fees would then be about 3 cents to seal, 3 to ask and 4 to open a wallet. That is a calculation, not a measurement, and `NETWORK_COST` in `apps/api/src/whisper.ts` has to be measured again there.

The server works out the fee from the current XLM price, adds 25% and rounds up to a full cent. The payer signs the exact fee. If the network wants more than the fee covers, the server refuses to send the transaction.

What the operator still pays:

- Deploying the wallet code and this contract, once, and again when they change. That was about 5 XLM on testnet.
- Rent for the contracts' code. That was 12 XLM for 60 days, so about 70 cents a month. `pay-code-rent.ts` pays it, and has to run once a month. If nobody pays, nobody can use their wallet, buy or sell until someone does. This part has to be shared, because Stellar would otherwise charge all of it to one person. The part of the fees that is left over covers it from about 50 seals and purchases a month on testnet.
- Wallets that are opened and never used, about half a cent each. The server limits how many it opens.
- The machine it runs on. The 25% may cover some of that.
- Changing the collected USDC into XLM now and then.

## What it can't do

- **Someone who knows needs a device that is on.** The first sale waits for the author's. After that, any earlier buyer's will do. The buyer's money waits in the contract until then.
- **Buyers can still leak.** Anyone who paid can retype a secret.
- **An author can seal nonsense.** The lock proves that the key fits, not that the secret is true or worth it.
- **You still have to trust the website's code.** The server can't read secrets, but it sends the page that can. A dishonest server could send a changed page that copies the text. The code is public, so the answer is to publish a fingerprint of each release that anyone can compare. Someone who runs their own copy of the code doesn't have this problem.
- **The operator can't check what is posted.** A buyer can report a secret by revealing its key. The server can then confirm that the reported text is the real one and hide the secret. Whether that is enough for a public launch is a question for a lawyer.
- **Losing the 12 words can lose everything.** If someone loses the words and also clears their browser, their secrets are gone. If they had no passkey, the money is gone too.
- **The wall only shows the 100 newest secrets.** "Opened" shows everything a wallet wrote or bought, up to 500 of each. That list comes from the server, so a dishonest one could leave some out.
- **Purchases stay public.** Stellar shows which wallet bought which secret, and who passed it on.

## How the lock works, for reviewers

It uses BLS12-381, which Stellar contracts support directly.

- For a secret with the random ID `id`, the author works out a number `s` from their 12 words and the ID. The lock is `V = s·G2`. The key is `K = s·H(id)`, a BLS signature on the ID. The text is encrypted with AES-256-GCM under a key derived from `K`.
- A buyer works out a number `b` in the same way, different for each secret, and publishes `B = b·G2` and `W = b·G1`.
- Whoever answers checks `e(W, G2) = e(G1, B)`, picks a random `r` and sends `P = K + r·W` and `R = r·G1`.
- The contract accepts only if `e(P, G2) = e(H(id), V) · e(R, B)`. This holds only if `P - b·R` is exactly `K`.
- The buyer computes `K = P - b·R`.

This is the verifiably encrypted signature of Boneh, Gentry, Lynn and Shacham (2003). The mathematics isn't new. Letting earlier buyers deliver the key is the part we haven't found elsewhere, though we only did a short search.

The contract is in `contracts/whisper`, the browser code in `packages/whisper` and the server's part in `apps/api/src/whisper.ts`.

Open questions:

- A page has to know the right contract. It takes the address from the server when it seals or buys, and keeps it. A dishonest server could name a false contract. The address should be part of the published page.
- Nothing marks a copy, so nobody can tell which buyer leaked a secret.
- Someone outside the project has to review the contract before real money goes through it.

## Order of work

1. Done: the contract, sealing and reading in the browser, and answering while the page is open.
2. Done: answering while the page is closed.
3. Done: 12 words that bring back the wallet and every key.
4. Done: the notes, which show who told you. The old way of selling, where the server could read every secret, is gone.

## Try it yourself

Set it up as the [README](../README.md) says, start it with `pnpm dev` and open http://localhost:5273. Buying needs a second person. Open the same address in a private window, or in another browser, and keep both windows open. No passkey is needed. To sell while the page is closed, click "Allow notifications" in the normal window first.

If `docker compose` isn't installed, this starts the same database:

```bash
docker run -d --name ink402-secrets-postgres -p 127.0.0.1:5532:5432 -e POSTGRES_USER=ink402 -e POSTGRES_PASSWORD=ink402_dev -e POSTGRES_DB=ink402 -v ink402-secrets_ink402_pgdata:/var/lib/postgresql/data postgres:17-alpine
```
