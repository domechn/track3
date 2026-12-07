import { expect, it } from "vitest";
import { amountDifferenceIsNoise, amountsMatchForRefresh } from "./refresh-amount-tolerance";

it.each([1e-13, 1e-9, 1e-8, 1e-7])("ignores a %s BTC drift at $60,000", (drift) => {
  expect(amountDifferenceIsNoise(1, 1 + drift, 60_000)).toBe(true);
  expect(amountDifferenceIsNoise(1, 1 - drift, 60_000)).toBe(true);
});

it.each([0.00001, 0.0005])("records a %s BTC buy and sale at $60,000", (change) => {
  expect(amountDifferenceIsNoise(1, 1 + change, 60_000)).toBe(false);
  expect(amountDifferenceIsNoise(1, 1 - change, 60_000)).toBe(false);
});

it("records a fractional stock trade worth six cents", () => {
  expect(amountDifferenceIsNoise(1, 1.0003, 200)).toBe(false);
});

it("applies the 0.1% cap even when the value is below one cent", () => {
  expect(amountDifferenceIsNoise(1_000_000, 1_000_900, 0.000001)).toBe(true);
  expect(amountDifferenceIsNoise(1_000_000, 1_001_100, 0.000001)).toBe(false);
  expect(amountDifferenceIsNoise(1_000_000, 1_000_900, 0.0001)).toBe(false);
});

it.each([undefined, 0, -1, NaN, Infinity])("records a change when the USD price is %s", (price) => {
  expect(amountDifferenceIsNoise(1, 1 + 1e-13, price)).toBe(false);
});

it("records a new holding and a complete disappearance", () => {
  expect(amountsMatchForRefresh(0, 1e-13, 60_000)).toBe(false);
  expect(amountsMatchForRefresh(1e-13, 0, 60_000)).toBe(false);
});
