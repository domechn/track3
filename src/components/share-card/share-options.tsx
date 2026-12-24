import type { ComponentType, ReactNode } from "react";
import { SHARE_RANGES, SHARE_TOP_N, applyShareOption, formatShare, selectHoldings, sortedHoldings, type ShareHolding, type ShareOptions, type Translate } from "./model";

export type ShareToggleProps = { label: string; checked: boolean; onCheckedChange: (checked: boolean) => void; id: string; disabled?: boolean };
export type ShareChoiceProps<T extends string> = { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; disabled?: boolean };

// Default primitives: plain buttons so the panel works in both shells; desktop and mobile
// pass their own switch and segmented controls.
export function DefaultShareChoice<T extends string>({ label, value, options, onChange, disabled }: ShareChoiceProps<T>) {
  return <div role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} className="t3-share-choice">
    {options.map((option) => <button key={option.value} type="button" role="radio" aria-checked={value === option.value}
      disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}

function Row({ children, label, htmlFor }: { children: ReactNode; label: string; htmlFor?: string }) {
  return <div className="t3-share-row"><label htmlFor={htmlFor}>{label}</label>{children}</div>;
}

// disabled locks every option while an export runs, so the PNG matches the options shown.
export default function ShareOptionsPanel({ options, onChange, holdings, t, Toggle, Choice = DefaultShareChoice, disabled = false }: {
  options: ShareOptions;
  onChange: (next: ShareOptions) => void;
  holdings: readonly ShareHolding[];
  t: Translate;
  Toggle: ComponentType<ShareToggleProps>;
  Choice?: <T extends string>(props: ShareChoiceProps<T>) => JSX.Element;
  disabled?: boolean;
}) {
  const set = <K extends keyof ShareOptions>(key: K, value: ShareOptions[K]) => onChange(applyShareOption(options, key, value));
  const holdingsValue = options.holdings === "pick" ? "pick" : String(options.topN);
  const candidates = sortedHoldings(holdings);
  const picked = new Set(options.picked);
  const toggle = (id: keyof ShareOptions & `show${string}`, label: string) =>
    <Row label={label} htmlFor={`share-${id}`}>
      <Toggle id={`share-${id}`} label={label} checked={options[id]} disabled={disabled} onCheckedChange={(checked) => set(id, checked)} />
    </Row>;

  return <div className="t3-share-options">
    <section aria-labelledby="share-content-heading">
      <h3 id="share-content-heading">{t("share.options.content")}</h3>
      <Row label={t("share.options.holdings")}>
        <Choice disabled={disabled} label={t("share.options.holdings")} value={holdingsValue}
          options={[...SHARE_TOP_N.map((n) => ({ value: String(n), label: t("share.options.top").replace("{count}", String(n)) })),
            { value: "pick", label: t("share.options.pick") }]}
          onChange={(value) => {
            if (value === "pick") {
              const seed = options.picked.length ? options.picked : selectHoldings(holdings, options).listed.map((holding) => holding.key);
              onChange({ ...options, holdings: "pick", picked: seed });
            } else onChange({ ...options, holdings: "top", topN: Number(value) as ShareOptions["topN"] });
          }} />
      </Row>
      {options.holdings === "pick" && <div className="t3-share-picker" role="group" aria-label={t("share.options.pickLabel")}>
        {candidates.map((holding) => <button key={holding.key} type="button" aria-pressed={picked.has(holding.key)} disabled={disabled}
          onClick={() => set("picked", picked.has(holding.key) ? options.picked.filter((key) => key !== holding.key) : [...options.picked, holding.key])}>
          <b>{holding.symbol}</b><small>{formatShare(holding.percentage)}</small>
        </button>)}
      </div>}
      {toggle("showAllocation", t("share.options.allocation"))}
      {options.showAllocation && <Row label={t("share.options.chart")}>
        <Choice disabled={disabled} label={t("share.options.chart")} value={options.allocationStyle}
          options={[{ value: "pie", label: t("share.options.pie") }, { value: "bars", label: t("share.options.bars") }]}
          onChange={(value) => set("allocationStyle", value)} />
      </Row>}
      {toggle("showReturn", t("share.options.return"))}
      {(options.showReturn || options.showPnl) && <Row label={t("share.options.range")}>
        <Choice disabled={disabled} label={t("share.options.range")} value={options.range}
          options={SHARE_RANGES.map((range) => ({ value: range, label: t(`share.range.${range}`) }))}
          onChange={(value) => set("range", value)} />
      </Row>}
    </section>
    <section aria-labelledby="share-money-heading" className="t3-share-money">
      <h3 id="share-money-heading">{t("share.options.money")}</h3>
      <p>{t("share.options.moneyHint")}</p>
      <p data-testid="share-money-reveals">{t("share.options.moneyReveals")}</p>
      {toggle("showTotal", t("share.options.total"))}
      {toggle("showPnl", t("share.options.pnl"))}
      {toggle("showCoinDetails", t("share.options.coinDetails"))}
    </section>
    <section aria-labelledby="share-look-heading">
      <h3 id="share-look-heading">{t("share.options.look")}</h3>
      <Row label={t("share.options.theme")}>
        <Choice disabled={disabled} label={t("share.options.theme")} value={options.theme}
          options={[{ value: "light", label: t("share.options.light") }, { value: "dark", label: t("share.options.dark") }]}
          onChange={(value) => set("theme", value)} />
      </Row>
      <Row label={t("share.options.orientation")}>
        <Choice disabled={disabled} label={t("share.options.orientation")} value={options.orientation}
          options={[{ value: "portrait", label: t("share.options.portrait") }, { value: "landscape", label: t("share.options.landscape") }]}
          onChange={(value) => set("orientation", value)} />
      </Row>
    </section>
  </div>;
}
