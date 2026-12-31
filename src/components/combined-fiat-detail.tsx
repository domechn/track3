import { useEffect, useState } from "react";
import { queryCombinedFiatDetail, type CombinedFiatDetail as Detail } from "@/middlelayers/charts-assets";
import type { CurrencyRateDetail, TDateRange } from "@/middlelayers/types";
import { useDataChangedVersion } from "@/contexts/data-changed";
import { currencyWrapper, prettyNumberToLocaleString } from "@/utils/currency";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

type Translate = (key: string) => string;

const number = (value: number, digits = 2, maxDigits = digits) => value.toLocaleString("en-US", {
  minimumFractionDigits: digits, maximumFractionDigits: maxDigits,
});

// Detail of the display-only combined fiat USD row: one line per currency (amount in its own
// currency, units per USD, value in the display currency) and the change since the first snapshot of the range,
// split into currency moved in or out and the exchange-rate effect.
export default function CombinedFiatDetail({ currency, dateRange, t, locale = "en" }: {
  currency: CurrencyRateDetail;
  dateRange: TDateRange;
  t: Translate;
  locale?: string;
}) {
  const version = useDataChangedVersion();
  const [detail, setDetail] = useState<Detail>();
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const rangeKey = `${dateRange.start.getTime()}-${dateRange.end.getTime()}`;
  useEffect(() => {
    let active = true;
    setState("loading");
    queryCombinedFiatDetail(dateRange)
      .then((next) => { if (active) { setDetail(next); setState("ready"); } })
      .catch(() => { if (active) setState("failed"); });
    return () => { active = false; };
  }, [rangeKey, version]);

  const money = (usd: number, signed = false) => {
    const shown = currencyWrapper(currency)(usd);
    const sign = signed ? (shown > 0 ? "+" : shown < 0 ? "−" : "") : shown < 0 ? "−" : "";
    return `${sign}${currency.symbol}${prettyNumberToLocaleString(Math.abs(shown))}`;
  };
  const date = (iso?: string) => iso ? new Date(iso).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
  const change = detail?.change;

  return <section className="space-y-4" data-testid="combined-fiat-detail" data-state={state}>
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-baseline gap-2 text-base">
          <span>USD</span>
          <span className="rounded-sm border border-border px-1.5 py-0.5 text-[10px] uppercase leading-none text-muted-foreground">
            {t("fiat.combined.label")}
          </span>
        </CardTitle>
        <p className="text-sm text-muted-foreground">{t("fiat.combined.title")}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="text-2xl font-semibold tabular-nums" data-testid="combined-fiat-total">{money(detail?.total ?? 0)}</div>
        {state === "ready" && !detail?.parts.length
          ? <p className="text-sm text-muted-foreground">{t("fiat.combined.empty")}</p>
          : <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-sm [&_td+td]:pl-3 [&_th+th]:pl-3">
            <thead><tr className="border-b text-xs text-muted-foreground">
              <th className="py-2 text-left">{t("fiat.combined.currency")}</th>
              <th className="py-2 text-right">{t("fiat.combined.amount")}</th>
              <th className="py-2 text-right">{t("fiat.combined.rate")}</th>
              <th className="py-2 text-right">{t("fiat.combined.valueIn").replace("{currency}", currency.currency)}</th>
            </tr></thead>
            <tbody>
              {(detail?.parts ?? []).map((part) => <tr key={part.currency} className="border-b" data-testid="combined-fiat-part">
                <td className="py-2 font-medium">{part.currency}</td>
                <td className="py-2 text-right tabular-nums">{number(part.amount)}<span className="max-sm:hidden"> {part.currency}</span></td>
                <td className="py-2 text-right tabular-nums">{part.rate ? number(part.rate, 2, 4) : "—"}</td>
                <td className="py-2 text-right tabular-nums">{money(part.value)}</td>
              </tr>)}
              <tr><td className="py-2 font-medium">{t("fiat.combined.total")}</td><td /><td />
                <td className="py-2 text-right font-medium tabular-nums">{money(detail?.total ?? 0)}</td></tr>
            </tbody>
          </table></div>}
      </CardContent>
    </Card>
    {change && <Card data-testid="combined-fiat-change">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium text-muted-foreground">
          {t("fiat.combined.change").replace("{date}", date(detail?.firstAt))}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <div className="flex justify-between"><span>{t("fiat.combined.total")}</span>
          <strong className="tabular-nums" data-testid="combined-fiat-value-change">{money(change.valueChange, true)}</strong></div>
        <div className="flex justify-between"><span>{t("fiat.combined.flow")}</span>
          <span className="tabular-nums" data-testid="combined-fiat-flow">{money(change.flow, true)}</span></div>
        <div className="flex justify-between"><span>{t("fiat.combined.fx")}</span>
          <span className="tabular-nums" data-testid="combined-fiat-fx">{money(change.fxEffect, true)}</span></div>
        <p className="pt-2 text-xs text-muted-foreground">{t("fiat.combined.note")}</p>
      </CardContent>
    </Card>}
  </section>;
}
