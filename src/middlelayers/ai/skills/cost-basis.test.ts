import { beforeEach, describe, expect, it, vi } from "vitest";
import skill from "./cost-basis";
import { getCostBasisMethod } from "../../configuration";
import { loadCostBasisLedger } from "../../cost-basis-data";
import type { CostBasisEvent, CostBasisWarning } from "../../cost-basis";

vi.mock("../../configuration", () => ({ getCostBasisMethod: vi.fn() }));
vi.mock("../../cost-basis-data", () => ({ loadCostBasisLedger: vi.fn() }));
vi.mock("../../wallet", () => ({
  WalletAnalyzer: class {
    async listWalletAliases(wallets: string[]) {
      const names: Record<string, string> = { ["1".repeat(32)]: "Hot wallet", ["2".repeat(32)]: "Cold wallet" };
      return Object.fromEntries(wallets.map((wallet) => [wallet, { wallet, alias: names[wallet] ?? wallet }]));
    }
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCostBasisMethod).mockResolvedValue("HIFO");
});

it("reads the saved method and returns realized gains without writing configuration", async () => {
  vi.mocked(loadCostBasisLedger).mockResolvedValue({ events: [], report: {
    method: "HIFO", disposals: [], openLots: [], unrealized: [], warnings: [], assets: [],
    totals: { proceeds: 200, costBasis: 100, gainLoss: 100, shortTerm: 100, longTerm: 0 },
  } });
  const result = await skill.run({ from: "2025-01-01", to: "2025-12-31" }, {
    baseCurrency: { currency: "EUR", rate: 0.9, alias: "Euro", symbol: "€" },
  });
  expect(loadCostBasisLedger).toHaveBeenCalledWith(expect.objectContaining({
    method: "HIFO", from: "2025-01-01", to: "2025-12-31",
  }));
  expect(result.data).toMatchObject({
    method: "HIFO", totalsUsd: { gainLoss: 100 }, totalsInBase: { gainLoss: 90 },
  });
});

it("falls back to the saved method for an invalid model supplied method", async () => {
  vi.mocked(loadCostBasisLedger).mockResolvedValue({ events: [], report: {
    method: "HIFO", disposals: [], openLots: [], unrealized: [], warnings: [], assets: [],
    totals: { proceeds: 0, costBasis: 0, gainLoss: 0, shortTerm: 0, longTerm: 0 },
  } });
  const result = await skill.run({ method: "fifo" }, {
    baseCurrency: { currency: "USD", rate: 1, alias: "US Dollar", symbol: "$" },
  });
  expect(loadCostBasisLedger).toHaveBeenCalledWith(expect.objectContaining({ method: "HIFO" }));
  expect(result.data).toMatchObject({ method: "HIFO" });
});

describe("data gap warnings", () => {
  const DAY = 86_400_000;
  // Stored wallet identities are md5 hex strings.
  const HOT = "1".repeat(32);
  const COLD = "2".repeat(32);
  const start = Date.parse("2025-01-01T00:00:00.000Z");
  function bigLedger() {
    const events: CostBasisEvent[] = [];
    const warnings: CostBasisWarning[] = [];
    for (let i = 0; i < 2500; i++) {
      const symbol = `T${i % 60}`;
      const date = new Date(start + i * 3_600_000).toISOString();
      events.push({ id: `e${i}`, date, type: "sell", assetType: "crypto", symbol, wallet: i % 2 ? HOT : COLD, amount: 0.001, price: 100, possibleTransfer: true });
      warnings.push({ code: i % 3 ? "possible-transfer" : "missing-lots", eventId: `e${i}`, date, assetType: "crypto", symbol, amount: 0.001 });
    }
    events.push({ id: "big-out", date: new Date(start + 5 * DAY).toISOString(), type: "withdraw", assetType: "crypto", symbol: "BTC", wallet: HOT, amount: 1, price: 60_000 });
    events.push({ id: "big-in", date: new Date(start + 6 * DAY).toISOString(), type: "deposit", assetType: "crypto", symbol: "BTC", wallet: COLD, amount: 0.992, price: 60_000 });
    warnings.push({ code: "unknown-disposal", eventId: "big-out", date: events.at(-2)!.date, assetType: "crypto", symbol: "BTC", amount: 1 });
    warnings.push({ code: "unknown-basis", eventId: "big-in", date: events.at(-1)!.date, assetType: "crypto", symbol: "BTC", amount: 0.992 });
    const disposals = Array.from({ length: 300 }, (_, i) => ({
      eventId: `d${i}`, lotId: `l${i}`, assetType: "crypto" as const, symbol: "BTC", acquiredAt: "2024-01-01", disposedAt: "2025-01-01",
      amount: 1, proceeds: 10 + i, costBasis: 10, gainLoss: i, term: "long" as const, method: "FIFO" as const,
    }));
    return { events, report: {
      method: "FIFO" as const, disposals, openLots: [], unrealized: [], warnings, assets: [],
      totals: { proceeds: 0, costBasis: 0, gainLoss: 0, shortTerm: 0, longTerm: 0 },
    } };
  }

  it("aggregates every warning instead of passing the first 100, with a bounded payload", async () => {
    vi.mocked(loadCostBasisLedger).mockResolvedValue(bigLedger());
    const result = await skill.run({ method: "FIFO" }, { baseCurrency: { currency: "USD", rate: 1, alias: "USD", symbol: "$" } });
    const data = result.data as any;
    expect(data.warningCount).toBe(2502);
    expect(data.warnings).toBeUndefined();
    const summary = data.warningSummary;
    expect(summary.total).toBe(2502);
    expect(summary.byCode.reduce((sum: number, entry: { count: number }) => sum + entry.count, 0)).toBe(2502);
    expect(summary.groups.reduce((sum: number, group: { count: number }) => sum + group.count, 0) + summary.omittedWarningCount).toBe(2502);
    expect(summary.groupsOmitted).toBeGreaterThan(0);
    expect(summary.byValueUsd.under1).toBe(2500);
    expect(data.disposalCount).toBe(300);
    expect(data.disposals).toHaveLength(15);
    expect(data.disposalsOmitted).toBe(285);
    expect(data.disposals[0].gainLoss).toBe(299);
    expect(JSON.stringify(result.data).length).toBeLessThan(16_000);
    // Wallets are listed once; rows refer to them by a short label.
    expect(Object.values(data.wallets)).toEqual(expect.arrayContaining([{ wallet: HOT, sourceName: "Hot wallet" }]));
    expect(JSON.stringify(data.warningSummary)).not.toContain(HOT);
    expect(result.text).toContain("2502 data gap warning(s)");
    expect(result.text).toContain("possible-transfer 1666");
    expect(result.text).toContain("2500 under $1");
  });

  it("lists the unpaired transfer with its candidate and the source names", async () => {
    vi.mocked(loadCostBasisLedger).mockResolvedValue(bigLedger());
    const result = await skill.run({}, { baseCurrency: { currency: "USD", rate: 1, alias: "USD", symbol: "$" } });
    const gaps = (result.data as any).transferGaps;
    expect(gaps.gaps[0]).toMatchObject({
      eventId: "big-out", symbol: "BTC",
      candidates: [expect.objectContaining({ eventId: "big-in", amountShortfallPct: 0.8, hoursAfter: 24 })],
    });
    const wallets = (result.data as any).wallets;
    expect(wallets[gaps.gaps[0].wallet]).toEqual({ wallet: HOT, sourceName: "Hot wallet" });
    expect(wallets[gaps.gaps[0].candidates[0].wallet]).toEqual({ wallet: COLD, sourceName: "Cold wallet" });
    expect(gaps.totalOutbound).toBe(gaps.shown + gaps.omitted);
    expect(result.text).toMatch(/1 with a likely inbound match/);
  });
});
