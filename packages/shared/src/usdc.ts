const DECIMALS = 7;

/** From USDC as text, such as "0.50", to units of 0.0000001, such as "5000000". */
export function usdcToAtomicUnits(amountUsdc: string): string {
  const [whole = "0", fraction = ""] = amountUsdc.trim().split(".");
  return BigInt(whole + fraction.padEnd(DECIMALS, "0").slice(0, DECIMALS)).toString();
}

/** From units of 0.0000001 to USDC as text, with at least 2 decimals. */
export function atomicUnitsToUsdc(units: bigint | string): string {
  const scale = 10n ** BigInt(DECIMALS);
  const value = BigInt(units);
  const fraction = (value % scale).toString().padStart(DECIMALS, "0");
  return `${value / scale}.${fraction.replace(/0+$/, "").padEnd(2, "0")}`;
}
