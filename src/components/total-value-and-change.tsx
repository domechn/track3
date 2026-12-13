import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AssetChangeData,
  CurrencyRateDetail,
  QuoteColor,
  TDateRange,
  TotalValueData,
} from "@/middlelayers/types";
import { timeToDateStr } from "@/utils/date";
import {
  currencyWrapper,
  prettyNumberToLocaleString,
  simplifyNumber,
} from "@/utils/currency";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Line } from "react-chartjs-2";
import { Tooltip as ChartTooltip, type Chart as ChartJS, type Plugin } from "chart.js";
import {
  queryAssetChange,
  queryTotalValue,
  resizeChart,
  resizeChartWithDelay,
} from "@/middlelayers/charts";
import bluebird from "bluebird";
import { ChartResizeContext } from "@/App";
import { positiveNegativeTextClass } from "@/utils/color";
import {
  chartColors,
  chartThemeColor,
  glassScaleOptions,
  glassTooltip,
} from "@/utils/chart-theme";
import { OverviewLoadingContext } from "@/contexts/overview-loading";
import { useTranslation } from "@/i18n";
import { useDataChangedVersion } from "@/contexts/data-changed";
import { downsampleIndices } from "@/middlelayers/chart-downsample";
import { hasPartialGap } from "@/middlelayers/chart-gap";
import {
  bestDayLabelPosition, chartBounds, formatOverviewAxisTicks, formatOverviewDateTick, overlapsEndValue, pickDateTicks,
} from "./overview-chart-scale";
import { overviewUseLastKnownEvent } from "./source-status-event";

interface TotalValueShower {
  currencyName(): string;

  changePercentage(): number;

  formatTotalValue(): string;

  formatChangeValue(): string;
}

