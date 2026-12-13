import { expect, it } from "vitest";
import { prettyNumberKeepNDigitsAfterDecimalPoint, prettyPriceNumberToLocaleString } from "./currency";

it("keeps the first significant digit of a small coin price", () => {
  expect(prettyPriceNumberToLocaleString(0.00001234)).toBe("0.0(4)1234");
  expect(prettyPriceNumberToLocaleString(0.00000001)).toBe("0.0(7)1");
});

it("formats a very small finite price without exceeding toFixed precision", () => {
  expect(prettyPriceNumberToLocaleString(1e-100)).toBe("0.0(99)1");
  expect(prettyPriceNumberToLocaleString(1.2e-100)).toBe("0.0(99)12");
});

it("uses the rounded value when trimming a zero fractional suffix", () => {
  expect(prettyNumberKeepNDigitsAfterDecimalPoint(1.9999, 2)).toBe("2");
  expect(prettyNumberKeepNDigitsAfterDecimalPoint(-0.001, 2)).toBe("0");
  expect(prettyNumberKeepNDigitsAfterDecimalPoint(19.9, 0)).toBe("20");
});
