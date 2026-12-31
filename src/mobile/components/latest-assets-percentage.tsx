import { groupFiatArgs, isCombinedFiatRow } from "@/middlelayers/fiat-combine";
import { hasActiveCustomPrice } from "@/middlelayers/others-fiat";
import { Doughnut } from "react-chartjs-2";
import {
  CurrencyRateDetail,
  LatestAssetsPercentageData,
  TDateRange,
} from "@/middlelayers/types";
import { Card, CardContent } from "@/mobile/components/ui/card";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import {
  currencyWrapper,
  prettyNumberKeepNDigitsAfterDecimalPoint,
  prettyNumberToLocaleString,
  prettyPriceNumberToLocaleString,
} from "@/utils/currency";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { ChevronLeftIcon, ChevronRightIcon } from "@radix-ui/react-icons";
import { Link } from "react-router-dom";
import { OpenInNewWindowIcon } from "@radix-ui/react-icons";
import {
  queryLatestAssetsPercentage,
  resizeChart,
  resizeChartWithDelay,
} from "@/middlelayers/charts";
import { ChartResizeContext } from "@/mobile/App";
import { offsetHoveredItemWrapper } from "@/utils/legend";
import { ChartJSOrUndefined } from "react-chartjs-2/dist/types";
import { getChartPalette, glassTooltip } from "@/mobile/chart-theme";
import { useTheme } from "@/mobile/components/common/theme";
import { OverviewLoadingContext } from "@/contexts/overview-loading";
import AssetLabel from "@/components/common/asset-label";
import {
  buildAssetDetailsPath,
  formatAssetLabel,
  getAssetKey,
} from "@/utils/assets";
import { useTranslation } from "@/mobile/i18n";
import { useDataChangedVersion } from "@/contexts/data-changed";
import { useGroupFiat } from "@/contexts/group-fiat";
import { getConfiguration, getStableCoins } from "@/middlelayers/configuration";
import { isInsignificantHolding } from "@/middlelayers/entities/insignificant-holding";
import { useIsMobile } from "@/mobile/components/mobile";

const chartName = "Percentage of Assets";

