import { NOTE_LIMITS, SECRET_LIMITS, usdcToAtomicUnits } from "@ink402/shared";
import { type FormEvent, useState } from "react";

export interface Draft {
  text: string;
  title: string;
  /** In USDC, as typed. */
  price: string;
}

export const EMPTY_DRAFT: Draft = { text: "", title: "", price: "0.25" };

const COUNT_FROM = 450;

export function WriteScreen({
  draft,
  onChange,
  onDone,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  onDone: () => void;
}) {
  const [problem, setProblem] = useState<{ field: keyof Draft; message: string } | null>(null);
  const change = (field: keyof Draft, value: string) => {
    setProblem(null);
    onChange({ ...draft, [field]: value });
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const found = findProblem(draft);
    setProblem(found);
    if (!found) onDone();
    else (event.currentTarget.elements.namedItem(found.field) as HTMLElement | null)?.focus();
  };
  const left = NOTE_LIMITS.secretChars - draft.text.length;

  return (
    <main className="write">
      <h1>What have you never told anyone?</h1>
      <form onSubmit={submit} noValidate>
        <label>
          Your secret. Only people who pay can read it.
          <textarea
            name="text"
            maxLength={NOTE_LIMITS.secretChars}
            placeholder="Write it here"
            value={draft.text}
            onChange={(event) => change("text", event.target.value)}
          />
          <span className="count">{draft.text.length > COUNT_FROM && `${left} left`}</span>
        </label>
        <div className="title-and-price">
          <label>
            What everyone sees before they pay
            <input
              name="title"
              maxLength={NOTE_LIMITS.titleChars}
              placeholder="Where I go on Thursdays"
              autoComplete="off"
              value={draft.title}
              onChange={(event) => change("title", event.target.value)}
            />
          </label>
          <label className="price">
            Price
            <input
              name="price"
              inputMode="decimal"
              autoComplete="off"
              value={draft.price}
              onChange={(event) => change("price", event.target.value.replace(",", "."))}
            />
          </label>
        </div>
        <div className="end">
          <button type="submit" className="pill">
            Put it on a note
          </button>
          <span role="alert">{problem?.message}</span>
        </div>
      </form>
    </main>
  );
}

function findProblem({ text, title, price }: Draft) {
  if (!text.trim()) return { field: "text", message: "Write your secret first." } as const;
  if (text.trim().split("\n").length > NOTE_LIMITS.lines) {
    return { field: "text", message: `Use at most ${NOTE_LIMITS.lines} lines.` } as const;
  }
  if (!title.trim()) {
    return { field: "title", message: "Add the line people see before they pay." } as const;
  }
  const { minPriceUsdc, maxPriceUsdc } = SECRET_LIMITS;
  const isPrice = /^\d{1,5}(\.\d{1,7})?$/.test(price);
  if (!isPrice || Number(price) < minPriceUsdc || Number(price) > maxPriceUsdc) {
    return {
      field: "price",
      message: `Set a price between $${minPriceUsdc} and $${maxPriceUsdc}.`,
    } as const;
  }
  return null;
}

export const priceInUnits = (draft: Draft) => BigInt(usdcToAtomicUnits(draft.price));
