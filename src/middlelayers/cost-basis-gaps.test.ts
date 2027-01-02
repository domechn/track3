import { describe, expect, it } from "vitest";
import { calculateCostBasis, fromStoredTransactions } from "./cost-basis";
import type { CostBasisEvent, CostBasisWarning } from "./cost-basis";
import { findTransferGaps, summarizeCostBasisWarnings } from "./cost-basis-gaps";

const DAY = 86_400_000;
const start = Date.parse("2025-01-01T00:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

type Stored = Parameters<typeof fromStoredTransactions>[0][number];
let nextId = 1;
const row = (at: number, txnType: string, symbol: string, wallet: string, amount: number, price: number, uuid = `r${at}`): Stored => ({
  id: nextId++, uuid, assetType: "crypto", symbol, wallet, amount, price, txnType, txnCreatedAt: iso(at),
});

// Refresh-derived history like the owner's: every refresh writes balance
// differences. Gas spent from a hot wallet (a tiny ETH "sell") lands in the
// same refresh as staking rewards in another wallet (a tiny ETH "buy"), so
// each refresh adds a possible-transfer warning, and once the lots are used
// up a missing-lots warning as well.
function refreshHistory(): Stored[] {
  nextId = 1;
  const rows: Stored[] = [row(start, "buy", "ETH", "hot", 0.2, 2000)];
  for (let i = 1; i <= 1300; i++) {
    const at = start + i * 3_600_000;
    rows.push(row(at, "sell", "ETH", "hot", 0.0004, 2000));
    rows.push(row(at, "buy", "ETH", "staking", 0.00001, 2000));
  }
  // A large exchange withdrawal that arrives 2 days later, 0.5% short,
  // after other refreshes: not paired by the ledger (only the next refresh
  // is checked for sells).
  rows.push(row(start + 10 * DAY, "buy", "BTC", "exchange", 2, 60_000));
  rows.push(row(start + 20 * DAY, "sell", "BTC", "exchange", 1, 60_000));
  rows.push(row(start + 21 * DAY, "buy", "BTC", "exchange", 0.01, 60_000));
  rows.push(row(start + 22 * DAY, "buy", "BTC", "ledger", 0.995, 60_000));
  // A withdrawal whose deposit lost more than 1% on the way.
  rows.push(row(start + 30 * DAY, "withdraw", "USDT", "exchange", 5000, 1));
  rows.push(row(start + 31 * DAY, "deposit", "USDT", "wallet", 4900, 1));
  return rows;
}

function ledger() {
  const events = fromStoredTransactions(refreshHistory());
  const result = calculateCostBasis(events, { method: "FIFO" });
  return { events, warnings: result.warnings };
}

describe("summarizeCostBasisWarnings", () => {
  it("accounts for every warning in a 2000+ warning ledger while staying small", () => {
    const { events, warnings } = ledger();
    expect(warnings.length).toBeGreaterThan(2000);
    const summary = summarizeCostBasisWarnings(warnings, events, { maxGroups: 5, examplesPerGroup: 3 });

    expect(summary.total).toBe(warnings.length);
    expect(summary.byCode.reduce((sum, entry) => sum + entry.count, 0)).toBe(warnings.length);
    const groupCounted = summary.groups.reduce((sum, group) => sum + group.count, 0);
    expect(groupCounted + summary.omittedWarningCount).toBe(warnings.length);
    expect(summary.groupCount).toBe(summary.groups.length + summary.groupsOmitted);
    expect(summary.byValueUsd.under1 + summary.byValueUsd.from1To100 + summary.byValueUsd.atLeast100 + summary.byValueUsd.unpriced)
      .toBe(warnings.length);
    // One refresh row can raise two warnings, so events are counted apart.
    expect(summary.distinctEvents).toBeLessThan(warnings.length);
    expect(JSON.stringify(summary).length).toBeLessThan(6_000);
  });

  it("shows that the bulk is sub-dollar gas rows and keeps the largest examples per group", () => {
    const { events, warnings } = ledger();
    const summary = summarizeCostBasisWarnings(warnings, events);
    expect(summary.byValueUsd.under1).toBeGreaterThan(2000);
    const possible = summary.groups.find((group) => group.code === "possible-transfer" && group.symbol === "ETH")!;
    expect(possible).toMatchObject({ assetType: "crypto", count: 1300, firstDate: iso(start + 3_600_000), lastDate: iso(start + 1300 * 3_600_000) });
    expect(possible.totalAmount).toBeCloseTo(0.52);
    expect(possible.totalValueUsd).toBeCloseTo(1040);
    expect(possible.examples).toHaveLength(3);
    expect(possible.examples[0]).toMatchObject({ wallet: "hot", amount: 0.0004, txnType: "sell" });
    // Groups are ordered by value: the BTC and USDT gaps come before ETH dust.
    expect(summary.groups[0].totalValueUsd).toBeGreaterThanOrEqual(summary.groups[1].totalValueUsd);
  });

  it("orders examples by value, largest first", () => {
    const events: CostBasisEvent[] = [1, 5, 3].map((amount, i) => ({
      id: `e${i}`, date: iso(start + i * DAY), type: "withdraw", assetType: "crypto", symbol: "BTC",
      wallet: "w", amount, price: 10,
    }));
    const warnings: CostBasisWarning[] = events.map((event) => ({
      code: "unknown-disposal", eventId: event.id, date: event.date, assetType: "crypto", symbol: "BTC", amount: event.amount,
    }));
    const [group] = summarizeCostBasisWarnings(warnings, events, { examplesPerGroup: 2 }).groups;
    expect(group.examples.map((example) => example.amount)).toEqual([5, 3]);
    expect(group).toMatchObject({ count: 3, totalAmount: 9, totalValueUsd: 90, firstDate: events[0].date, lastDate: events[2].date });
  });
});

describe("findTransferGaps", () => {
  it("lists unmatched outbound transfers, largest value first, with inbound candidates from code", () => {
    const { events, warnings } = ledger();
    const result = findTransferGaps(events, warnings, { limit: 3 });
    expect(result.shown).toBe(3);
    expect(result.totalOutbound).toBe(result.shown + result.omitted);
    const [btc, usdt] = result.gaps;
    expect(btc).toMatchObject({ symbol: "BTC", wallet: "exchange", amount: 1, valueUsd: 60_000, txnType: "sell", warned: false });
    expect(btc.candidates).toEqual([expect.objectContaining({
      wallet: "ledger", amount: 0.995, hoursAfter: 48,
    })]);
    expect(btc.candidates[0].amountShortfallPct).toBeCloseTo(0.5);
    // 2% short is outside the 0..1% window, so no candidate is offered.
    expect(usdt).toMatchObject({ symbol: "USDT", txnType: "withdraw", warned: true, codes: ["unknown-disposal", "missing-lots"], candidates: [] });
    expect(JSON.stringify(result).length).toBeLessThan(3_000);
  });

  it("only offers same-asset, other-wallet inbound rows from one day before to seven days after, at most 1% short", () => {
    const out: CostBasisEvent = {
      id: "out", date: iso(start), type: "withdraw", assetType: "crypto", symbol: "ETH", wallet: "a", amount: 10, price: 2000,
    };
    const inbound = (id: string, offsetHours: number, amount: number, rest: Partial<CostBasisEvent> = {}): CostBasisEvent => ({
      id, date: iso(start + offsetHours * 3_600_000), type: "deposit", assetType: "crypto", symbol: "ETH", wallet: "b", amount, price: 2000, ...rest,
    });
    const events = [
      out,
      inbound("ok-late", 7 * 24, 9.95),
      inbound("ok-early", -20, 10),
      inbound("too-early", -25, 10),
      inbound("too-late", 7 * 24 + 1, 10),
      inbound("too-short", 1, 9.8),
      inbound("too-much", 1, 10.01),
      inbound("same-wallet", 1, 10, { wallet: "a" }),
      inbound("other-asset", 1, 10, { symbol: "ETC" }),
      inbound("stock", 1, 10, { assetType: "stock" }),
      inbound("outbound", 1, 10, { type: "sell" }),
    ];
    const warnings: CostBasisWarning[] = [{ code: "unknown-disposal", eventId: "out", date: out.date, assetType: "crypto", symbol: "ETH", amount: 10 }];
    const [gap] = findTransferGaps(events, warnings, { candidatesPerGap: 5 }).gaps;
    expect(gap.candidates.map((candidate) => candidate.eventId)).toEqual(["ok-early", "ok-late"]);
  });

  it("skips outbound rows the ledger already paired as transfers", () => {
    nextId = 1;
    const events = fromStoredTransactions([
      row(start, "withdraw", "ETH", "a", 1, 2000),
      row(start + DAY, "deposit", "ETH", "b", 0.999, 2000),
    ]);
    const { warnings } = calculateCostBasis(events, { method: "FIFO" });
    expect(findTransferGaps(events, warnings).gaps).toEqual([]);
  });
});
