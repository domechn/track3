import { describe, expect, it } from "vitest";
import { combineCoinLists, calculateTotalValue } from "./coins";
import { WalletCoin } from "../types";

describe("asset type aware coin utilities", () => {
  it("shows that plain float accumulation depends on source order but combined BTC does not", () => {
    const amounts = [0.1, 0.2, 0.3];
    expect(amounts.reduce((sum, amount) => sum + amount, 0))
      .not.toBe([...amounts].reverse().reduce((sum, amount) => sum + amount, 0));
    const combine = (values: number[]) => combineCoinLists(values.map((amount) => [
      { wallet: "Main (2)", symbol: "BTC", assetType: "crypto", amount },
    ]))[0].amount;
    expect(combine(amounts)).toBe(combine([...amounts].reverse()));
  });
  it("keeps the first available rule when duplicate custom rows are combined", () => {
    const price = { kind: "manual" as const, usd: 0.42, setAt: "2026-11-01T10:00:00.000Z" };
    const result = combineCoinLists([[
      { wallet: "others", symbol: "NOVA", amount: 2, assetType: "crypto" },
      { wallet: "others", symbol: "NOVA", amount: 3, assetType: "crypto", customPrice: price },
    ]]);
    expect(result).toEqual([expect.objectContaining({ symbol: "NOVA", amount: 5, customPrice: price })]);
  });

  it("does not merge stock and crypto assets with the same wallet and symbol", () => {
    const result = combineCoinLists([
      [
        {
          wallet: "broker-1",
          symbol: "BTC",
          amount: 1,
          assetType: "crypto",
        },
      ],
      [
        {
          wallet: "broker-1",
          symbol: "BTC",
          amount: 2,
          assetType: "stock",
          price: { value: 5, base: "usd" },
        },
      ],
    ] as WalletCoin[][]);

    expect(result).toEqual([
      {
        wallet: "broker-1",
        symbol: "BTC",
        amount: 1,
        assetType: "crypto",
        price: undefined,
      },
      {
        wallet: "broker-1",
        symbol: "BTC",
        amount: 2,
        assetType: "stock",
        price: { value: 5, base: "usd" },
      },
    ]);
  });

  it("preserves asset type while calculating USD value", () => {
    const result = calculateTotalValue(
      [
        {
          wallet: "broker-1",
          symbol: "AAPL",
          amount: 3,
          assetType: "stock",
        },
      ] as WalletCoin[],
      { AAPL: 200 },
    );

    expect(result).toEqual([
      {
        wallet: "broker-1",
        symbol: "AAPL",
        amount: 3,
        assetType: "stock",
        price: 200,
        usdValue: 600,
      },
    ]);
  });

  it("prefers asset-type-specific price keys when the same symbol exists across asset classes", () => {
    const result = calculateTotalValue(
      [
        {
          wallet: "wallet-1",
          symbol: "BTC",
          amount: 1,
          assetType: "crypto",
        },
        {
          wallet: "broker-1",
          symbol: "BTC",
          amount: 2,
          assetType: "stock",
        },
      ] as WalletCoin[],
      {
        "crypto:BTC": 100000,
        "stock:BTC": 15,
      },
    );

    expect(result).toEqual([
      {
        wallet: "wallet-1",
        symbol: "BTC",
        amount: 1,
        assetType: "crypto",
        price: 100000,
        usdValue: 100000,
      },
      {
        wallet: "broker-1",
        symbol: "BTC",
        amount: 2,
        assetType: "stock",
        price: 15,
        usdValue: 30,
      },
    ]);
  });
});