const App = ({
  currency,
  dateRange,
  holdings = false,
}: {
  currency: CurrencyRateDetail;
  dateRange: TDateRange;
  holdings?: boolean;
}) => {
  const { t } = useTranslation();
  const { resolvedTheme } = useTheme();
  const isMobile = useIsMobile();
  const palette = getChartPalette(isMobile, resolvedTheme);
  const { needResize } = useContext(ChartResizeContext);
  const { reportLoaded } = useContext(OverviewLoadingContext);
  const [dataPage, setDataPage] = useState<number>(0);
  const [latestAssetsPercentageData, setLatestAssetsPercentageData] =
    useState<LatestAssetsPercentageData>([]);
  const [showSmallHoldings, setShowSmallHoldings] = useState(false);
  const [stableSymbols, setStableSymbols] = useState<Set<string>>(new Set());
  const [customSymbols, setCustomSymbols] = useState<Set<string>>(new Set());
  const chartRef =
    useRef<ChartJSOrUndefined<"doughnut", number[], unknown>>(null);
  const pageSize = 5;
  useEffect(() => {
    let active = true;
    void getStableCoins().then((symbols) => {
      if (active) setStableSymbols(new Set(symbols.map((symbol) => symbol.toUpperCase())));
    }).catch(() => undefined);
    void getConfiguration().then((config) => {
      if (active) setCustomSymbols(new Set(config?.others?.filter(hasActiveCustomPrice)
        .map((item) => item.symbol.toUpperCase()) ?? []));
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const percentageData = useMemo(() => {
    return splitTopAndOtherData(latestAssetsPercentageData);
  }, [latestAssetsPercentageData]);

  const rangeKey = useMemo(
    () => `${dateRange.start.getTime()}-${dateRange.end.getTime()}`,
    [dateRange.start, dateRange.end],
  );
  const dataChangedVersion = useDataChangedVersion();
  const groupFiat = useGroupFiat();

  useEffect(() => {
    let active = true;
    void queryLatestAssetsPercentage(dateRange, ...groupFiatArgs(groupFiat))
      .then((data) => {
        if (active) {
          setLatestAssetsPercentageData(data);
          resizeChartWithDelay(chartName);
        }
      })
      .finally(() => {
        if (active) {
          reportLoaded();
        }
      });

    return () => {
      active = false;
    };
  }, [rangeKey, dataChangedVersion, groupFiat]);

  useEffect(() => resizeChart(chartName), [needResize]);

  const smallHoldings = latestAssetsPercentageData.filter((asset) => isInsignificantHolding({
    symbol: asset.coin, assetType: asset.assetType, value: asset.value,
    isStableCoin: stableSymbols.has(asset.coin.toUpperCase()),
    customPrice: customSymbols.has(asset.coin.toUpperCase()),
  }));
  const visibleHoldings = showSmallHoldings ? latestAssetsPercentageData :
    latestAssetsPercentageData.filter((asset) => !smallHoldings.includes(asset));
  const smallHoldingsToggle = smallHoldings.length > 0 && <button type="button"
    data-testid="small-holdings-toggle" className="px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
    onClick={() => { setShowSmallHoldings((shown) => !shown); setDataPage(0); }}>
    {t(showSmallHoldings ? "holdings.small.hide" : "holdings.small.show")
      .replace("{count}", String(smallHoldings.length))}
  </button>;
  const maxDataPage = useMemo(() => {
    // - 0.000000000001 is for float number precision
    const mp = Math.floor(
      visibleHoldings.length / pageSize - 0.000000000001,
    );
    return mp >= 0 ? mp : 0;
  }, [visibleHoldings]);

  const pagedLatestAssetsPercentageData = useMemo(
    () =>
      visibleHoldings.slice(
        dataPage * pageSize,
        (dataPage + 1) * pageSize,
      ),
    [visibleHoldings, dataPage],
  );


  const options = {
    maintainAspectRatio: false,
    responsive: true,
    animation: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? false : { duration: 350 },
    interaction: { mode: "nearest" as const, intersect: false },
    layout: {
      padding: isMobile ? 0 : 20,
    },
    plugins: {
      // text is set for resizing
      title: { display: false, text: chartName },
      legend: {
        display: !isMobile,
        position: "right",
        font: {
          size: 13,
        },
        labels: { font: {} },
        onHover: (e: any, legendItem: { index: number }, legend: any) =>
          offsetHoveredItemWrapper(chartRef.current)(e, legendItem, legend),
        // disable onclick
        onClick: () => {},
      },
      datalabels: {
        display: false,
      },
      tooltip: {
        ...glassTooltip,
        callbacks: {
          label: (context: { parsed: number }) => {
            return currency.symbol + context.parsed.toLocaleString();
          },
        },
      },
    },
  };

  function splitTopAndOtherData(d: LatestAssetsPercentageData) {
    const count = 5;
    if (d.length <= count) {
      return d;
    }
    const sorted = [...d].sort((a, b) => b.percentage - a.percentage);
    const top = sorted.slice(0, count);
    const other = sorted.slice(count);

    return [
      ...top,
      other
        ? {
            coin: "Other",
            percentage: other.reduce((acc, o) => acc + o.percentage, 0),
            value: other.reduce((acc, o) => acc + o.value, 0),
            chartColor: other[0]?.chartColor ?? "#4B5563",
          }
        : null,
    ].filter((x): x is NonNullable<typeof x> => !!x);
  }

  function lineData() {
    const d = percentageData;
    return {
      labels: d.map((coin) => `${coin.percentage.toFixed(2)}% ` + coin.coin),
      datasets: [
        {
          data: d.map((coin) => currencyWrapper(currency)(coin.value)),
          borderColor: "transparent",
          backgroundColor: d.map(
            (_coin, i) => palette[i % palette.length].main,
          ),
          borderWidth: 0,
          hoverOffset: 5,
          cutout: "78%",
        },
      ],
    };
  }

  function renderDoughnut() {
    return (
      <Doughnut ref={chartRef} role="img"
        aria-label={t("latestAssets.chartSummary").replace("{assets}",
          percentageData.map((asset) => `${asset.coin} ${asset.percentage.toFixed(1)}%`).join(", "))}
        options={options as any} data={lineData()} />
    );
  }

  function renderTokenHoldingList() {
    return (
      <>
        <div className="flex w-[100%] h-[40px] justify-between items-center">
          <div className="text-sm font-medium text-muted-foreground ml-2">
            {t("latestAssets.tokenHolding")}
          </div>
          <div className="flex space-x-2 py-3 items-center">
            <Button
              variant="outline"
              size="sm"
              aria-label={t("latestAssets.previousPage")}
              className="h-8 min-w-[32px] touch:h-11 touch:min-w-[44px] px-3"
              onClick={() => setDataPage(Math.max(dataPage - 1, 0))}
              disabled={dataPage <= 0}
            >
              <ChevronLeftIcon />
            </Button>
            <div className="text-muted-foreground text-xs">
              {dataPage + 1} {"/"} {maxDataPage + 1}
            </div>
            <Button
              variant="outline"
              size="sm"
              aria-label={t("latestAssets.nextPage")}
              className="h-8 min-w-[32px] touch:h-11 touch:min-w-[44px] px-3"
              onClick={() => setDataPage(Math.min(dataPage + 1, maxDataPage))}
              disabled={dataPage >= maxDataPage}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        </div>
        <Separator />
        <Table>
          <TableBody>
            {pagedLatestAssetsPercentageData.map((d) => (
              <TableRow
                key={getAssetKey({
                  symbol: d.coin,
                  assetType: d.assetType,
                })}
                className="h-[42px]"
              >
                <TableCell className="py-1.5 touch:py-0">
                  <Link
                    to={buildAssetDetailsPath({
                      symbol: d.coin,
                      assetType: d.assetType,
                    })}
                    className="group inline-flex touch:min-h-11 flex-row items-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="sr-only">{t("common.openAssetDetails").replace(
                      "{asset}",
                      formatAssetLabel({ symbol: d.coin, assetType: d.assetType }),
                    )}</span>
                    <div
                      className="mr-1 font-medium text-sm"
                      title={"" + d.amount}
                    >
                      {d.amount >= 1
                        ? prettyNumberKeepNDigitsAfterDecimalPoint(d.amount, 4)
                        : prettyPriceNumberToLocaleString(d.amount)}
                    </div>
                    <AssetLabel
                      asset={{ symbol: d.coin, assetType: d.assetType }}
                      className="min-w-0"
                      labelClassName="text-muted-foreground text-xs truncate"
                    />
                    <OpenInNewWindowIcon className="ml-2 h-3 w-3 hidden group-hover:inline-block touch:inline-block text-muted-foreground" />
                  </Link>
                </TableCell>
                <TableCell className="text-right py-1.5">
                  <div className="text-muted-foreground text-xs">
                    {currency.symbol +
                      prettyNumberToLocaleString(
                        currencyWrapper(currency)(d.value),
                      )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {smallHoldingsToggle}
      </>
    );
  }

  function renderMobileHoldingList() {
    return <>
      <div className="mobile-allocation-rows">
        {pagedLatestAssetsPercentageData.map((asset) => {
          const reference = { symbol: asset.coin, assetType: asset.assetType };
          return <Link key={getAssetKey(reference)} to={buildAssetDetailsPath(reference)}
            className="mobile-list-row mobile-allocation-row">
            <span className="sr-only">{t("common.openAssetDetails").replace("{asset}", formatAssetLabel(reference))}</span>
            <span className="mobile-allocation-name">
              <strong>{asset.coin}{groupFiat && isCombinedFiatRow(reference) &&
                <small className="fd-fiat-cash-tag" data-testid="combined-fiat-badge"> · {t("fiat.combined.label")}</small>}</strong>
              <span>{asset.amount >= 1
                ? asset.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })
                : prettyPriceNumberToLocaleString(asset.amount)}</span>
            </span>
            <span className="mobile-allocation-value">
              <strong className="ios-money">{currency.symbol + prettyNumberToLocaleString(currencyWrapper(currency)(asset.value))}</strong>
              <span>{asset.percentage.toFixed(1)}%</span>
            </span>
          </Link>;
        })}
      </div>
      {maxDataPage > 0 && <div className="mobile-allocation-pagination">
        <Button variant="ghost" size="icon" aria-label={t("latestAssets.previousPage")}
          disabled={dataPage <= 0} onClick={() => setDataPage(Math.max(0, dataPage - 1))}><ChevronLeftIcon /></Button>
        <span className="ios-footnote">{dataPage + 1} / {maxDataPage + 1}</span>
        <Button variant="ghost" size="icon" aria-label={t("latestAssets.nextPage")}
          disabled={dataPage >= maxDataPage} onClick={() => setDataPage(Math.min(maxDataPage, dataPage + 1))}><ChevronRightIcon /></Button>
      </div>}
      {smallHoldingsToggle}
    </>;
  }

  if (holdings) return (
    <Card className="t3-overview-panel t3-holdings-panel">
      <header className="t3-overview-panel-heading">
        <h2>{t("overview.design.holdings")}</h2>
        <span>{t("overview.design.assetCount").replace("{count}", String(visibleHoldings.length))}</span>
      </header>
      <div className="t3-holdings-head"><span>{t("overview.design.asset")}</span><span>{t("overview.design.amount")}</span><span>{t("overview.design.value")}</span></div>
      <div className="t3-holdings-body">
        {visibleHoldings.map((asset) => <Link key={getAssetKey({ symbol: asset.coin, assetType: asset.assetType })}
          to={buildAssetDetailsPath({ symbol: asset.coin, assetType: asset.assetType })}
          className="t3-holdings-row">
          <span><span className="sr-only">{t("common.openAssetDetails").replace("{asset}", formatAssetLabel({ symbol: asset.coin, assetType: asset.assetType }))} </span><strong>{asset.coin}</strong>{groupFiat && isCombinedFiatRow({ symbol: asset.coin, assetType: asset.assetType }) &&
            <small data-testid="combined-fiat-badge">{t("fiat.combined.label")}</small>}<small>{asset.percentage.toFixed(1)}%</small></span>
          <span>{asset.amount.toLocaleString(undefined, { maximumFractionDigits: 4 })}</span>
          <span>{currency.symbol + prettyNumberToLocaleString(currencyWrapper(currency)(asset.value))}</span>
        </Link>)}
      </div>
      {smallHoldingsToggle}
    </Card>
  );

  return (
    <div>
      <Card className="overview-allocation-card">
        <CardContent className="p-6">
          <div className="grid gap-4 grid-cols-2 md:grid-cols-5 mobile-allocation-layout">
            <div className="col-span-2 md:col-span-3 h-[330px] mobile-allocation-chart">
              {renderDoughnut()}
              {isMobile && <div className="mobile-allocation-center">
                <strong className="ios-money">{currency.symbol + prettyNumberToLocaleString(
                  currencyWrapper(currency)(latestAssetsPercentageData.reduce((sum, asset) => sum + asset.value, 0)),
                )}</strong>
              </div>}
            </div>
            <div className="col-span-2 md:col-span-2 flex flex-col items-start justify-center">
              {isMobile ? renderMobileHoldingList() : renderTokenHoldingList()}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
};

export default App;
