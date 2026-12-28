import { buyerKeys, openText, sealText, unwrap, wrapFor } from "@ink402/whisper";
import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Ease } from "../Ease.js";

const SHOWN = 120;

/** Sells a secret to a made-up buyer with the app's own code. Nothing leaves the browser. */
async function sellToNobody(text: string) {
  const contract = "example";
  const sealed = await sealText(text, randomHex(), contract);
  const { id, key, lock, box, textHash } = sealed;
  const buyer = await buyerKeys(randomHex(), contract, id);
  const stranger = await buyerKeys(randomHex(), contract, id);
  const wrapped = wrapFor(key, buyer);
  const read = await openText(id, unwrap(id, lock, wrapped, buyer.privateNumber), box);
  return {
    box,
    lock,
    textHash,
    wrapped: wrapped.key,
    read,
    refusal: refusalOf(() => unwrap(id, lock, wrapped, stranger.privateNumber)),
  };
}

function refusalOf(attempt: () => unknown): string {
  try {
    attempt();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("A stranger opened the secret");
}

function randomHex() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
}

export function TryTheLock() {
  const [text, setText] = useState("I never read the terms and conditions.");
  const sale = useMutation({ mutationFn: sellToNobody });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    sale.mutate(text);
  };
  const { data } = sale;
  return (
    <div className="try">
      <h4>Try it</h4>
      <p>This runs the app’s real code in your browser. Nothing is sent anywhere.</p>
      <form onSubmit={submit}>
        <input
          aria-label="A secret to lock"
          required
          maxLength={120}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <button type="submit" className="main" disabled={!text.trim() || sale.isPending}>
          Lock it
        </button>
      </form>
      {sale.error && <p role="alert">{sale.error.message}</p>}
      <div aria-live="polite">
        <Ease view={data?.lock ?? "nothing"} hasMovingHeight>
          {data && (
            <dl>
              <Row title="My server stores" value={data.box} />
              <Row title="Stellar stores the lock V" value={data.lock} />
              <Row title="and a fingerprint" value={data.textHash} />
              <Row title="One buyer is sent P" value={data.wrapped} />
              <div>
                <dt>That buyer reads</dt>
                <dd className="handwritten">{data.read}</dd>
              </div>
              <div>
                <dt>Anyone else gets</dt>
                <dd>{data.refusal}</dd>
              </div>
            </dl>
          )}
        </Ease>
      </div>
    </div>
  );
}

function Row({ title, value }: { title: string; value: string }) {
  const bytes = value.length / 2;
  return (
    <div>
      <dt>
        {title} <small>{bytes} bytes</small>
      </dt>
      <dd>
        <code>{value.length > SHOWN ? `${value.slice(0, SHOWN)}…` : value}</code>
      </dd>
    </div>
  );
}
