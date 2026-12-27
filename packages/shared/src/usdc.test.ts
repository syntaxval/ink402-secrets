import { describe, expect, it } from "vitest";
import { atomicUnitsToUsdc, usdcToAtomicUnits } from "./usdc.js";

describe("USDC atomic unit conversion", () => {
  it("converts decimal USDC strings into 7-decimal Stellar atomic units", () => {
    expect(usdcToAtomicUnits("0.10")).toBe("1000000");
    expect(usdcToAtomicUnits("0.50")).toBe("5000000");
    expect(usdcToAtomicUnits("1")).toBe("10000000");
    expect(usdcToAtomicUnits("12.3456789")).toBe("123456789");
  });

  it("formats atomic units back into human-readable USDC strings", () => {
    expect(atomicUnitsToUsdc("1000000")).toBe("0.10");
    expect(atomicUnitsToUsdc("5000000")).toBe("0.50");
    expect(atomicUnitsToUsdc("123450000")).toBe("12.345");
    expect(atomicUnitsToUsdc("1")).toBe("0.0000001");
    expect(atomicUnitsToUsdc(0n)).toBe("0.00");
  });
});
