import { atomicUnitsToUsdc } from "@ink402/shared";
import { seedFrom } from "../../notes/drawing.js";

/** From units of 0.0000001 USDC. */
export const usd = (units: string) => `$${atomicUnitsToUsdc(units)}`;

const ENDINGS: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "st", two: "nd", few: "rd" };
const rules = new Intl.PluralRules("en", { type: "ordinal" });

/** The author is the 1st to know, so the first buyer is the 2nd. Stellar starts at 0. */
export function place(number: number): string {
  const position = number + 1;
  return `${position}${ENDINGS[rules.select(position)] ?? "th"}`;
}

export const howManyKnow = (buyers: number) =>
  buyers === 0 ? "Only the author knows" : `${buyers + 1} people know`;

/** Everyone's ink mark comes from their wallet. */
export const markSeedOf = (wallet: string) => seedFrom(wallet);

/** Everything someone pays, together. */
export const add = (...units: string[]) =>
  String(units.reduce((sum, one) => sum + BigInt(one), 0n));

/** What a fee is for. The first payment also covers the opening of the wallet. */
export function feeParts(fee: string, opening: string, what: string) {
  const own = `${usd(String(BigInt(fee) - BigInt(opening)))} for ${what}`;
  return opening === "0" ? own : `${own}, ${usd(opening)} for your new account`;
}
