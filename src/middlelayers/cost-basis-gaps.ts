// Read-only views over cost basis data gaps for the assistant.
//
// The ledger raises one warning per code per event, and refresh-derived
// transactions produce an event for every balance change, so a long
// history easily has thousands of warnings. These helpers fold all of
// them into a bounded summary (nothing is dropped from the counts), and
// list outbound rows that look like unpaired transfers together with the
// inbound rows that could be their other half. Nothing here changes the
// cost basis calculation or writes anything.

import type { AssetType } from "./datafetch/types";
import type { CostBasisEvent, CostBasisWarning } from "./cost-basis";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type WarningExample = {
  eventId: string;
  date: string;
  txnType?: CostBasisEvent["type"];
  wallet?: string;
  amount: number;
  valueUsd?: number;
};

export type WarningGroup = {
  code: CostBasisWarning["code"];
  assetType: AssetType;
  symbol: string;
  count: number;
  totalAmount: number;
  totalValueUsd: number;
  firstDate: string;
  lastDate: string;
  /** Largest by value (or amount when unpriced). */
  examples: WarningExample[];
};

export type WarningSummary = {
  total: number;
  /** One event can carry two warnings (e.g. possible-transfer and missing-lots). */
  distinctEvents: number;
  /** Complete per-code totals; never truncated. */
  byCode: { code: CostBasisWarning["code"]; count: number; valueUsd: number }[];
  /** Complete count of warnings by the USD value of the affected amount. */
  byValueUsd: { under1: number; from1To100: number; atLeast100: number; unpriced: number };
  groups: WarningGroup[];
  /** Number of (code, asset) groups in total and how many are not listed. */
  groupCount: number;
  groupsOmitted: number;
  /** Warnings that belong to the omitted groups. */
  omittedWarningCount: number;
};

function timestamp(date: string): number {
  const value = Date.parse(date);
  return Number.isFinite(value) ? value : Number.NaN;
}

