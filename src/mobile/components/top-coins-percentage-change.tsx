import { groupFiatArgs } from "@/middlelayers/fiat-combine";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/mobile/components/ui/card";
import { ButtonGroup, ButtonGroupItem } from "@/components/ui/button-group";
import { TDateRange, TopCoinsPercentageChangeData } from "@/middlelayers/types";
import type { AssetType } from "@/middlelayers/datafetch/types";
import { queryTopCoinsPercentageChangeData } from "@/middlelayers/charts";
import { ChartResizeContext } from "@/mobile/App";
import { useDataChangedVersion } from "@/contexts/data-changed";
import { useGroupFiat } from "@/contexts/group-fiat";
import { useTranslation } from "@/mobile/i18n";
import {
  getAssetKey,
} from "@/utils/assets";
import { directionClass, directionColorVar } from "@/utils/color";

type SortBy = "value" | "price";
const SPARKLINE_WIDTH = 96;

type RowData = {
  coin: string;
  assetType: AssetType;
  valueEnd: number | null;
  priceEnd: number | null;
  valueNew: boolean;
  priceNew: boolean;
  valuePath: number[];
  pricePath: number[];
  valueMin: number;
  valueMax: number;
  priceMin: number;
  priceMax: number;
};

function formatRange(value: number): string {
  const sign = value > 0 ? "+" : value < 0 ? "" : "";
  const abs = Math.abs(value);
  const body = abs >= 10 ? value.toFixed(1) : String(Math.round(value));
  return sign + body + "%";
}

function formatPercent(value: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
}

function Sparkline({
  data,
  color,
  width = SPARKLINE_WIDTH,
  height = 24,
}: {
  data: number[];
  color: string;
  width?: number;
  height?: number;
}) {
  if (data.length < 2) {
    return (
      <svg
        data-testid="tcpc-sparkline"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
      />
    );
  }
  const lo = Math.min(...data, 0);
  const hi = Math.max(...data, 0);
  const span = hi - lo || 1;
  const x = (i: number) => (i / (data.length - 1)) * width;
  const y = (v: number) => height - ((v - lo) / span) * height;
  const d = data
    .map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join(" ");
  const lastX = x(data.length - 1);
  const lastY = y(data[data.length - 1]);
  const zCross = lo < 0 && hi > 0;
  return (
    <svg
      data-testid="tcpc-sparkline"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
    >
      {zCross ? (
        <line
          x1={0}
          y1={y(0)}
          x2={width}
          y2={y(0)}
          stroke="rgba(113,113,122,0.35)"
          strokeWidth={0.5}
          strokeDasharray="2 2"
        />
      ) : null}
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={lastX} cy={lastY} r={1.8} fill={color} />
    </svg>
  );
}

