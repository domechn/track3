import { describe, expect, it } from "vitest";

import {
  buildAssetDetailsPath,
  formatAssetLabel,
  parseAssetTypeSearchParam,
} from "@/utils/assets";

describe("formatAssetLabel", () => {
  it("returns the raw symbol for stock assets", () => {
    expect(formatAssetLabel({ symbol: "AAPL", assetType: "stock" })).toBe(
      "AAPL",
    );
  });

  it("returns the raw symbol for crypto assets", () => {
    expect(formatAssetLabel({ symbol: "BTC", assetType: "crypto" })).toBe(
      "BTC",
    );
  });
});

describe("parseAssetTypeSearchParam", () => {
  it("keeps fiat apart from crypto and stock, and defaults unknown values to crypto", () => {
    expect(parseAssetTypeSearchParam("fiat")).toBe("fiat");
    expect(parseAssetTypeSearchParam("stock")).toBe("stock");
    expect(parseAssetTypeSearchParam("crypto")).toBe("crypto");
    expect(parseAssetTypeSearchParam("cash")).toBe("crypto");
    expect(parseAssetTypeSearchParam(null)).toBe("crypto");
    expect(buildAssetDetailsPath({ symbol: "HKD", assetType: "fiat" })).toBe("/coins/HKD?assetType=fiat");
  });
});
