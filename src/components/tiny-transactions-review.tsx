import { useEffect, useState } from "react";
import type { AssetType } from "@/middlelayers/datafetch/types";
import { findNoiseTransactions, type NoiseTransactionGroup } from "@/middlelayers/noise-transactions";
import { useTranslation } from "@/i18n";
import { timeToDateStr } from "@/utils/date";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";

export function TinyTransactionsReview({ symbol, assetType, sourceName, compact = false }: {
  symbol: string;
  assetType: AssetType;
  sourceName: (wallet: string) => string;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [groups, setGroups] = useState<NoiseTransactionGroup[]>([]);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setState("loading");
    findNoiseTransactions(symbol, assetType).then((result) => {
      if (!active) return;
      setGroups(result);
      setState("ready");
    }).catch(() => { if (active) setState("failed"); });
    return () => { active = false; };
  }, [open, symbol, assetType]);
  const count = groups.reduce((sum, group) => sum + group.count, 0);
  const precise = (amount: number) => amount.toLocaleString("en-US", { maximumFractionDigits: 18 });
  return <>
    <button type="button" data-testid="coin-tiny-transactions-review" aria-label={t("coin.transactions.tinyReview")} className="coin-tiny-review-button text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => setOpen(true)}>{t(compact ? "coin.transactions.tinyReviewShort" : "coin.transactions.tinyReview")}</button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent data-testid="coin-tiny-transactions-dialog" className="coin-tiny-review-dialog">
        <div data-state={state} className="grid gap-4">
        <DialogHeader>
          <DialogTitle>{t("coin.transactions.tinyDialogTitle")}</DialogTitle>
          <DialogDescription>{t("coin.transactions.tinyDialogRule")}</DialogDescription>
          {state === "ready" && count > 0 &&
            <p className="text-sm text-muted-foreground">{t("coin.transactions.tinyDialogLegacyNote")}</p>}
        </DialogHeader>
        {state === "loading" ? <p role="status">{t("common.loading")}</p>
          : state === "failed" ? <p role="alert">{t("coin.transactions.tinyFailed")}</p>
            : <><p>{count === 0 ? t("coin.transactions.tinyNone") : count === 1
              ? t("coin.transactions.tinyFoundOne")
              : t("coin.transactions.tinyFound").replace("{count}", String(count))}</p>
              {count > 0 && <div className="max-h-[min(55dvh,28rem)] overflow-y-auto" role="region" tabIndex={0} aria-label={t("coin.transactions.tinyDialogTitle")}>
                {groups.map((group) => <section key={`${group.assetType}:${group.symbol}:${group.wallet}`} className="border-t border-border py-3">
                  <h3 className="mb-2 text-sm font-medium">{group.symbol} · {sourceName(group.wallet)}</h3>
                  <ul className="space-y-2">{group.rows.map((row) => <li key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm">
                    <span>{timeToDateStr(new Date(row.txnCreatedAt).getTime())} · {t(`coin.txnType.${row.txnType}`)}</span>
                    <span className="whitespace-nowrap tabular-nums">{precise(row.amount)} {row.symbol} · ${precise(row.amount * row.price)}</span>
                  </li>)}</ul>
                </section>)}
              </div>}
            </>}
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