const App = ({ dateRange }: { dateRange: TDateRange }) => {
  const { t } = useTranslation();
  // Subscribe so the parent can ping on layout change; no resize needed without Chart.js.
  useContext(ChartResizeContext);
  const [data, setData] = useState<TopCoinsPercentageChangeData>({
    timestamps: [],
    coins: [],
  });
  const [sortBy, setSortBy] = useState<SortBy>("value");

  const rangeKey = useMemo(
    () => `${dateRange.start.getTime()}-${dateRange.end.getTime()}`,
    [dateRange.start, dateRange.end],
  );
  const dataChangedVersion = useDataChangedVersion();
  const groupFiat = useGroupFiat();

  const loadGenRef = useRef(0);
  useEffect(() => {
    const gen = ++loadGenRef.current;
    loadData(dateRange, gen);
  }, [rangeKey, dataChangedVersion, groupFiat]);

  async function loadData(dr: TDateRange, gen: number) {
    const tcpcd = await queryTopCoinsPercentageChangeData(dr, SPARKLINE_WIDTH, ...groupFiatArgs(groupFiat));
    if (gen !== loadGenRef.current) {
      return;
    }
    setData(tcpcd);
  }

  const rows = useMemo<RowData[]>(() => {
    const mapped = data.coins
      .map<RowData | null>((coin) => {
        if (coin.percentageData.length === 0) return null;
        const valuePath = coin.percentageData.map((p) => p.value).filter((value): value is number => value !== null);
        const pricePath = coin.percentageData.map((p) => p.price).filter((price): price is number => price !== null);
        const valueNew = coin.percentageData[0].value === null && valuePath.length > 0;
        const priceNew = coin.percentageData[0].price === null && pricePath.length > 0;
        return {
          coin: coin.coin,
          assetType: coin.assetType,
          valueEnd: valueNew ? null : valuePath.at(-1) ?? null,
          priceEnd: priceNew ? null : pricePath.at(-1) ?? null,
          valueNew,
          priceNew,
          valuePath,
          pricePath,
          valueMin: valuePath.length ? Math.min(...valuePath) : 0,
          valueMax: valuePath.length ? Math.max(...valuePath) : 0,
          priceMin: pricePath.length ? Math.min(...pricePath) : 0,
          priceMax: pricePath.length ? Math.max(...pricePath) : 0,
        };
      })
      .filter((r): r is RowData => r !== null);
    const key = sortBy === "value" ? "valueEnd" : "priceEnd";
    return mapped.sort((a, b) => (b[key] ?? -Infinity) - (a[key] ?? -Infinity));
  }, [data, sortBy]);

  const isValueActive = sortBy === "value";
  const comparableCount = rows.filter((row) =>
    (isValueActive ? row.valueEnd : row.priceEnd) !== null).length;

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
        <div className="space-y-0.5">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            {t("topCoinsPercentage.title")}
          </CardTitle>
          <div className="text-xs text-muted-foreground">
            {t("topCoinsPercentage.subhead")}
          </div>
        </div>
        <ButtonGroup
          value={sortBy}
          onValueChange={(v) => setSortBy(v as SortBy)}
          className="h-7 p-0.5"
        >
          <ButtonGroupItem
            value="value"
            data-testid="tcpc-sort-value"
            className="px-2 py-0.5 text-xs"
          >
            {t("topCoinsPercentage.valueLabel")}
          </ButtonGroupItem>
          <ButtonGroupItem
            value="price"
            data-testid="tcpc-sort-price"
            className="px-2 py-0.5 text-xs"
          >
            {t("topCoinsPercentage.priceLabel")}
          </ButtonGroupItem>
        </ButtonGroup>
      </CardHeader>
      <CardContent className="space-y-0.5">
        {rows.length === 0 ? (
          <div
            data-testid="tcpc-empty"
            className="py-6 text-center text-sm text-muted-foreground"
          >
            {t("topCoinsPercentage.empty")}
          </div>
        ) : (
          <>
            {/* Column header — labels track the active sort. */}
            <div
              data-testid="tcpc-header"
              className="grid grid-cols-[20px_minmax(0,1fr)_64px_64px] sm:grid-cols-[minmax(0,1fr)_72px_64px_80px_96px] items-center gap-1.5 sm:gap-2 px-1.5 sm:px-2 pb-1"
            >
              <div></div>
              <div></div>
              <div
                data-testid="tcpc-header-value"
                data-active={isValueActive}
                className={`text-right text-[8px] font-medium uppercase tracking-wider leading-none ${
                  isValueActive
                    ? "text-muted-foreground"
                    : "text-muted-foreground"
                }`}
              >
                {t("topCoinsPercentage.valueLabel")}
              </div>
              <div
                data-testid="tcpc-header-price"
                data-active={!isValueActive}
                className={`text-right text-[8px] font-medium uppercase tracking-wider leading-none ${
                  !isValueActive
                    ? "text-muted-foreground"
                    : "text-muted-foreground"
                }`}
              >
                {t("topCoinsPercentage.priceLabel")}
              </div>
              <div className="hidden sm:block"></div>
              <div className="hidden sm:block"></div>
            </div>

            {rows.map((row, idx) => {
              const isTop = idx === 0;
              const isBot = idx === comparableCount - 1;
              const showBadges = comparableCount >= 2;
              const valueIsActive = isValueActive;
              const priceIsActive = !isValueActive;
              // Sparkline + min/max follow the active sort.
              const activePath = valueIsActive ? row.valuePath : row.pricePath;
              const activeMin = valueIsActive ? row.valueMin : row.priceMin;
              const activeMax = valueIsActive ? row.valueMax : row.priceMax;
              const activeEnd = valueIsActive ? row.valueEnd : row.priceEnd;
              const sparkColor = directionColorVar(activeEnd);
              const valueClass = directionClass(row.valueEnd);
              const priceClass = directionClass(row.priceEnd);
              const assetKey = getAssetKey({
                symbol: row.coin,
                assetType: row.assetType,
              });
              return (
                <div
                  key={assetKey}
                  data-testid="tcpc-row"
                  className={[
                    "grid grid-cols-[20px_minmax(0,1fr)_64px_64px] sm:grid-cols-[minmax(0,1fr)_72px_64px_80px_96px] min-h-11 items-center gap-1.5 sm:gap-2 rounded-md px-1.5 sm:px-2 py-1.5",
                    isTop && showBadges ? "bg-muted/40" : "",
                    isBot && showBadges ? "bg-muted/40" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        data-testid="tcpc-symbol"
                        className="w-full sm:w-auto truncate text-sm font-semibold"
                      >
                        {row.coin}
                      </span>
                      {isTop && showBadges ? (
                        <span
                          data-testid="tcpc-badge"
                          className={`max-w-full rounded bg-muted px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider ${valueClass}`}
                        >
                          {t("topCoinsPercentage.topGainer")}
                        </span>
                      ) : null}
                      {isBot && showBadges ? (
                        <span
                          data-testid="tcpc-badge"
                          className={`max-w-full rounded bg-muted px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wider ${valueClass}`}
                        >
                          {t("topCoinsPercentage.topLoser")}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <div
                    data-testid="tcpc-value"
                    data-active={valueIsActive}
                    className={`font-mono tabular-nums tracking-tight text-right ${
                      valueIsActive
                        ? `text-sm sm:text-base font-semibold ${valueClass}`
                        : "text-[10px] text-muted-foreground"
                    }`}
                  >
                    {row.valueNew ? t("topCoinsPercentage.new") :
                      row.valueEnd === null ? t("topCoinsPercentage.notAvailable") : formatPercent(row.valueEnd)}
                  </div>
                  <div
                    data-testid="tcpc-price"
                    data-active={priceIsActive}
                    className={`font-mono tabular-nums tracking-tight text-right ${
                      priceIsActive
                        ? `text-sm sm:text-base font-semibold ${priceClass}`
                        : "text-[10px] text-muted-foreground"
                    }`}
                  >
                    {row.priceNew ? t("topCoinsPercentage.new") :
                      row.priceEnd === null ? t("topCoinsPercentage.notAvailable") : formatPercent(row.priceEnd)}
                  </div>
                  <div className="hidden font-mono text-[10px] leading-tight tabular-nums text-muted-foreground sm:block">
                    <div
                      data-testid="tcpc-max"
                      className="grid grid-cols-[28px_1fr] items-center gap-1 whitespace-nowrap"
                    >
                      <span className="text-left">
                        {t("topCoinsPercentage.maxLabel")}
                      </span>
                      <span className="text-right">
                        {activePath.length ? formatRange(activeMax) : t("topCoinsPercentage.notAvailable")}
                      </span>
                    </div>
                    <div
                      data-testid="tcpc-min"
                      className="grid grid-cols-[28px_1fr] items-center gap-1 whitespace-nowrap"
                    >
                      <span className="text-left">
                        {t("topCoinsPercentage.minLabel")}
                      </span>
                      <span className="text-right">
                        {activePath.length ? formatRange(activeMin) : t("topCoinsPercentage.notAvailable")}
                      </span>
                    </div>
                  </div>
                  <div className="hidden justify-end sm:flex">
                    <Sparkline data={activePath} color={sparkColor} />
                  </div>
                </div>
              );
            })}
          </>
        )}
      </CardContent>
    </Card>
  );
};

export default App;
