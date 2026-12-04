import { useMemo, useState } from "react";
import type { CurrencyRateDetail, Transaction, TransactionType } from "@/middlelayers/types";
import { applyTransactionSplit } from "@/middlelayers/charts";
import {
  MAX_SPLIT_PARTS, MIN_SPLIT_PARTS, SPLIT_TYPES, plainDecimal, planSplit, splitAllocation, suggestTransferSplit,
  type SplitPart,
} from "@/middlelayers/transaction-split";
import { useTranslation } from "@/i18n";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "./ui/select";

export type SplitApplied = { parts: number; withdrawFailed: boolean; wallet: string };
type Row = { amount: string; txnType: TransactionType; price: string; priceDirty: boolean };
type Props = {
  transaction: Transaction;
  // The coin's other transactions, used to detect a transfer hidden in the same refresh.
  transactions: readonly Transaction[];
  symbol: string;
  currency: CurrencyRateDetail;
  // Date and source of the original, formatted by the page that opens the form.
  detail: string;
  sourceName: (wallet: string) => string;
  // Phone layout: every control is at least 44px tall.
  touch?: boolean;
  onCancel: () => void;
  onApplied: (result: SplitApplied) => void;
};

// Once the form is touched and invalid, the fields that break the split get a destructive border.
const control = "rounded-md border border-border bg-background px-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 group-data-[state=invalid]:aria-[invalid=true]:border-destructive";

