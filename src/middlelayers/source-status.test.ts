import { expect, it } from "vitest";
import { normalizeSourceStatuses, sourceIdentity, sortSourceStatuses } from "./source-status";

it("keeps the quota reason in refresh status", () => {
  expect(normalizeSourceStatuses([{
    sourceId: "erc20:0", label: "Wallet", status: "failed", category: "quota",
  }])[0].category).toBe("quota");
});

it("persists an approved Pro service detail and drops provider text", () => {
  expect(normalizeSourceStatuses([
    { sourceId: "erc20:0", label: "ERC20", status: "failed", category: "service",
      detail: "ERC20 balance provider is not configured" },
    { sourceId: "trc20:0", label: "TRC20", status: "failed", category: "service",
      detail: "No duneApiKey or defiApiKey or debankApiKey" },
  ])).toEqual([
    { sourceId: "erc20:0", label: "ERC20", status: "failed", category: "service",
      detail: "ERC20 balance provider is not configured" },
    { sourceId: "trc20:0", label: "TRC20", status: "failed", category: "service" },
  ]);
});

it("loads old saved statuses with their original label", () => {
  expect(normalizeSourceStatuses([{ sourceId: "btc:0", label: "Main", status: "failed" }]))
    .toEqual([{ sourceId: "btc:0", label: "Main", status: "failed" }]);
  expect(sourceIdentity({ sourceId: "btc:0", label: "Main", status: "failed" })).toBe("Main");
});

it("does not add identity hashes to the persisted status format", () => {
  expect(normalizeSourceStatuses([
    { sourceId: "cex:0", label: "Main", status: "failed",
      identityHash: "0123456789abcdef0123456789abcdef" },
    { sourceId: "cex:1", label: "Other", status: "ok", identityHash: "plain-api-key" },
  ])).toEqual([
    { sourceId: "cex:0", label: "Main", status: "failed" },
    { sourceId: "cex:1", label: "Other", status: "ok" },
  ]);
});

it("rejects unmasked hints and upstream error text at the storage boundary", () => {
  const statuses = normalizeSourceStatuses([{
    sourceId: "cex:0", label: "Main", kind: "exchange", provider: "Binance",
    hint: "full-api-key-secret", status: "failed", detail: "secret-token", category: "auth",
  }]);
  expect(JSON.stringify(statuses)).not.toContain("full-api-key-secret");
  expect(JSON.stringify(statuses)).not.toContain("secret-token");
});

it("loads older prefixed API key hints as masked values without English copy", () => {
  expect(normalizeSourceStatuses([{
    sourceId: "cex:0", label: "Main", kind: "exchange", provider: "Binance",
    hint: "API key ab12…9xyz", status: "failed",
  }])).toEqual([{
    sourceId: "cex:0", label: "Main", kind: "exchange", provider: "Binance",
    hint: "ab12…9xyz", status: "failed",
  }]);
});

it("orders failed sources before stale and current sources", () => {
  const statuses = [
    { sourceId: "a", label: "A", status: "ok" as const },
    { sourceId: "b", label: "B", status: "stale" as const },
    { sourceId: "c", label: "C", status: "failed" as const },
  ];
  expect(sortSourceStatuses(statuses).map((source) => source.sourceId)).toEqual(["c", "b", "a"]);
});

it("preserves only safe partial endpoint names from persisted statuses", () => {
  expect(normalizeSourceStatuses([
    { sourceId: "cex:0", label: "Gate", status: "partial", partial: {
      category: "network", endpoints: ["Earn", "https://secret.test/key", "Portfolio INTX"], lowerThanPrevious: true,
    } },
  ])).toEqual([
    { sourceId: "cex:0", label: "Gate", status: "partial", partial: {
      category: "network", endpoints: ["Earn", "Portfolio INTX"], lowerThanPrevious: true,
    } },
  ]);
});

it("drops a DEFAULT portfolio warning from saved partial status", () => {
  expect(normalizeSourceStatuses([{ sourceId: "cex:0", label: "Coinbase", status: "partial",
    partial: { category: "auth", endpoints: ["Portfolio DEFAULT", "Portfolio INTX"] } }])[0].partial?.endpoints)
    .toEqual(["Portfolio INTX"]);
});

it("preserves safe IBKR warning counts and token guidance through status storage", () => {
  expect(normalizeSourceStatuses([
    { sourceId: "stock:0", label: "IBKR", status: "partial", partial: {
      category: "other", endpoints: ["IBKR cash", "IBKR positions: OPT x2, BOND x1",
        "IBKR positions: OPT x2; token=secret"],
    } },
    { sourceId: "stock:1", label: "IBKR", status: "stale", category: "auth",
      detail: "IBKR token expired" },
  ])).toMatchObject([
    { partial: { endpoints: ["IBKR cash", "IBKR positions: OPT x2, BOND x1"] } },
    { detail: "IBKR token expired" },
  ]);
});

it("keeps only the safe IBKR access denied reason from source status input", () => {
  expect(normalizeSourceStatuses([
    { sourceId: "stock:0", label: "IBKR", status: "stale", category: "network",
      detail: "IBKR access denied" },
    { sourceId: "stock:1", label: "IBKR", status: "stale", category: "network",
      detail: "<title>Access Denied</title> t=secret" },
  ])).toEqual([
    { sourceId: "stock:0", label: "IBKR", status: "stale", category: "network",
      detail: "IBKR access denied" },
    { sourceId: "stock:1", label: "IBKR", status: "stale", category: "network" },
  ]);
});
