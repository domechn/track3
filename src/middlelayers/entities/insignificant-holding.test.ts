import { describe, expect, it } from "vitest";
import { isInsignificantHolding } from "./insignificant-holding";

describe("isInsignificantHolding", () => {
  it.each([
    [{ symbol: "DUST", assetType: "crypto", value: 0.4 }, true],
    [{ symbol: "DUST", assetType: "crypto", value: 1 }, false],
    [{ symbol: "DUST", assetType: "crypto", value: 4 }, false],
    [{ symbol: "USD", assetType: "stock", value: 0.5 }, false],
    [{ symbol: "EUR", assetType: "stock", value: 0.5 }, false],
    [{ symbol: "JPY", assetType: "stock", value: 0.5 }, false],
    [{ symbol: "CNY", assetType: "stock", value: 0.5 }, false],
    [{ symbol: "HKD", assetType: "stock", value: 0.5 }, false],
    [{ symbol: "USDC", assetType: "crypto", value: 0.05, isStableCoin: true }, true],
    [{ symbol: "USDC", assetType: "crypto", value: 0.1, isStableCoin: true }, false],
    [{ symbol: "USDC", assetType: "crypto", value: 0.5, isStableCoin: true }, false],
    [{ symbol: "USDC", assetType: "crypto", value: 0.98, isStableCoin: true }, false],
    [{ symbol: "DUST", assetType: "crypto", value: 0.0005, price: 1 }, true],
    [{ symbol: "USDC", assetType: "crypto", value: 5, isStableCoin: true }, false],
    [{ symbol: "DUST", assetType: "crypto", value: 0.4, customPrice: true }, false],
    [{ symbol: "USD", assetType: "crypto", value: 0.4, isBrokerCash: true }, false],
    [{ symbol: "DUST", assetType: "crypto", value: Number.NaN }, false],
    [{ symbol: "DUST", assetType: "crypto", value: Number.POSITIVE_INFINITY }, false],
    [{ symbol: "DUST", assetType: "crypto", value: 0, price: 0 }, false],
    [{ symbol: "DUST", assetType: "crypto", value: 0.5, price: undefined }, false],
  ] as const)("classifies %o as %s", (holding, expected) => {
    expect(isInsignificantHolding(holding)).toBe(expected);
  });
});