// The body of the split dialog. The state machine is documented in docs/state-machines/split-transaction.md.
export default function SplitTransactionForm({ transaction, transactions, symbol, currency, detail, sourceName, touch = false, onCancel, onApplied }: Props) {
  const { t } = useTranslation();
  const suggestion = useMemo(() => suggestTransferSplit(transactions).find((item) => item.incoming.id === transaction.id),
    [transactions, transaction.id]);
  const quote = (usd: number) => plainDecimal(Number((usd * currency.rate).toPrecision(12)));
  const blank = (amount = "", txnType = transaction.txnType): Row =>
    ({ amount, txnType, price: quote(transaction.price), priceDirty: false });
  const [rows, setRows] = useState<Row[]>(() => suggestion?.parts
    ? suggestion.parts.map((part) => blank(part.amount, part.txnType)) : [blank(), blank()]);
  const [markWithdraw, setMarkWithdraw] = useState(true);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);

  // The last part is never typed: it is the original minus the other parts, so rounding cannot leave a residue.
  const typed = rows.slice(0, -1).map((row) => row.amount.replaceAll(",", "").trim());
  const remainder = splitAllocation(transaction.amount, typed)?.remainder ?? "";
  const amounts = [...typed, /^(-|0$)/.test(remainder) ? "" : remainder];
  const usdPrice = (row: Row) => {
    const value = Number(row.price.replaceAll(",", ""));
    return row.priceDirty ? row.price.trim() && currency.rate > 0 ? value / currency.rate : Number.NaN : transaction.price;
  };
  let plan: SplitPart[] | undefined;
  try {
    plan = planSplit(transaction, rows.map((row, index) => ({ amount: amounts[index], txnType: row.txnType, price: usdPrice(row) })));
  } catch {
    plan = undefined;
  }
  const allocated = splitAllocation(transaction.amount, amounts)?.allocated ?? "0";
  const total = plainDecimal(transaction.amount);
  const state = submitting ? "submitting" : failed ? "failed" : !touched ? "idle" : plan ? "editing" : "invalid";
  const convertible = suggestion?.parts && suggestion.outgoing.txnType === "sell" ? suggestion.outgoing : undefined;
  const size = touch ? "min-h-11" : "h-9";

  const change = (next: Row[]) => { setRows(next); setTouched(true); setFailed(false); };
  const edit = (index: number, patch: Partial<Row>) => change(rows.map((row, at) => at === index ? { ...row, ...patch } : row));
  async function apply() {
    if (!plan || submitting) return;
    setSubmitting(true);
    setFailed(false);
    try {
      const { withdrawFailed } = await applyTransactionSplit(transaction.id, plan, convertible && markWithdraw ? convertible.id : undefined);
      onApplied({ parts: plan.length, withdrawFailed, wallet: convertible ? sourceName(convertible.wallet ?? "") : "" });
    } catch {
      setFailed(true);
    } finally {
      setSubmitting(false);
    }
  }

  return <form className="split-transaction group grid gap-3 text-sm" data-state={state} aria-busy={submitting}
    onSubmit={(event) => { event.preventDefault(); void apply(); }}>
    <p className="rounded-md border border-border px-3 py-2 text-muted-foreground">
      <strong className="font-medium text-foreground">{t(`coin.txnType.${transaction.txnType}`)}</strong> {total} {symbol} · {detail}
    </p>
    {suggestion && <p className="text-xs text-muted-foreground" data-suggestion={suggestion.parts ? "split" : "hint"}>
      {t(suggestion.parts ? "coin.split.suggestion" : "coin.split.smallerHint")
        .replace("{type}", t(`coin.txnType.${transaction.txnType}`))
        .replace("{other}", t(`coin.txnType.${suggestion.outgoing.txnType}`))
        .replace("{wallet}", sourceName(suggestion.outgoing.wallet ?? ""))}
    </p>}
    <div className="grid gap-2" role="group" aria-label={t("coin.split.parts")}>
      {rows.map((row, index) => {
        const last = index === rows.length - 1;
        const number = String(index + 1);
        const priceValid = Number.isFinite(usdPrice(row)) && usdPrice(row) >= 0;
        return <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto] items-center gap-2" key={index}>
          <input className={`${control} ${size} min-w-0 tabular-nums read-only:opacity-70`} inputMode="decimal" autoComplete="off"
            aria-label={t("coin.split.partAmount").replace("{number}", number)} placeholder={t("coin.col.amount")}
            title={last ? t("coin.split.remainder") : undefined} readOnly={last} value={last ? amounts[index] : row.amount}
            aria-invalid={!/^\d+(\.\d+)?$/.test(amounts[index]) || !/[1-9]/.test(amounts[index])}
            onChange={(event) => edit(index, { amount: event.target.value })} />
          <Select value={row.txnType} onValueChange={(value) => edit(index, { txnType: value as TransactionType })}>
            <SelectTrigger className={`${size} ${touch ? "px-1" : ""} min-w-0 [&>span]:truncate`} aria-label={t("coin.split.partType").replace("{number}", number)}>
              <SelectValue />
            </SelectTrigger>
            {/* The phone sheet sits at z-index 81, above the default menu layer. */}
            <SelectContent className="z-[90]">
              <SelectGroup>
                {SPLIT_TYPES.map((type) => <SelectItem key={type} value={type}>{t(`coin.txnType.${type}`)}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
          <input className={`${control} ${size} min-w-0 tabular-nums`} inputMode="decimal" autoComplete="off"
            aria-label={t("coin.split.partPrice").replace("{number}", number).replace("{currency}", currency.currency)}
            placeholder={currency.currency} value={row.price} aria-invalid={!priceValid}
            onChange={(event) => edit(index, { price: event.target.value, priceDirty: true })} />
          <button type="button" className={`${control} ${size} ${touch ? "min-w-11" : "w-9"} px-0`}
            aria-label={t("coin.split.removePart").replace("{number}", number)} disabled={last || rows.length <= MIN_SPLIT_PARTS || submitting}
            onClick={() => change(rows.filter((_, at) => at !== index))}>×</button>
        </div>;
      })}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" className={`${control} ${size} px-3`} disabled={rows.length >= MAX_SPLIT_PARTS || submitting}
        onClick={() => change([...rows.slice(0, -1), blank(), rows[rows.length - 1]])}>{t("coin.split.addPart")}</button>
      <span className={`tabular-nums ${allocated === total ? "text-muted-foreground" : "text-destructive"}`} role="status"
        data-balanced={allocated === total}>
        {t("coin.split.allocated").replace("{allocated}", allocated).replace("{total}", total).replace("{symbol}", symbol)}
      </span>
    </div>
    {plan && new Set(plan.map((part) => part.amount)).size < plan.length &&
      <p className="text-xs text-muted-foreground" data-hint="same-amount">{t("coin.split.sameAmount")}</p>}
    {convertible && <label className={`flex items-center gap-2 ${size}`}>
      <input type="checkbox" className="h-4 w-4" checked={markWithdraw} disabled={submitting}
        onChange={(event) => { setMarkWithdraw(event.target.checked); setTouched(true); setFailed(false); }} />
      {t("coin.split.markWithdraw").replace("{wallet}", sourceName(convertible.wallet ?? ""))}
    </label>}
    {failed && <p role="alert" className="text-destructive">{t("coin.split.failed")}</p>}
    <div className="flex justify-end gap-2">
      <button type="button" className={`${control} ${size} px-4`} onClick={onCancel}>{t("common.cancel")}</button>
      <button type="submit" className={`${control} ${size} bg-primary px-4 font-medium text-primary-foreground`}
        disabled={!plan || submitting}>{t("coin.split.apply")}</button>
    </div>
  </form>;
}
