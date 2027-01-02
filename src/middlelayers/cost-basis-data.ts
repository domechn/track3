import type { CostBasisEvent, CostBasisMethod } from "./cost-basis";
import type { CostBasisReport } from "./cost-basis-report";
import { fromStoredTransactions } from "./cost-basis";
import { buildCostBasisReport, serializeRealizedGains } from "./cost-basis-report";
import { TRANSACTION_HANDLER } from "./entities/transactions";
import { ASSET_HANDLER } from "./entities/assets";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { format } from "date-fns";
import { redactForExport, redactSecrets } from "./security/redact";
import { exportFile } from "@/utils/export-file";

type CostBasisReportOptions = { method: CostBasisMethod; from?: string; to?: string; holdingPeriodDays?: number };

export async function loadCostBasisReport(options: CostBasisReportOptions): Promise<CostBasisReport> {
  return (await loadCostBasisLedger(options)).report;
}

// The report plus the ledger events it was built from (read-only), so a
// caller can look up the price, wallet and type behind each warning.
export async function loadCostBasisLedger(
  options: CostBasisReportOptions,
): Promise<{ report: CostBasisReport; events: CostBasisEvent[] }> {
  const [transactions, snapshots] = await Promise.all([
    TRANSACTION_HANDLER.listTransactions(),
    ASSET_HANDLER.listAssets(1),
  ]);
  const prices: Record<string, number> = {};
  const latest = snapshots[0] ?? [];
  const grouped = new Map<string, { amount: number; value: number }>();
  for (const asset of latest) {
    const key = `${asset.assetType ?? "crypto"}:${asset.symbol.trim().toUpperCase()}`;
    const group = grouped.get(key) ?? { amount: 0, value: 0 };
    if (Number.isFinite(asset.price) && asset.price > 0 && asset.amount > 0) {
      group.amount += asset.amount;
      group.value += asset.amount * asset.price;
    }
    grouped.set(key, group);
  }
  for (const [key, group] of grouped) {
    if (group.amount > 0) prices[key] = group.value / group.amount;
  }
  const included = transactions.filter((transaction) =>
    !options.to || !Number.isFinite(Date.parse(transaction.txnCreatedAt)) ||
    format(new Date(transaction.txnCreatedAt), "yyyy-MM-dd") <= options.to,
  );
  const events = fromStoredTransactions(included);
  return { report: buildCostBasisReport(events, { ...options, prices }), events };
}

export async function exportCostBasisReport(
  report: CostBasisReport,
  format: "csv" | "json",
): Promise<boolean> {
  const serialized = serializeRealizedGains(report, format);
  return exportFile(`track3-realized-gains.${format}`, [format], (path) =>
    writeTextFile(path, format === "json"
      ? JSON.stringify(redactForExport(JSON.parse(serialized)), null, 2)
      : redactSecrets(serialized)), `cost-basis-${format}`);
}
