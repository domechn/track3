import { expect, it } from "vitest";
import { mergePortfoliosWithBaseline } from "./portfolio-baseline";
import type { AssetModel } from "./types";

it("uses a vanished crypto asset's quote rather than a same-symbol stock quote", () => {
  const baseline = {
    id: 1, uuid: "old", createdAt: "2024-01-01T00:00:00.000Z",
    symbol: "BTC", assetType: "crypto" as const, wallet: "crypto-wallet",
    amount: 1, value: 50000, price: 50000,
  };
  const result = mergePortfoliosWithBaseline({
    coins: [{ symbol: "BTC", assetType: "stock", wallet: "broker", amount: 1, price: { value: 35, base: "usd" } }],
    failedSources: [],
  }, [baseline as AssetModel]);
  expect(result.coins.find((coin) => coin.assetType === "crypto")?.price).toEqual({ value: 50000, base: "usd" });
});
