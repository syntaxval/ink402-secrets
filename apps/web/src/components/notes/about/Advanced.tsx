import type { ReactNode, Ref } from "react";
import { TRUSTED_CONTRACT } from "../../../lib/whisper-wallet.js";
import { Architecture, Chain, KeyTree, Sale } from "./diagrams.js";
import { TryTheLock } from "./TryTheLock.js";

/** How everything works, for people who build such things. Keep it in step with docs/whisper-lock.md. */
export function Advanced({ ref }: { ref: Ref<HTMLElement> }) {
  return (
    <section ref={ref} className="advanced on-dark">
      <header>
        <h2>Advanced</h2>
        <p>
          The same story again, this time with the machinery. It runs on Stellar, a public ledger,
          with two contracts I wrote in Rust for Soroban, Stellar’s smart contract platform. This
          copy uses Stellar’s test network.
        </p>
      </header>

      <Part title="Three places, and what each one does">
        <p>
          The browser does everything secret. My server stores locked text and sends transactions.
          Stellar holds the money and enforces the rules. The browser also reads Stellar directly,
          through Stellar’s own public server, so it can catch mine lying.
        </p>
        <Architecture />
        <p>
          The website is React and three.js, and the folded notes are real 3D paper. The server is
          one Cloudflare Durable Object with its own SQLite database. There is only one of it, so it
          always knows which transactions are still on their way.
        </p>
      </Part>

      <Part title="Where your secret is stored">
        <p>
          The secret isn’t on Stellar, not even scrambled. The ledger is public and charges rent for
          every byte, so it only gets a fingerprint of the scrambled text. The scrambled text is on
          my server. The key that opens it is in the browsers of the people who know the secret.
        </p>
        <Whereabouts />
        <p>
          Before the text is locked, it is padded to blocks of 256 bytes, so its size says little
          about it. The title isn’t locked. It’s the advert.
        </p>
      </Part>

      <Part title="One sale, from start to finish">
        <p>
          The buyer pays before anyone sends the key, because a wrapped key can be read as soon as
          it leaves the sender’s browser. So the contract has to hold the money for a moment. It has
          no owner, no upgrade and no function that lets me take it out.
        </p>
        <Sale />
        <p>
          The buyer picks how long to wait, between 2.5 minutes and 7 days. After that, anyone can
          call <code>refund()</code>, and it only pays the buyer. My server does it by itself.
        </p>
      </Part>

      <Part title="A lock that can check a key it has never seen">
        <p>
          The contract has to be sure that the buyer gets the right key, and everything it sees is
          public. So it checks the key while it’s still wrapped. The mathematics is a verifiably
          encrypted signature on the curve BLS12-381, published by Boneh, Gentry, Lynn and Shacham
          in 2003. Soroban has the curve built in.
        </p>
        <ol className="formulas">
          <Formula who="The author locks" formula="V = s·G₂   K = s·H(id)">
            V is the lock and goes on Stellar. K is the key and stays in the browser. The text is
            encrypted with AES-256-GCM, with a key made from K.
          </Formula>
          <Formula who="The buyer asks" formula="B = b·G₂   W = b·G₁">
            Two public points from one private number b, which is different for every secret.
          </Formula>
          <Formula who="Someone who knows wraps" formula="P = K + r·W   R = r·G₁">
            The random number r hides K from everyone except the owner of b.
          </Formula>
          <Formula who="The contract checks" formula="e(P, G₂) = e(H(id), V) · e(R, B)">
            True only if the right key is inside P. The contract never sees K, and pays only then.
          </Formula>
          <Formula who="The buyer unwraps" formula="K = P − b·R">
            Now the buyer has the same key as the author, and can pass it on too.
          </Formula>
        </ol>
        <TryTheLock />
      </Part>

      <Part title="How a secret spreads">
        <p>
          Every buyer ends up with the real key, so any of them can serve the next one, even when
          the author is offline. Stellar keeps everyone’s place in the chain and who they heard it
          from. I haven’t found another project where earlier buyers deliver the key, though I only
          did a short search.
        </p>
        <Chain />
      </Part>

      <Part title="Accounts without a password or an email address">
        <p>
          Every account is a small contract of its own. Its <code>__check_auth</code> function
          accepts a passkey, so Touch ID or a PIN can approve a payment, or a key made from the 12
          words. The keys are set when the account opens and can’t be changed, so nobody can add
          theirs later.
        </p>
        <KeyTree />
        <p>
          Everything but the passkey grows from the 12 words, so they bring back every secret you
          wrote or bought. The key that opens secrets can’t spend money. That’s why it can work in
          the background when the page is closed.
        </p>
      </Part>

      <Part title="Nobody needs a coin to pay the network">
        <p>
          Stellar charges its fees in its own coin, XLM. Nobody here should need to know that. So
          you sign only what you agree to, my server puts it in a transaction and pays the network,
          and you pay the server back in the same step. Either both happen or neither does.
        </p>
        <p>
          A step costs the network about 0.04 XLM, which is less than a cent, and almost all of it
          is rent for storage. Your 2 cents also cover the shared costs. Stellar takes one
          transaction per account at a time, so eight accounts take turns and several people can pay
          at once.
        </p>
      </Part>

      <Part title="What if I’m the one who cheats?">
        <p>
          I built it as if the server were the attacker. A test script plays that part on the test
          network and tries the first four.
        </p>
        <dl className="cheats">
          <Cheat title="I invent a buyer to get a key">
            The browser looks on Stellar for the payment first. No payment, no key.
          </Cheat>
          <Cheat title="I show a wrong price or swap the text">
            The buyer’s browser compares both with Stellar before it pays.
          </Cheat>
          <Cheat title="I keep a wrapped key and never deliver it">
            Then I could read that one secret as a buyer and get my money back. The sender’s browser
            notices that the key never arrived, stops answering and says so.
          </Cheat>
          <Cheat title="I give you an account that I can open too">
            The browser reads the account from Stellar. It must run exactly the code the page knows
            and have exactly your keys.
          </Cheat>
          <Cheat title="I change this website">
            That one would work. You trust the page you load, here and on every other site. It’s the
            biggest hole that is left.
          </Cheat>
        </dl>
      </Part>

      <Part title="What it can’t do yet">
        <ul className="limits">
          <li>
            Nobody outside the project has reviewed the contracts. That has to happen before real
            money goes near them.
          </li>
          <li>
            Someone who knows the secret needs a device that is on. Until then the buyer waits.
          </li>
          <li>The lock proves that the key fits. It can’t prove that the secret is any good.</li>
          <li>If a buyer leaks a secret, nothing shows which buyer it was.</li>
          <li>
            Purchases are public. Stellar shows which account bought what, but not whose it is.
          </li>
        </ul>
        {TRUSTED_CONTRACT && (
          <p>
            Don’t take my word for any of this.{" "}
            <a
              className="link"
              href={`https://stellar.expert/explorer/testnet/contract/${TRUSTED_CONTRACT}`}
              target="_blank"
              rel="noreferrer"
            >
              Look at the live contract
            </a>{" "}
            and watch the sales come in.
          </p>
        )}
      </Part>
    </section>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

const PLACES: Array<[string, string, string, string]> = [
  ["The secret, readable", "If you know it", "Never", "Never"],
  ["The secret, scrambled", "If you know it", "Yes", "Only its fingerprint"],
  [
    "The key to it",
    "If you know it",
    "Only passes it on wrapped",
    "Only wrapped, for one buyer each",
  ],
  ["Your 12 words", "Shown once, never saved", "Never", "Never"],
  ["Title and paper", "Yes", "Yes", "Never"],
  ["Price, and who bought it", "Yes", "Yes", "Yes, for anyone to see"],
  ["Money", "Never", "Never", "Yes"],
];

function Whereabouts() {
  return (
    <table>
      <thead>
        <tr>
          <td />
          <th scope="col">Your browser</th>
          <th scope="col">My server</th>
          <th scope="col">Stellar</th>
        </tr>
      </thead>
      <tbody>
        {PLACES.map(([what, ...where]) => (
          <tr key={what}>
            <th scope="row">{what}</th>
            {where.map((answer, column) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the columns never move.
              <td key={column} data-never={answer === "Never" || undefined}>
                {answer}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Formula({
  who,
  formula,
  children,
}: {
  who: string;
  formula: string;
  children: ReactNode;
}) {
  return (
    <li>
      <h4>{who}</h4>
      <p className="formula">
        {formula.split("   ").map((one) => (
          <span key={one}>
            {one
              .split(/([₁₂])/)
              .map((part) =>
                part === "₁" ? <sub key="1">1</sub> : part === "₂" ? <sub key="2">2</sub> : part,
              )}
          </span>
        ))}
      </p>
      <p>{children}</p>
    </li>
  );
}

function Cheat({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <dt>{title}</dt>
      <dd>{children}</dd>
    </div>
  );
}