const chartName = "Trend of Asset";
const btcSymbol = "₿";
Object.assign(ChartTooltip.positioners, {
  overviewTop(this: { chart: { chartArea: { top: number } } }, elements: { element: { x: number } }[]) {
    return elements.length ? { x: elements[0].element.x, y: this.chart.chartArea.top } : false;
  },
});
const overviewCrosshair: Plugin<"line"> = {
  id: "overview-crosshair",
  afterDatasetsDraw(chart) {
    const point = chart.getActiveElements().find((item) => item.datasetIndex === 0);
    if (!point) return;
    const { ctx, chartArea } = chart;
    ctx.save();
    ctx.strokeStyle = chartThemeColor("control");
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(point.element.x, chartArea.top);
    ctx.lineTo(point.element.x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

class FiatTotalValue implements TotalValueShower {
  private currency: CurrencyRateDetail;
  private prevValue: number;
  private latestValue: number;

  constructor(
    currency: CurrencyRateDetail,
    prevValue: number,
    latestValue: number,
  ) {
    this.currency = currency;
    this.prevValue = prevValue;
    this.latestValue = latestValue;
  }
  formatTotalValue(): string {
    return (
      this.currency.symbol +
      prettyNumberToLocaleString(
        currencyWrapper(this.currency)(this.latestValue),
      )
    );
  }

  currencyName(): string {
    return this.currency.currency;
  }

  changePercentage(): number {
    return !this.prevValue
      ? 100
      : ((this.latestValue - this.prevValue) / this.prevValue) * 100;
  }

  private getUpOrDown(val: number) {
    const p = val > 0 ? "+" : val === 0 ? "" : "-";
    return p;
  }

  formatChangeValue(): string {
    let val = this.latestValue - this.prevValue;
    const p = this.getUpOrDown(val);
    if (val < 0) {
      val = -val;
    }
    return (
      p +
      this.currency.symbol +
      prettyNumberToLocaleString(currencyWrapper(this.currency)(val))
    );
  }
}

class BTCTotalValue implements TotalValueShower {
  private prevValue: number;
  private latestValue: number;
  private preBtcPrice: number;
  private latestBtcPrice: number;

  private symbol = btcSymbol;

  constructor(
    prevValue: number,
    latestValue: number,
    preBtcPrice: number,
    latestBtcPrice: number,
  ) {
    this.prevValue = prevValue;
    this.latestValue = latestValue;

    this.preBtcPrice = preBtcPrice;
    this.latestBtcPrice = latestBtcPrice;
  }

  formatTotalValue(): string {
    const bp = this.latestBtcPrice;
    if (!bp) {
      return this.symbol + "0";
    }
    return this.symbol + (this.latestValue / bp).toFixed(8);
  }

  currencyName(): string {
    return "BTC";
  }

  changePercentage(): number {
    const preBTC = this.getBTCAmount(this.prevValue, this.preBtcPrice);
    const latestBTC = this.getBTCAmount(this.latestValue, this.latestBtcPrice);
    if (!preBTC) {
      return !!latestBTC ? 100 : 0;
    }
    return ((latestBTC - preBTC) / preBTC) * 100;
  }

  private getUpOrDown(val: number) {
    const p = val > 0 ? "+" : val === 0 ? "" : "-";
    return p;
  }

  formatChangeValue(): string {
    let val =
      this.getBTCAmount(this.latestValue, this.latestBtcPrice) -
      this.getBTCAmount(this.prevValue, this.preBtcPrice);
    const p = this.getUpOrDown(val);
    if (val < 0) {
      val = -val;
    }
    return p + this.symbol + val.toFixed(8);
  }

  private getBTCAmount(value: number, btcPrice: number) {
    if (!btcPrice) {
      return 0;
    }
    return value / btcPrice;
  }
}

const App = ({
  currency,
  dateRange,
  quoteColor,
  metrics,
  ath,
  bestDay,
  bestDayContribution,
}: {
  currency: CurrencyRateDetail;
  dateRange: TDateRange;
  quoteColor: QuoteColor;
  metrics?: ReactNode;
  ath?: { timestamp: number; value: number; distanceFromAth?: number };
  bestDay?: { timestamp: number; value: number };
  bestDayContribution?: { symbol: string; value: number };
}) => {
  const lineColor = chartColors[0].main;
  const { t, locale } = useTranslation();
  const dateLocale = locale === "zh" ? "zh-CN" : "en-GB";
  const { needResize } = useContext(ChartResizeContext);
  const { reportLoaded } = useContext(OverviewLoadingContext);

  const [totalValueData, setTotalValueData] = useState<TotalValueData>({
    totalValue: 0,
  });
  const [assetChangeData, setAssetChangeData] = useState<AssetChangeData>({
    timestamps: [],
    data: [],
  });
  const [loadFailed, setLoadFailed] = useState(false);

  const [btcAsBase, setBtcAsBase] = useState(false);
  const [excludedProvider, setExcludedProvider] = useState("");

  const [showPercentageInChart, setShowPercentageInChart] = useState(false);

  const [showValue, setShowValue] = useState(false);
  const [chartWidth, setChartWidth] = useState(600);
  const [plotWidthPx, setPlotWidthPx] = useState(450);
  const loadGenRef = useRef(0);
  const rangeKey = useMemo(
    () => `${dateRange.start.getTime()}-${dateRange.end.getTime()}`,
    [dateRange.start, dateRange.end],
  );
  const dataChangedVersion = useDataChangedVersion();

  const totalValue = useMemo(() => totalValueData.totalValue, [totalValueData]);
  const excludedSource = totalValueData.excludedSources?.find((source) => source.provider === excludedProvider);
  const shownTotalValue = totalValue - (excludedSource?.value ?? 0);
  const firstTotalValue = useMemo(
    () => assetChangeData.data[0]?.usdValue ?? 0,
    [assetChangeData],
  );
  const firstDate = useMemo(
    () => timeToDateStr(assetChangeData.timestamps[0] ?? 0),
    [assetChangeData],
  );
  const latestSnapshot = assetChangeData.timestamps.at(-1);

  const totalValueShower = useMemo(
    () =>
      getTotalValueShower(
        btcAsBase,
        firstTotalValue,
        shownTotalValue,
        assetChangeData,
      ),
    [assetChangeData, firstTotalValue, shownTotalValue, btcAsBase],
  );

  const changedValueOrPercentage = useMemo(() => {
    if (showValue) {
      return totalValueShower.formatChangeValue();
    }
    let val = getPercentageChange(
      totalValueShower,
      shownTotalValue,
      firstTotalValue,
    );
    const p = getUpOrDown(val);
    if (val < 0) {
      val = -val;
    }
    return `${p}${prettyNumberToLocaleString(val)}%`;
  }, [showValue, firstTotalValue, shownTotalValue, totalValueShower]);

  useEffect(() => {
    const gen = ++loadGenRef.current;
    setLoadFailed(false);
    void loadData(dateRange, gen)
      .then(() => {
        if (gen !== loadGenRef.current) {
          return;
        }
        resizeChartWithDelay(chartName);
      })
      .catch(() => {
        if (gen === loadGenRef.current) setLoadFailed(true);
      })
      .finally(() => {
        if (gen === loadGenRef.current) {
          reportLoaded();
        }
      });
    return () => { loadGenRef.current += 1; };
  }, [rangeKey, dataChangedVersion]);

  useEffect(() => resizeChart(chartName), [needResize]);

  useEffect(() => {
    const includeLastKnown = () => setExcludedProvider("");
    window.addEventListener(overviewUseLastKnownEvent, includeLastKnown);
    return () => window.removeEventListener(overviewUseLastKnownEvent, includeLastKnown);
  }, []);

  async function loadData(dr: TDateRange, gen: number) {
    return bluebird.all([loadTotalValue(dr, gen), loadChartData(dr, gen)]);
  }

  async function loadTotalValue(dr: TDateRange, gen: number) {
    const tv = await queryTotalValue(dr);
    if (gen !== loadGenRef.current) {
      return;
    }
    setTotalValueData(tv);
    setExcludedProvider(tv.partial ? tv.excludedSources?.[0]?.provider ?? "" : "");
  }

  async function loadChartData(dr: TDateRange, gen: number) {
    const ac = await queryAssetChange(dr);
    if (gen !== loadGenRef.current) {
      return;
    }
    setAssetChangeData(ac);
  }

  function getTotalValueShower(
    btcAsBase: boolean,
    firstTotalValue: number,
    totalValue: number,
    assetChangeData: AssetChangeData,
  ) {
    if (btcAsBase) {
      return new BTCTotalValue(
        firstTotalValue,
        totalValue,
        assetChangeData.data[0]?.btcPrice ?? 0,
        assetChangeData.data[assetChangeData.data.length - 1]?.btcPrice ?? 0,
      );
    }
    return new FiatTotalValue(currency, firstTotalValue, totalValue);
  }

  function getUpOrDown(val: number) {
    const p = val > 0 ? "+" : val === 0 ? "" : "-";
    return p;
  }

  function getPercentageChange(
    ts: TotalValueShower,
    totalValue: number,
    firstTotalValue: number,
  ) {
    // to handle empty data
    if (totalValue === firstTotalValue) {
      return 0;
    }
    if (firstTotalValue === 0) {
      return 100;
    }
    return ts.changePercentage();
  }

  const lineValues = useMemo(() => {
    const baseData = assetChangeData.data[0];
    if (!baseData) {
      return [];
    }

    const baseDataValue =
      (btcAsBase
        ? baseData.btcPrice
          ? baseData.usdValue / baseData.btcPrice
          : 0
        : currencyWrapper(currency)(baseData.usdValue)) || 0.0000000001;

    if (btcAsBase) {
      return assetChangeData.data
        .map((d) => (d.btcPrice ? d.usdValue / d.btcPrice : 0))
        .map((d) =>
          showPercentageInChart ? (d / baseDataValue) * 100 - 100 : d,
        );
    }
    return assetChangeData.data
      .map((d) => currencyWrapper(currency)(d.usdValue))
      .map((d) => (showPercentageInChart ? (d / baseDataValue) * 100 - 100 : d));
  }, [assetChangeData, btcAsBase, currency, showPercentageInChart]);
  const valueBounds = useMemo(() => chartBounds(lineValues.map((totalValue) => ({ totalValue }))), [lineValues]);
  const chartEnd = lineValues.at(-1);
  const chartRef = useRef<ChartJS<"line"> | null>(null);
  useEffect(() => {
    const chart = chartRef.current;
    const endLabel = chart?.canvas.parentElement?.querySelector<HTMLSpanElement>(".t3-chart-end-value");
    if (chart?.scales.y && endLabel && chartEnd !== undefined) {
      endLabel.style.top = `${chart.scales.y.getPixelForValue(chartEnd) + chart.canvas.offsetTop}px`;
    }
  });
  const plottedIndices = useMemo(
    () => downsampleIndices([lineValues], Math.max(40, Math.floor(chartWidth / 2))),
    [lineValues, chartWidth],
  );
  const plottedTimestamps = useMemo(
    () => plottedIndices.map((index) => assetChangeData.timestamps[index]),
    [plottedIndices, assetChangeData.timestamps],
  );
  const latestChartRef = useRef({ bestDay, chartEnd, plottedTimestamps });
  latestChartRef.current = { bestDay, chartEnd, plottedTimestamps };
  const dateTicks = useMemo(() => {
    if (!metrics || !plottedTimestamps.length) return new Set<number>();
    const labelWidthPx = plottedTimestamps.reduce((widest, _, index) =>
      Math.max(widest, formatOverviewDateTick(plottedTimestamps, index, dateLocale).length * 7 + 12), 0);
    return new Set(pickDateTicks({
      timestamps: plottedTimestamps,
      plotWidthPx,
      labelWidthPx,
      minGapPx: 16,
      locale: dateLocale,
    }));
  }, [metrics, plottedTimestamps, plotWidthPx, dateLocale]);
  const overviewBestDayMarker = useMemo<Plugin<"line">>(() => ({
    id: "overview-best-day-marker",
    afterLayout(chart) {
      setPlotWidthPx((previous) => {
        const width = chart.scales.x.right - chart.scales.x.left;
        return Math.abs(previous - width) < 1 ? previous : width;
      });
      const endLabel = chart.canvas.parentElement?.querySelector<HTMLSpanElement>(".t3-chart-end-value");
      const end = chart.data.datasets[0]?.data.at(-1) as number | undefined;
      if (!endLabel || end === undefined) return;
      const endY = chart.scales.y.getPixelForValue(end);
      for (const tick of chart.scales.y.ticks) {
        if (overlapsEndValue(chart.scales.y.getPixelForValue(tick.value), endY, endLabel.offsetHeight)) {
          tick.label = "";
        }
      }
    },
    afterDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      ctx.save();
      ctx.strokeStyle = chartThemeColor("border");
      ctx.lineWidth = 1;
      for (const tick of scales.y.ticks) {
        const y = Math.round(scales.y.getPixelForValue(tick.value)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(chartArea.right, y);
        ctx.lineTo(chart.canvas.clientWidth - 1, y);
        ctx.stroke();
      }
      ctx.restore();
    },
    afterDatasetsDraw(chart) {
      const { bestDay, chartEnd, plottedTimestamps } = latestChartRef.current;
      const endLabel = chart.canvas.parentElement?.querySelector<HTMLSpanElement>(".t3-chart-end-value");
      if (endLabel && chartEnd !== undefined) {
        endLabel.style.top = `${chart.scales.y.getPixelForValue(chartEnd) + chart.canvas.offsetTop}px`;
        endLabel.style.left = `${chart.scales.x.getPixelForValue(plottedTimestamps.length - 1) + chart.canvas.offsetLeft + 6}px`;
      }
      if (!bestDay) return;
      const index = plottedTimestamps.findIndex((timestamp) =>
        new Date(timestamp).toDateString() === new Date(bestDay.timestamp).toDateString());
      if (index < 0) return;
      const { ctx, chartArea } = chart;
      const x = chart.scales.x.getPixelForValue(index);
      const bestLabel = chart.canvas.parentElement?.querySelector<HTMLDivElement>(".t3-chart-best-day");
      const peakY = chart.getDatasetMeta(0).data[index]?.y;
      if (bestLabel && peakY !== undefined) {
        const dashedY = chart.getDatasetMeta(1).data[index]?.y ?? peakY;
        const position = bestDayLabelPosition({
          left: chartArea.left, right: chartArea.right, top: chartArea.top, bottom: chartArea.bottom,
          markerX: x, peakY, dashedY, labelWidth: bestLabel.scrollWidth, labelHeight: bestLabel.offsetHeight,
          linePoints: chart.getDatasetMeta(0).data,
        });
        bestLabel.style.maxWidth = `${position.width}px`;
        bestLabel.style.right = "auto";
        bestLabel.style.left = `${position.x + chart.canvas.offsetLeft}px`;
        bestLabel.style.top = `${position.y + chart.canvas.offsetTop}px`;
      }
      ctx.save();
      ctx.strokeStyle = chartThemeColor("control");
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x, chartArea.top);
      ctx.lineTo(x, chartArea.bottom);
      ctx.stroke();
      ctx.restore();
    },
  }), []);
  const chartPlugins = useMemo(() => metrics
    ? [overviewBestDayMarker, overviewCrosshair] : [], [!!metrics, overviewBestDayMarker]);

  function changePercentageColorClass(
    ts: TotalValueShower,
    totalValue: number,
    firstTotalValue: number,
  ) {
    const pc = getPercentageChange(ts, totalValue, firstTotalValue);
    return positiveNegativeTextClass(pc, quoteColor, 500);
  }

  const chartMax = useMemo(() => {
    if (!metrics || !bestDay || !lineValues.length) return valueBounds.high;
    const peak = lineValues.reduce((highest, value) => Math.max(highest, value), -Infinity);
    return Math.max(valueBounds.high, peak + (valueBounds.high - valueBounds.low) * 0.06);
  }, [metrics, bestDay, lineValues, valueBounds]);

  const options = useMemo(
    () => ({
      maintainAspectRatio: false,
      responsive: true,
      ...(metrics ? { layout: { padding: { top: 13, right: 68, bottom: 12 } } } : {}),
      animation: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? false : { duration: 350 },
      onResize: (_chart: unknown, size: { width: number }) => setChartWidth(size.width),
      hover: {
        mode: "index",
        intersect: false,
      },
      interaction: {
        mode: "index",
        intersect: false,
      },
      plugins: {
        title: {
          display: false,
          // text is set for resizing
          text: chartName,
        },
        datalabels: {
          display: false,
        },
        legend: {
          display: false,
        },
        tooltip: {
          ...glassTooltip,
          ...(metrics ? { position: "overviewTop", yAlign: "top", titleFont: { size: 12, weight: "normal" },
            bodyFont: { size: 12, weight: "bold" } } : {}),
          displayColors: false,
          filter: (item: { datasetIndex: number }) => item.datasetIndex === 0,
          callbacks: {
            label: (context: { parsed: { y: number } }) => {
              const v = metrics ? Math.round(context.parsed.y).toLocaleString() : context.parsed.y.toLocaleString();
              if (showPercentageInChart) {
                return `${v}%`;
              }
              if (btcAsBase) {
                return `${btcSymbol}${v}`;
              }
              return currency.symbol + v;
            },
          },
        },
      },
      scales: {
        x: {
          title: {
            display: false,
          },
          ticks: {
            ...glassScaleOptions.ticks,
            maxRotation: 0,
            minRotation: 0,
            align: "center",
            autoSkip: false,
            callback: function (val: number, index: number) {
              const data = plottedTimestamps;
              if (metrics) return dateTicks.has(index) ? formatOverviewDateTick(data, index, dateLocale) : "";

              const size = data.length;
              const start = 0;
              const end = size - 1;

              // only show start and end date
              if (index === start) {
                return timeToDateStr(data[index]);
              }

              if (index === end) {
                return timeToDateStr(data[index]);
              }

              return "";
            },
          },
          grid: {
            display: false,
          },
        },
        y: {
          title: {
            display: false,
            text: currency.currency,
          },
          offset: !metrics,
          ...(metrics && !btcAsBase && !showPercentageInChart && lineValues.length
            ? { min: valueBounds.low, max: chartMax } : {}),
          ticks: {
            ...glassScaleOptions.ticks,
            precision: 2,
            maxTicksLimit: metrics ? 5 : 4,
            ...(metrics && chartMax !== valueBounds.high ? { includeBounds: false } : {}),
            callback: (value: number, index: number, ticks: { value: number }[]) => {
              return showPercentageInChart
                ? `${value.toLocaleString()}%`
                : metrics ? formatOverviewAxisTicks(ticks.map((tick) => tick.value))[index].replace("k", "K") : simplifyNumber(value);
            },
          },
          grid: {
            ...glassScaleOptions.grid,
          },
        },
      },
    }),
    [
      showPercentageInChart,
      btcAsBase,
      currency.symbol,
      currency.currency,
      plottedTimestamps,
      lineValues,
      valueBounds,
      chartMax,
      dateLocale,
      dateTicks,
      metrics,
    ],
  );

  const lineDataMemo = useMemo(() => {
    const high = !ath || btcAsBase || !plottedTimestamps.length || metrics && ath.distanceFromAth === 0 ? undefined
      : showPercentageInChart
        ? firstTotalValue ? ath.value / firstTotalValue * 100 - 100 : undefined
        : currencyWrapper(currency)(ath.value);
    return {
      labels: plottedTimestamps.map((x) => metrics
        ? new Date(x).toLocaleDateString(dateLocale, { day: "numeric", month: "short" }) : timeToDateStr(x)),
      datasets: [
        {
          label: "Value",
          data: plottedIndices.map((index) => lineValues[index]),
          borderColor: lineColor,
          backgroundColor: "transparent",
          borderWidth: 2,
          tension: 0,
          pointRadius: 0,
          pointHoverRadius: metrics ? 4 : 0,
          pointHoverBorderWidth: 2,
          pointHoverBackgroundColor: chartThemeColor("card"),
          pointHoverBorderColor: lineColor,
          pointStyle: "rotRect",
          segment: {
            borderDash: (segment: { p0DataIndex: number; p1DataIndex: number }) =>
              hasPartialGap(plottedTimestamps[segment.p0DataIndex], plottedTimestamps[segment.p1DataIndex],
                assetChangeData.gaps ?? []) ? [3, 3] : undefined,
          },
          fill: false,
        },
        ...(high === undefined ? [] : [{
          label: t("overview.design.ath"),
          data: plottedTimestamps.map(() => high),
          borderColor: chartThemeColor("faint", 0.6),
          borderWidth: 1,
          borderDash: [4, 4],
          pointRadius: 0,
          fill: false,
        }]),
      ],
    };
  }, [plottedTimestamps, plottedIndices, lineValues, lineColor, ath, btcAsBase, showPercentageInChart, firstTotalValue, currency, t, assetChangeData.gaps, metrics, dateLocale]);
  const contributionValue = bestDayContribution
    ? Math.round(currencyWrapper(currency)(bestDayContribution.value)) : 0;

  return (
    <div className={metrics ? "h-full t3-total-overview" : "h-full"}>
      {loadFailed && <p role="alert" className="text-sm text-destructive">{t("totalValue.loadFailed")}</p>}
      <Card
        className="flex h-full flex-col t3-hero-card"
        onMouseEnter={() => setShowValue(true)}
        onMouseLeave={() => setShowValue(false)}
      >
        <CardHeader className="flex flex-row items-center justify-between pb-2 t3-hero-header">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            {metrics ? t("overview.design.totalValue") : t("totalValue.title").replace("{currency}", totalValueShower.currencyName())}
          </CardTitle>
          <div className="flex space-x-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="t3-icon-button text-muted-foreground"
              aria-label={t("totalValue.showPercentage")}
              aria-pressed={showPercentageInChart}
              onClick={() => setShowPercentageInChart(!showPercentageInChart)}
            >
              <svg
                viewBox="0 0 1024 1024"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <path
                  d="M904.8 167.771429l-48.457143-48.457143a9.177143 9.177143 0 0 0-12.914286 0L119.2 843.314286a9.177143 9.177143 0 0 0 0 12.914285l48.457143 48.457143c3.542857 3.542857 9.371429 3.542857 12.914286 0L904.685714 180.571429c3.657143-3.428571 3.657143-9.257143 0.114286-12.8zM274.285714 438.857143c90.742857 0 164.571429-73.828571 164.571429-164.571429s-73.828571-164.571429-164.571429-164.571428-164.571429 73.828571-164.571428 164.571428 73.828571 164.571429 164.571428 164.571429z m0-246.857143c45.371429 0 82.285714 36.914286 82.285715 82.285714s-36.914286 82.285714-82.285715 82.285715-82.285714-36.914286-82.285714-82.285715 36.914286-82.285714 82.285714-82.285714z m475.428572 393.142857c-90.742857 0-164.571429 73.828571-164.571429 164.571429s73.828571 164.571429 164.571429 164.571428 164.571429-73.828571 164.571428-164.571428-73.828571-164.571429-164.571428-164.571429z m0 246.857143c-45.371429 0-82.285714-36.914286-82.285715-82.285714s36.914286-82.285714 82.285715-82.285715 82.285714 36.914286 82.285714 82.285715-36.914286 82.285714-82.285714 82.285714z"
                  p-id="4221"
                  fill="currentColor"
                ></path>
              </svg>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="t3-icon-button text-muted-foreground"
              aria-label={t("totalValue.switchBase")}
              aria-pressed={btcAsBase}
              onClick={() => setBtcAsBase(!btcAsBase)}
            >
              <svg
                viewBox="0 0 15 15"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <path
                  d="M3.35355 1.85355C3.54882 1.65829 3.54882 1.34171 3.35355 1.14645C3.15829 0.951184 2.84171 0.951184 2.64645 1.14645L0.646447 3.14645C0.451184 3.34171 0.451184 3.65829 0.646447 3.85355L2.64645 5.85355C2.84171 6.04882 3.15829 6.04882 3.35355 5.85355C3.54882 5.65829 3.54882 5.34171 3.35355 5.14645L2.20711 4H9.5C11.433 4 13 5.567 13 7.5C13 7.77614 13.2239 8 13.5 8C13.7761 8 14 7.77614 14 7.5C14 5.01472 11.9853 3 9.5 3H2.20711L3.35355 1.85355ZM2 7.5C2 7.22386 1.77614 7 1.5 7C1.22386 7 1 7.22386 1 7.5C1 9.98528 3.01472 12 5.5 12H12.7929L11.6464 13.1464C11.4512 13.3417 11.4512 13.6583 11.6464 13.8536C11.8417 14.0488 12.1583 14.0488 12.3536 13.8536L14.3536 11.8536C14.5488 11.6583 14.5488 11.3417 14.3536 11.1464L12.3536 9.14645C12.1583 8.95118 11.8417 8.95118 11.6464 9.14645C11.4512 9.34171 11.4512 9.65829 11.6464 9.85355L12.7929 11H5.5C3.567 11 2 9.433 2 7.5Z"
                  fill="currentColor"
                  fillRule="evenodd"
                  clipRule="evenodd"
                ></path>
              </svg>
            </Button>
          </div>
        </CardHeader>
        <CardContent className="flex flex-1 flex-col t3-hero-content">
          <div className="text-2xl font-semibold font-mono tabular-nums tracking-tight t3-hero-value">
            {getTotalValueShower(btcAsBase, firstTotalValue, shownTotalValue, assetChangeData).formatTotalValue()}
            {totalValueData.partial && <span className="ml-2 inline-flex align-middle rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 font-sans text-xs font-medium tracking-normal text-foreground">
              {t("history.partial.label")}
            </span>}
          </div>
          {!!totalValueData.excludedSources?.length && <Select value={excludedSource?.provider ?? "__all__"}
            onValueChange={(value) => setExcludedProvider(value === "__all__" ? "" : value)}>
            <SelectTrigger aria-label={t("totalValue.view")} className="mt-2 w-auto max-w-full font-sans text-xs font-normal">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">{t("totalValue.withLastKnown")}</SelectItem>
              {totalValueData.excludedSources.map((source) => <SelectItem key={source.provider} value={source.provider}>
                {t("totalValue.excluding").replace("{provider}", source.provider)}
              </SelectItem>)}
            </SelectContent>
          </Select>}
          <p className="text-xs text-muted-foreground mb-2 t3-hero-change">
            {metrics && latestSnapshot && !excludedSource ? t("overview.fidelity.lastSnapshot")
              .replace("{date}", new Date(latestSnapshot).toLocaleDateString(dateLocale, { day: "numeric", month: "short" }))
              .replace("{time}", new Date(latestSnapshot).toLocaleTimeString(dateLocale, { hour: "2-digit", minute: "2-digit", hour12: false }))
              : <><span
              className={`tabular-nums ${changePercentageColorClass(
                totalValueShower,
                shownTotalValue,
                firstTotalValue,
              )}`}
            >
              {changedValueOrPercentage}
            </span>{" "}
            {t("totalValue.from").replace("{date}", firstDate)}</>}
          </p>
          {metrics}
          <div className="min-h-[120px] flex-1 t3-hero-chart">
            {bestDay && <div className="t3-chart-best-day">{t(bestDayContribution
              ? "overview.fidelity.bestDayWithSignedAsset" : "overview.design.bestDay")
              .replace("{day}", new Date(bestDay.timestamp).toLocaleDateString(locale === "zh" ? "zh-CN" : "en-GB", { month: "short", day: "numeric" }))
              .replace("{amount}", `${bestDay.value >= 0 ? "+" : "−"}${currency.symbol}${Math.round(currencyWrapper(currency)(Math.abs(bestDay.value))).toLocaleString()}`)
              .replace("{asset}", bestDayContribution?.symbol ?? "")
              .replace("{contribution}", bestDayContribution
                ? `${contributionValue > 0 ? "+" : contributionValue < 0 ? "−" : ""}${currency.symbol}${Math.abs(contributionValue).toLocaleString()}`
                : "")}</div>}
            {metrics && !btcAsBase && !showPercentageInChart && chartEnd !== undefined &&
              <span className="t3-chart-end-value">
                {currency.symbol}{Math.round(chartEnd).toLocaleString()}
              </span>}
            <Line ref={chartRef} key={bestDay?.timestamp ?? "no-best-day"} role="img" aria-label={t("totalValue.chartSummary")
              .replace("{value}", totalValueShower.formatTotalValue())
              .replace("{change}", changedValueOrPercentage)
              .replace("{date}", firstDate)}
              options={options as any} data={lineDataMemo} plugins={chartPlugins} />
          </div>
          {!!assetChangeData.gaps?.length && <p className="mt-1 border-t border-dotted border-muted-foreground/50 pt-1 text-xs text-muted-foreground">
            {t("totalValue.partialGap")}
          </p>}
          {ath && <div className="t3-ath-note">
            <span>{t("overview.design.ath")}</span>
            <strong>{currency.symbol + prettyNumberToLocaleString(currencyWrapper(currency)(ath.value))}</strong>
            <span>{metrics
              ? t(ath.timestamp === latestSnapshot ? "overview.fidelity.athLatest" : "overview.fidelity.athReached")
                .replace("{date}", new Date(ath.timestamp).toLocaleDateString(dateLocale, { day: "numeric", month: "short" }))
              : new Date(ath.timestamp).toLocaleDateString()}</span>
            <span>{ath.distanceFromAth === undefined ? "—" : metrics
              ? t("overview.fidelity.athDistance").replace("{percent}", Math.abs(ath.distanceFromAth).toFixed(2))
              : t("overview.design.belowAth").replace("{percent}", Math.abs(ath.distanceFromAth).toFixed(2))}</span>
          </div>}
        </CardContent>
      </Card>
    </div>
  );
};

export default App;