function usd(amount: number, price: number | undefined): number | undefined {
  if (price === undefined || !Number.isFinite(price) || price <= 0 || !Number.isFinite(amount)) return undefined;
  return amount * price;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function earlier(a: string, b: string): boolean {
  const ta = timestamp(a);
  const tb = timestamp(b);
  if (Number.isNaN(ta)) return false;
  if (Number.isNaN(tb)) return true;
  return ta < tb;
}

export function summarizeCostBasisWarnings(
  warnings: readonly CostBasisWarning[],
  events: readonly CostBasisEvent[],
  options: { maxGroups?: number; examplesPerGroup?: number } = {},
): WarningSummary {
  const maxGroups = Math.max(0, options.maxGroups ?? 25);
  const examplesPerGroup = Math.max(0, options.examplesPerGroup ?? 3);
  const byId = new Map(events.map((event) => [event.id, event]));
  const byCode = new Map<CostBasisWarning["code"], { count: number; valueUsd: number }>();
  const byValueUsd = { under1: 0, from1To100: 0, atLeast100: 0, unpriced: 0 };
  const groups = new Map<string, WarningGroup & { candidates: WarningExample[] }>();
  const eventIds = new Set<string>();

  for (const warning of warnings) {
    const event = byId.get(warning.eventId);
    const valueUsd = usd(warning.amount, event?.price);
    eventIds.add(warning.eventId);

    const code = byCode.get(warning.code) ?? { count: 0, valueUsd: 0 };
    code.count++;
    code.valueUsd += valueUsd ?? 0;
    byCode.set(warning.code, code);

    if (valueUsd === undefined) byValueUsd.unpriced++;
    else if (valueUsd < 1) byValueUsd.under1++;
    else if (valueUsd < 100) byValueUsd.from1To100++;
    else byValueUsd.atLeast100++;

    const key = `${warning.code}\u0000${warning.assetType}\u0000${warning.symbol}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        code: warning.code, assetType: warning.assetType, symbol: warning.symbol,
        count: 0, totalAmount: 0, totalValueUsd: 0,
        firstDate: warning.date, lastDate: warning.date, examples: [], candidates: [],
      };
      groups.set(key, group);
    }
    group.count++;
    if (Number.isFinite(warning.amount)) group.totalAmount += warning.amount;
    group.totalValueUsd += valueUsd ?? 0;
    if (earlier(warning.date, group.firstDate)) group.firstDate = warning.date;
    if (earlier(group.lastDate, warning.date)) group.lastDate = warning.date;
    if (examplesPerGroup > 0) {
      // Keep only the largest few while scanning, so memory stays bounded.
      const example: WarningExample = {
        eventId: warning.eventId, date: warning.date, txnType: event?.type, wallet: event?.wallet,
        amount: warning.amount, ...(valueUsd === undefined ? {} : { valueUsd: round(valueUsd) }),
      };
      group.candidates.push(example);
      if (group.candidates.length > examplesPerGroup * 4) {
        group.candidates.sort(byExampleSize);
        group.candidates.length = examplesPerGroup;
      }
    }
  }

  const ordered = [...groups.values()]
    .map(({ candidates, ...group }) => ({
      ...group,
      totalValueUsd: round(group.totalValueUsd),
      examples: candidates.sort(byExampleSize).slice(0, examplesPerGroup),
    }))
    .sort((a, b) => b.totalValueUsd - a.totalValueUsd || b.count - a.count || a.symbol.localeCompare(b.symbol));
  const shown = ordered.slice(0, maxGroups);
  return {
    total: warnings.length,
    distinctEvents: eventIds.size,
    byCode: [...byCode.entries()]
      .map(([code, value]) => ({ code, count: value.count, valueUsd: round(value.valueUsd) }))
      .sort((a, b) => b.count - a.count),
    byValueUsd,
    groups: shown,
    groupCount: ordered.length,
    groupsOmitted: ordered.length - shown.length,
    omittedWarningCount: ordered.slice(maxGroups).reduce((sum, group) => sum + group.count, 0),
  };
}

function byExampleSize(a: WarningExample, b: WarningExample): number {
  return (b.valueUsd ?? -1) - (a.valueUsd ?? -1) || b.amount - a.amount;
}

// ── Unpaired transfers ──

const OUTBOUND: ReadonlySet<CostBasisEvent["type"]> = new Set(["sell", "withdraw", "transfer-out"]);
const INBOUND: ReadonlySet<CostBasisEvent["type"]> = new Set(["buy", "deposit", "transfer-in"]);
const GAP_CODES: ReadonlySet<CostBasisWarning["code"]> = new Set(["possible-transfer", "unknown-disposal", "unmatched-transfer"]);

export type TransferCandidate = {
  eventId: string;
  date: string;
  txnType: CostBasisEvent["type"];
  wallet: string;
  amount: number;
  valueUsd?: number;
  /** Negative when the inbound row was recorded before the outbound one. */
  hoursAfter: number;
  /** How much less arrived than left, in percent (0..1). */
  amountShortfallPct: number;
};

export type TransferGap = {
  eventId: string;
  date: string;
  txnType: CostBasisEvent["type"];
  assetType: AssetType;
  symbol: string;
  wallet: string;
  amount: number;
  valueUsd?: number;
  /** True when the ledger raised a transfer-related warning for this row. */
  warned: boolean;
  codes: CostBasisWarning["code"][];
  candidates: TransferCandidate[];
};

export type TransferGapList = {
  /** Outbound rows not paired as transfers that were warned about or have a candidate. */
  totalOutbound: number;
  withCandidates: number;
  shown: number;
  omitted: number;
  gaps: TransferGap[];
  rule: string;
};

const RULE = "Same asset, different wallet, inbound from 1 day before to 7 days after the outbound row, inbound amount 0-1% less than outbound.";

/**
 * Outbound rows that look like the sending half of a transfer the ledger
 * did not pair, with inbound rows that could be the receiving half.
 * Candidate rule: same asset type and symbol, another wallet, recorded
 * from one day before to seven days after, and between 0% and 1% less.
 */
export function findTransferGaps(
  events: readonly CostBasisEvent[],
  warnings: readonly CostBasisWarning[],
  options: {
    limit?: number;
    candidatesPerGap?: number;
    /** Restricts which outbound rows are reported (e.g. a report's `from` date). */
    includeOutbound?: (event: CostBasisEvent) => boolean;
  } = {},
): TransferGapList {
  const limit = Math.max(0, options.limit ?? 15);
  const candidatesPerGap = Math.max(0, options.candidatesPerGap ?? 3);
  const codes = new Map<string, Set<CostBasisWarning["code"]>>();
  for (const warning of warnings) {
    const set = codes.get(warning.eventId) ?? new Set();
    set.add(warning.code);
    codes.set(warning.eventId, set);
  }
  const keyOf = (event: CostBasisEvent) => `${event.assetType}:${event.symbol.trim().toUpperCase()}`;
  const inbound = new Map<string, { event: CostBasisEvent; at: number }[]>();
  for (const event of events) {
    if (!INBOUND.has(event.type)) continue;
    // A transfer-in the ledger accepted already has its outbound half.
    if (event.type === "transfer-in" && !codes.get(event.id)?.has("unmatched-transfer")) continue;
    const at = timestamp(event.date);
    if (Number.isNaN(at) || !(event.amount > 0)) continue;
    const list = inbound.get(keyOf(event)) ?? [];
    list.push({ event, at });
    inbound.set(keyOf(event), list);
  }
  for (const list of inbound.values()) list.sort((a, b) => a.at - b.at);

  const gaps: TransferGap[] = [];
  for (const out of events) {
    if (!OUTBOUND.has(out.type) || (options.includeOutbound && !options.includeOutbound(out))) continue;
    const eventCodes = [...(codes.get(out.id) ?? [])];
    if (out.type === "transfer-out" && !eventCodes.includes("unmatched-transfer")) continue;
    const at = timestamp(out.date);
    const warned = eventCodes.some((code) => GAP_CODES.has(code));
    const candidates: TransferCandidate[] = [];
    if (!Number.isNaN(at) && out.amount > 0) {
      const list = inbound.get(keyOf(out)) ?? [];
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].at < at - DAY) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < list.length && list[i].at <= at + 7 * DAY; i++) {
        const { event } = list[i];
        if (event.wallet === out.wallet) continue;
        if (event.amount > out.amount || event.amount < out.amount * 0.99) continue;
        const valueUsd = usd(event.amount, event.price);
        candidates.push({
          eventId: event.id, date: event.date, txnType: event.type, wallet: event.wallet, amount: event.amount,
          ...(valueUsd === undefined ? {} : { valueUsd: round(valueUsd) }),
          hoursAfter: Math.round((list[i].at - at) / HOUR * 10) / 10,
          amountShortfallPct: Math.round((1 - event.amount / out.amount) * 10_000) / 100,
        });
      }
    }
    if (!warned && candidates.length === 0) continue;
    candidates.sort((a, b) => Math.abs(a.hoursAfter) - Math.abs(b.hoursAfter) || a.amountShortfallPct - b.amountShortfallPct);
    const valueUsd = usd(out.amount, out.price);
    gaps.push({
      eventId: out.id, date: out.date, txnType: out.type, assetType: out.assetType,
      symbol: out.symbol.trim().toUpperCase(), wallet: out.wallet, amount: out.amount,
      ...(valueUsd === undefined ? {} : { valueUsd: round(valueUsd) }),
      warned, codes: eventCodes, candidates: candidates.slice(0, candidatesPerGap),
    });
  }
  gaps.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1) || b.amount - a.amount);
  const shown = gaps.slice(0, limit);
  return {
    totalOutbound: gaps.length,
    withCandidates: gaps.filter((gap) => gap.candidates.length > 0).length,
    shown: shown.length,
    omitted: gaps.length - shown.length,
    gaps: shown,
    rule: RULE,
  };
}
