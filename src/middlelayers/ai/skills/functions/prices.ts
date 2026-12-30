// Atomic price lookups.

import { invoke } from "@tauri-apps/api/core";
import { fetchStockPrices } from "../../../datafetch/utils/price";
import { ASSET_HANDLER } from "../../../entities/assets";
import { isBrokerCashSymbol } from "../../../entities/currency";
import { trace } from "./trace";

export interface PriceEntry {
  priceUsd: number;
  type: "crypto" | "stock";
}

export type PriceMap = Record<string, PriceEntry>;

/** Fetch crypto prices from CoinGecko (via Rust command). */
export async function getCryptoPrices(symbols: string[], signal?: AbortSignal): Promise<Record<string, number>> {
  trace("getCryptoPrices", symbols.join(","));
  if (symbols.length === 0) return {};
  if (signal?.aborted) return {};
  try {
    const map = await invoke<Record<string, number>>("query_coins_prices", {
      symbols,
    });
    trace("getCryptoPrices", "->", Object.keys(map).length, "prices from invoke");
    const result: Record<string, number> = {};
    for (const sym of symbols) {
      const usd = Number(map?.[sym] ?? map?.[sym.toUpperCase()] ?? 0);
      if (Number.isFinite(usd) && usd > 0) result[sym] = usd;
    }
    return result;
  } catch {
    return {};
  }
}

/** Fetch stock prices from broker endpoint. */
export async function getStockPrices(symbols: string[], signal?: AbortSignal): Promise<Record<string, number>> {
  trace("getStockPrices", symbols.join(","));
  const quoteSymbols = symbols.filter((symbol) => !isBrokerCashSymbol(symbol));
  if (quoteSymbols.length === 0) return {};
  if (signal?.aborted) return {};
  try {
    const usdPrices = await fetchStockPrices(quoteSymbols);
    trace("getStockPrices", "->", Object.keys(usdPrices).length, "prices from fetch");
    const result: Record<string, number> = {};
    for (const sym of quoteSymbols) {
      const usd = usdPrices[sym] ?? usdPrices[sym.toUpperCase()] ?? 0;
      if (Number.isFinite(usd) && usd > 0) result[sym] = usd;
    }
    return result;
  } catch {
    return {};
  }
}

/** Resolve known symbols from the local asset table. */
export async function knownCryptoSymbols(): Promise<Set<string>> {
  try {
    const all = await ASSET_HANDLER.listAssetsAfterCreatedAt(undefined, 5000);
    return new Set(all.filter((asset) => asset.assetType !== "stock" && asset.assetType !== "fiat").map((asset) => asset.symbol.toUpperCase()));
  } catch {
    return new Set();
  }
}

export async function knownStockSymbols(): Promise<Set<string>> {
  try {
    const all = await ASSET_HANDLER.listAssetsAfterCreatedAt(undefined, 5000);
    const set = new Set<string>();
    for (const a of all) {
      if (a.assetType === "stock") {
        set.add(a.symbol.toUpperCase());
      }
    }
    return set;
  } catch {
    return new Set();
  }
}

/**
 * Auto-detect asset class and fetch prices. Falls back: try crypto
 * first for unknown symbols, then stock.
 */
export async function getPrices(
  symbols: string[],
  type: "crypto" | "stock" | "auto" = "auto",
  signal?: AbortSignal,
): Promise<PriceMap> {
  trace("getPrices", "type:", type, "symbols:", symbols.join(","));
  if (symbols.length === 0) return {};
  if (signal?.aborted) return {};

  const prices: PriceMap = {};

  if (type === "crypto") {
    const crypto = await getCryptoPrices(symbols, signal);
    for (const sym of symbols) {
      if (crypto[sym]) prices[sym] = { priceUsd: crypto[sym]!, type: "crypto" };
    }
    return prices;
  }

  if (type === "stock") {
    const stock = await getStockPrices(symbols, signal);
    for (const sym of symbols) {
      if (stock[sym]) prices[sym] = { priceUsd: stock[sym]!, type: "stock" };
    }
    return prices;
  }

  // auto mode
  const autoSymbols = symbols.filter((symbol) => !isBrokerCashSymbol(symbol));
  if (autoSymbols.length === 0) return {};
  const knownCrypto = await knownCryptoSymbols();
  const knownStock = await knownStockSymbols();
  for (const symbol of knownStock) knownCrypto.delete(symbol);

  const cryptoSyms = autoSymbols.filter((s) => knownCrypto.has(s));
  const stockSyms = autoSymbols.filter((s) => knownStock.has(s) && !knownCrypto.has(s));
  const leftover = autoSymbols.filter(
    (s) => !cryptoSyms.includes(s) && !stockSyms.includes(s),
  );

  // Try crypto for known crypto + leftovers
  const crypto = await getCryptoPrices([...cryptoSyms, ...leftover], signal);
  for (const sym of [...cryptoSyms, ...leftover]) {
    if (crypto[sym]) prices[sym] = { priceUsd: crypto[sym]!, type: "crypto" };
  }

  // Try stock for known stock + leftovers that crypto didn't return
  const stockLeftover = stockSyms.filter((s) => !prices[s]);
  const stillMissing = leftover.filter((s) => !prices[s]);
  const stock = await getStockPrices([...stockLeftover, ...stillMissing], signal);
  for (const sym of [...stockLeftover, ...stillMissing]) {
    if (stock[sym]) prices[sym] = { priceUsd: stock[sym]!, type: "stock" };
  }

  trace("getPrices", "->", Object.keys(prices).length, "resolved");
  return prices;
}
