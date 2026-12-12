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

it("ignores sub-cent BTC moves in a holding worth less than one dollar", () => {
  expect(amountsMatchForRefresh(3e-7, 3.1e-7, 47_300)).toBe(true);
  expect(amountsMatchForRefresh(3e-7, 2.9e-7, 47_300)).toBe(true);
  expect(amountsMatchForRefresh(3e-6, 3.1e-6, 47_300)).toBe(true);
  expect(amountsMatchForRefresh(3e-6, 2.9e-6, 47_300)).toBe(true);
});

it("records a sub-dollar holding's move when it is worth at least one cent", () => {
  expect(amountsMatchForRefresh(3e-6, 3.5e-6, 47_300)).toBe(false);
  expect(amountsMatchForRefresh(3e-6, 2.5e-6, 47_300)).toBe(false);
});

it("keeps the relative cap for holdings worth at least one dollar", () => {
  expect(amountsMatchForRefresh(0.05, 0.0500001, 47_300)).toBe(true);
  expect(amountsMatchForRefresh(0.05, 0.0498, 47_300)).toBe(false);
});

it.each([undefined, 0])("does not ignore a tiny holding's move without a positive price: %s", (price) => {
  expect(amountsMatchForRefresh(3e-7, 3.1e-7, price)).toBe(false);
});

it.each([undefined, 0, -1, NaN, Infinity])("records a change when the USD price is %s", (price) => {
  expect(amountDifferenceIsNoise(1, 1 + 1e-13, price)).toBe(false);
});

it("records a new holding and a complete disappearance", () => {
  expect(amountsMatchForRefresh(0, 1e-13, 60_000)).toBe(false);
  expect(amountsMatchForRefresh(1e-13, 0, 60_000)).toBe(false);
});
