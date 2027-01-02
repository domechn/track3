import { format } from "date-fns";
import { registerSkill } from "../tools";
import type { Skill } from "./types";
import { getCostBasisMethod } from "../../configuration";
import { loadCostBasisLedger } from "../../cost-basis-data";
import type { CostBasisMethod } from "../../cost-basis";
import { findTransferGaps, summarizeCostBasisWarnings } from "../../cost-basis-gaps";
import type { TransferGapList, WarningSummary } from "../../cost-basis-gaps";
import { WalletAnalyzer } from "../../wallet";

// Payload bounds. Every warning is still counted in warningSummary; these
// only limit how many groups, examples and rows are spelled out.
const MAX_WARNING_GROUPS = 20;
const EXAMPLES_PER_GROUP = 2;
const MAX_TRANSFER_GAPS = 12;
const CANDIDATES_PER_GAP = 3;
const MAX_DISPOSALS = 15;

const skill: Skill = {
  name: "cost-basis",
  description:
    "Read-only cost basis and realized gain/loss report from local transactions. " +
    "Returns method, per-asset totals, short/long term gains, the largest disposal lots, " +
    "all data gap warnings aggregated by code and asset (counts, amounts, dates, largest examples), " +
    "and outbound rows that look like unpaired transfers with candidate inbound rows. " +
    "Amounts are USD estimates; source transactions are balance changes and may omit fees or transfers.",
  parameters: {
    type: "object",
    properties: {
      method: { type: "string", enum: ["FIFO", "LIFO", "HIFO", "AVERAGE"], description: "Optional method override; defaults to saved method." },
      from: { type: "string", description: "Inclusive start date, YYYY-MM-DD." },
      to: { type: "string", description: "Inclusive end date, YYYY-MM-DD." },
      holdingPeriodDays: { type: "number", description: "Days until long-term treatment; default 365." },
    },
  },
  async run(args, ctx) {
    const method = (["FIFO", "LIFO", "HIFO", "AVERAGE"] as const).includes(args.method as CostBasisMethod)
      ? args.method as CostBasisMethod
      : await getCostBasisMethod();
    const from = typeof args.from === "string" ? args.from : undefined;
    const to = typeof args.to === "string" ? args.to : undefined;
    if ([from, to].some((date) => date && !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
      throw new Error("Dates must use YYYY-MM-DD");
    }
    const holdingPeriodDays = typeof args.holdingPeriodDays === "number"
      ? args.holdingPeriodDays
      : undefined;
    if (holdingPeriodDays !== undefined && (!Number.isInteger(holdingPeriodDays) || holdingPeriodDays < 1)) {
      throw new Error("holdingPeriodDays must be a positive integer");
    }
    const { report, events } = await loadCostBasisLedger({ method, from, to, holdingPeriodDays });
    const rate = ctx.baseCurrency.rate || 1;
    const totalsInBase = Object.fromEntries(
      Object.entries(report.totals).map(([key, value]) => [key, value * rate]),
    );
    const warningSummary = summarizeCostBasisWarnings(report.warnings, events, {
      maxGroups: MAX_WARNING_GROUPS, examplesPerGroup: EXAMPLES_PER_GROUP,
    });
    const transferGaps = findTransferGaps(events, report.warnings, {
      limit: MAX_TRANSFER_GAPS, candidatesPerGap: CANDIDATES_PER_GAP,
      includeOutbound: from
        ? (event) => !Number.isFinite(Date.parse(event.date)) || format(new Date(event.date), "yyyy-MM-dd") >= from
        : undefined,
    });
    const wallets = await labelWallets(warningSummary, transferGaps);
    const disposals = [...report.disposals]
      .sort((a, b) => Math.abs(b.gainLoss) - Math.abs(a.gainLoss))
      .slice(0, MAX_DISPOSALS);
    return {
      data: {
        method, from, to, baseCurrency: ctx.baseCurrency.currency,
        totalsUsd: report.totals, totalsInBase,
        assets: report.assets,
        warningCount: report.warnings.length,
        warningSummary: {
          ...warningSummary,
          note: "Every warning is counted in byCode and byValueUsd; groups lists the largest (code, asset) groups and omittedWarningCount covers the rest. Use transaction_list for individual rows.",
        },
        transferGaps,
        wallets,
        disposalCount: report.disposals.length,
        disposalsShown: "largest by absolute gain/loss",
        disposals,
        disposalsOmitted: report.disposals.length - disposals.length,
      },
      text: [
        `Realized gain/loss: ${report.totals.gainLoss.toFixed(2)} USD (${(report.totals.gainLoss * rate).toFixed(2)} ${ctx.baseCurrency.currency}); ${report.warnings.length} data gap warning(s).`,
        warningText(warningSummary),
        transferText(transferGaps),
      ].filter(Boolean).join(" "),
    };
  },
};

function warningText(summary: WarningSummary): string {
  if (summary.total === 0) return "";
  const codes = summary.byCode.map((entry) => `${entry.code} ${entry.count}`).join(", ");
  const { under1, from1To100, atLeast100, unpriced } = summary.byValueUsd;
  return `Warnings cover ${summary.distinctEvents} transaction(s): ${codes}. By USD value: ${under1} under $1, ${from1To100} from $1 to $100, ${atLeast100} at least $100${unpriced ? `, ${unpriced} unpriced` : ""}.` +
    (summary.groupsOmitted ? ` ${summary.groups.length} of ${summary.groupCount} asset groups listed; ${summary.omittedWarningCount} warning(s) are in the unlisted groups.` : "");
}

function transferText(gaps: TransferGapList): string {
  if (gaps.totalOutbound === 0) return "";
  return `${gaps.totalOutbound} outbound row(s) look like unpaired transfers, ${gaps.withCandidates} with a likely inbound match; ${gaps.shown} largest listed.`;
}

// Rows name wallets by a short label (W1, W2, ...); `wallets` maps each
// label to the stored wallet identity and, when known, its source name.
async function labelWallets(
  summary: WarningSummary,
  gaps: TransferGapList,
): Promise<Record<string, { wallet: string; sourceName?: string }>> {
  const rows: Array<{ wallet?: string; date: string }> = [
    ...summary.groups.flatMap((group) => group.examples),
    ...gaps.gaps.flatMap((gap) => [gap, ...gap.candidates]),
  ];
  for (const group of summary.groups) {
    group.firstDate = compactDate(group.firstDate);
    group.lastDate = compactDate(group.lastDate);
  }
  const identities = [...new Set(rows.map((row) => row.wallet).filter((wallet): wallet is string => !!wallet))];
  const aliases: Record<string, { alias: string; wallet: string } | undefined> = identities.length === 0
    ? {}
    : await new WalletAnalyzer(async () => []).listWalletAliases(identities).catch(() => ({}));
  const labels = new Map(identities.map((wallet, index) => [wallet, `W${index + 1}`]));
  for (const row of rows) {
    row.date = compactDate(row.date);
    if (row.wallet) row.wallet = labels.get(row.wallet);
  }
  return Object.fromEntries(identities.map((wallet) => {
    const source = aliases[wallet];
    return [labels.get(wallet)!, source && source.alias !== source.wallet ? { wallet, sourceName: source.alias } : { wallet }];
  }));
}

// "2025-01-01T05:00:00.000Z" -> "2025-01-01T05:00Z"; other formats unchanged.
function compactDate(date: string): string {
  return date.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}):\d{2}(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/, "$1$2");
}

registerSkill(skill);
export default skill;
