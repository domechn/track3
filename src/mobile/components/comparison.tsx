import { hasActiveCustomPrice } from "@/middlelayers/others-fiat";
import type { AssetType } from "@/middlelayers/datafetch/types";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDataChangedVersion } from "@/contexts/data-changed";
import { Asset, CurrencyRateDetail, QuoteColor } from "@/middlelayers/types";
import { queryAllDataDates, queryCoinDataByUUID } from "@/middlelayers/charts";
import { useGroupFiat } from "@/contexts/group-fiat";
import { combineFiatRows, combinedFiatChange, isCombinedFiatRow } from "@/middlelayers/fiat-combine";
import { ASSISTANT_APP_ACTION_EVENT, validateActionArgs } from "@/middlelayers/ai/actions";
import { setCurrentComparisonDates, readAssistantComparisonDates, clearAssistantComparisonDates } from "@/middlelayers/ui-state/page-prefs";
import {
  currencyWrapper,
  prettyNumberKeepNDigitsAfterDecimalPoint,
  prettyNumberToLocaleString,
  prettyPriceNumberToLocaleString,
} from "@/utils/currency";
import { parseDateToTS, timeToDateStr } from "@/utils/date";
import { ButtonGroup, ButtonGroupItem } from "@/components/ui/button-group";
import { positiveNegativeTone } from "@/utils/color";
import { StaggerContainer, FadeUp } from "@/components/motion";
import { Card, CardContent } from "@/mobile/components/ui/card";
import { Button } from "@/components/ui/button";
import PageLoadingOverlay from "@/mobile/components/page-loading-overlay";
import AssetLabel from "@/components/common/asset-label";
import {
  formatAssetLabel,
  getAssetKey,
} from "@/utils/assets";
import {
  CalendarIcon,
  EyeClosedIcon,
  EyeOpenIcon,
} from "@radix-ui/react-icons";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { BottomSheet, DeltaPill, SegmentedControl, useHaptics, useIsMobile } from "@/mobile/components/mobile";
import { isSameDay } from "date-fns";
import { useTranslation } from "@/mobile/i18n";
import ComparisonMoversPanel from "@/components/comparison-movers-panel";
import ComparisonFidelity from "@/mobile/components/comparison-fidelity";
import { ComparisonSortSelect, sortComparisonRows, type ComparisonSort } from "@/components/comparison-sort";
import { StableCoinsQuery } from "@/middlelayers/datafetch/coins/stable";
import { getConfiguration, getStableCoins } from "@/middlelayers/configuration";
import { isInsignificantHolding } from "@/middlelayers/entities/insignificant-holding";
import { useSizeClass } from "@/mobile/components/mobile";
import { isIOS } from "@/utils/platform";

type MetricRow = {
  base: number;
  head: number;
  changePercent: number;
};

export type CoinComparison = {
  symbol: string;
  assetType: AssetType;
  isStable?: boolean;
  // Combined fiat row only: no currency amount changed, so the move is exchange rates alone.
  quantityUnchanged?: boolean;
  amount: MetricRow;
  price: MetricRow;
  value: MetricRow;
};

type QuickCompareType = "7D" | "1M" | "1Y" | "YTD" | "ALL";
const quickRanges: QuickCompareType[] = ["7D", "1M", "1Y", "YTD", "ALL"];

export type DateOption = {
  label: string;
  value: string;
  createdAt?: string;
  snapshotLabel: string;
  displayLabel: string;
};

const App = ({
  currency,
  quoteColor,
}: {
  currency: CurrencyRateDetail;
  quoteColor: QuoteColor;
}) => {
  const { t, locale } = useTranslation();
  const isMobile = useIsMobile();
  const compact = useSizeClass().width === "compact" && isIOS();
  const haptic = useHaptics();
  const quickSwipeStart = useRef<{ x: number; y: number } | null>(null);
  const initialHeadRef = useRef(new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("head"));
  const [pageLoading, setPageLoading] = useState(true);
  const loadGenRef = useRef(0);
  // The dates loader has its own generation: sharing one with the pair loader dropped every dates response after a data change.
  const datesGenRef = useRef(0);

  const [baseId, setBaseId] = useState<string>("");
  const [headId, setHeadId] = useState<string>("");
  const [dateOptions, setDateOptions] = useState<DateOption[]>([]);
  useEffect(() => {
    const base = dateOptions.find((option) => option.value === baseId)?.label;
    const head = dateOptions.find((option) => option.value === headId)?.label;
    if (base && head) setCurrentComparisonDates(base, head);
  }, [baseId, headId, dateOptions]);
  useEffect(() => {
    const applyAssistantDates = () => {
      try {
        const raw = readAssistantComparisonDates();
        if (raw === undefined) return;
        const dates = validateActionArgs("set_comparison_dates", raw);
        const base = dateOptions.find((option) => option.label === dates.base);
        const head = dateOptions.find((option) => option.label === dates.head);
        if (base && head) {
          clearAssistantComparisonDates();
          setCurrentQuickCompare(null);
          setBaseId(base.value);
          setHeadId(head.value);
        }
      } catch {
        clearAssistantComparisonDates();
      }
    };
    applyAssistantDates();
    window.addEventListener(ASSISTANT_APP_ACTION_EVENT, applyAssistantDates);
    return () => window.removeEventListener(ASSISTANT_APP_ACTION_EVENT, applyAssistantDates);
  }, [dateOptions]);
  const [currentQuickCompare, setCurrentQuickCompare] =
    useState<QuickCompareType | null>(null);

  const [baseRaw, setBaseData] = useState<Asset[]>([]);
  const [stableSymbols, setStableSymbols] = useState<Set<string>>(new Set());
  const [customSymbols, setCustomSymbols] = useState<Set<string>>(new Set());
  const [showSmallHoldings, setShowSmallHoldings] = useState(false);
  const [sort, setSort] = useState<ComparisonSort>("currentValue");
  useEffect(() => {
    void getStableCoins().catch(() => []).then(async (symbols) => {
      const chosen = symbols.length ? symbols : await new StableCoinsQuery().listAllStableCoins();
      setStableSymbols(new Set(chosen.map((symbol) => symbol.toUpperCase())));
    }).catch(() => {});
  }, []);
  useEffect(() => {
    let active = true;
    void getConfiguration().then((config) => {
      if (active) setCustomSymbols(new Set(config?.others?.filter(hasActiveCustomPrice)
        .map((item) => item.symbol.toUpperCase()) ?? []));
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const [headRaw, setHeadData] = useState<Asset[]>([]);
  const groupFiat = useGroupFiat();
  // Display rows: with groupFiat all fiat and broker cash is one USD row built from the raw
  // per-currency rows, which also give that row's change.
  const baseData = useMemo(() => combineFiatRows(baseRaw, groupFiat), [baseRaw, groupFiat]);
  const headData = useMemo(() => combineFiatRows(headRaw, groupFiat), [headRaw, groupFiat]);

  const [shouldMaskValue, setShouldMaskValue] = useState<boolean>(false);
  const dataChangedVersion = useDataChangedVersion();

  useEffect(() => {
    if (!baseId || !headId) {
      return;
    }
    setPageLoading(true);
  }, [baseId, headId]);

  const baseDate = useMemo(() => {
    return dateOptions.find((item) => item.value === baseId)?.displayLabel;
  }, [dateOptions, baseId]);

  const headDate = useMemo(() => {
    return dateOptions.find((item) => item.value === headId)?.displayLabel;
  }, [dateOptions, headId]);

  useEffect(() => {
    let cancelled = false;
    const gen = ++datesGenRef.current;

    (async () => {
      const data = await queryAllDataDates();
      if (cancelled || gen !== datesGenRef.current) {
        return;
      }

      const rawOptions = data.map((d) => ({
        label: d.date,
        value: `${d.id}`,
        createdAt: d.createdAt,
      }));
      const dateCounts = rawOptions.reduce(
        (acc, opt) => {
          acc[opt.label] = (acc[opt.label] || 0) + 1;
          return acc;
        },
        {} as Record<string, number>,
      );
      const dateIndexes: Record<string, number> = {};
      const options = rawOptions.map((option) => {
        dateIndexes[option.label] = (dateIndexes[option.label] || 0) + 1;
        const hasMultipleSnapshots = dateCounts[option.label] > 1;
        const displayDate = isMobile ? new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US",
          { year: "numeric", month: "short", day: "numeric" }).format(new Date(parseDateToTS(option.label))) : option.label;
        const snapshotLabel = formatSnapshotLabel(
          option.createdAt,
          dateIndexes[option.label],
        );

        return {
          ...option,
          snapshotLabel,
          displayLabel: hasMultipleSnapshots
            ? `${displayDate} ${snapshotLabel}`
            : displayDate,
        };
      });

      setDateOptions(options);
      if (options.length === 0) {
        setBaseId("");
        setHeadId("");
        setPageLoading(false);
        return;
      }
      const selectedHead = options.find((option) => option.value === initialHeadRef.current);
      initialHeadRef.current = null;
      const selectedIndex = selectedHead ? options.indexOf(selectedHead) : -1;
      const selectedBase = selectedIndex < 0 ? undefined :
        options[selectedIndex + 1] ?? options[selectedIndex - 1] ?? selectedHead;

      // Seed the initial selection on first load. On subsequent
      // refreshes the user may have picked a specific base/head pair,
      // so we keep their selection rather than snapping to the new
      // latest snapshot.
      setBaseId((prev) => {
        if (selectedBase) return selectedBase.value;
        if (prev && options.some((o) => o.value === prev)) {
          return prev;
        }
        return options[1]?.value || options[0].value;
      });
      setHeadId((prev) => {
        if (selectedHead) return selectedHead.value;
        if (prev && options.some((o) => o.value === prev)) {
          return prev;
        }
        return options[0].value;
      });
    })().catch(() => {
      if (!cancelled && gen === datesGenRef.current) {
        setDateOptions([]);
        setBaseData([]);
        setHeadData([]);
        setPageLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [dataChangedVersion, isMobile, locale]);

  useEffect(() => {
    if (!baseId || !headId) {
      return;
    }

    let cancelled = false;
    const gen = ++loadGenRef.current;

    Promise.all([loadDataByUUID(baseId), loadDataByUUID(headId)])
      .then(([nextBaseData, nextHeadData]) => {
        if (cancelled || gen !== loadGenRef.current) {
          return;
        }
        setBaseData(nextBaseData);
        setHeadData(nextHeadData);
        setPageLoading(false);
      })
      .catch(() => {
        if (!cancelled && gen === loadGenRef.current) {
          setBaseData([]);
          setHeadData([]);
          setPageLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [baseId, headId, dataChangedVersion]);

  const coinComparisons = useMemo((): CoinComparison[] => {
    const buildMap = (items: typeof baseData) =>
      new Map(items.map((asset) => [getAssetKey(asset), asset]));
    const baseMap = buildMap(baseData);
    const headMap = buildMap(headData);
    const assetKeys = Array.from(
      new Set(
        [...baseData, ...headData].map((asset) => getAssetKey(asset)),
      ),
    );

    return assetKeys.map((assetKey) => {
      const baseItem = baseMap.get(assetKey);
      const headItem = headMap.get(assetKey);
      const ref = headItem ?? baseItem;

      const makeRow = (baseVal: number, headVal: number): MetricRow => ({
        base: baseVal,
        head: headVal,
        changePercent: baseVal ? ((headVal - baseVal) / baseVal) * 100 : 0,
      });

      return {
        symbol: ref?.symbol ?? "",
        assetType: ref?.assetType ?? "crypto",
        isStable: ref?.assetType === "crypto" && stableSymbols.has(ref.symbol.toUpperCase()),
        ...(groupFiat && ref && isCombinedFiatRow(ref) ? {
          quantityUnchanged: combinedFiatChange(baseRaw, headRaw).parts
            .every((part) => Math.abs(part.amountBefore - part.amountAfter) < 1e-8),
        } : {}),
        amount: makeRow(baseItem?.amount || 0, headItem?.amount || 0),
        price: makeRow(baseItem?.price || 0, headItem?.price || 0),
        value: makeRow(baseItem?.value || 0, headItem?.value || 0),
      };
    });
  }, [baseData, headData, stableSymbols, groupFiat, baseRaw, headRaw]);

  const totalValue = useMemo(() => {
    const baseTotal = baseData.reduce((sum, d) => sum + d.value, 0);
    const headTotal = headData.reduce((sum, d) => sum + d.value, 0);
    return {
      base: baseTotal,
      head: headTotal,
      changePercent: baseTotal
        ? ((headTotal - baseTotal) / baseTotal) * 100
        : 0,
    };
  }, [baseData, headData]);
  const smallComparisons = coinComparisons.filter((coin) =>
    isInsignificantHolding({ symbol: coin.symbol, assetType: coin.assetType,
      value: coin.value.base, isStableCoin: coin.isStable, customPrice: customSymbols.has(coin.symbol.toUpperCase()) }) &&
    isInsignificantHolding({ symbol: coin.symbol, assetType: coin.assetType,
      value: coin.value.head, isStableCoin: coin.isStable, customPrice: customSymbols.has(coin.symbol.toUpperCase()) }));
  const visibleComparisons = showSmallHoldings ? coinComparisons :
    coinComparisons.filter((coin) => !smallComparisons.includes(coin));

  useEffect(() => {
    if (!currentQuickCompare || dateOptions.length === 0) {
      return;
    }

    const latestDate = dateOptions[0];
    setHeadId(latestDate.value);

    const days = parseDaysQuickCompareType(currentQuickCompare);
    const targetBaseDate =
      days >= 0
        ? new Date(parseDateToTS(latestDate.label) - days * 24 * 60 * 60 * 1000)
        : new Date(0);

    const closestDate = dateOptions
      .map((d) => ({
        ...d,
        diff: Math.abs(parseDateToTS(d.label) - targetBaseDate.getTime()),
      }))
      .sort((a, b) => a.diff - b.diff)[0];

    if (closestDate) {
      setBaseId(closestDate.value);
    }
  }, [currentQuickCompare, dateOptions]);

  function parseDaysQuickCompareType(type: QuickCompareType): number {
    switch (type) {
      case "7D":
        return 7;
      case "1M":
        return 30;
      case "1Y":
        return 365;
      case "YTD": {
        const today = new Date();
        const year = today.getFullYear();
        const firstDayOfYear = new Date(year, 0, 1);
        return Math.floor(
          (today.getTime() - firstDayOfYear.getTime()) / (24 * 60 * 60 * 1000),
        );
      }
      case "ALL":
        return -1;
      default:
        return 0;
    }
  }

  function onBaseDateChange(id: string) {
    onDateChange(id, "base");
  }

  function onHeadDateChange(id: string) {
    onDateChange(id, "head");
  }

  function onDateChange(id: string, type: "base" | "head") {
    clearAssistantComparisonDates();
    setCurrentQuickCompare(null);
    if (type === "base") {
      setBaseId(id);
    } else {
      setHeadId(id);
    }
  }

  function onViewOrHideClick() {
    setShouldMaskValue((prev) => !prev);
  }

  async function loadDataByUUID(uuid: string): Promise<Asset[]> {
    const data = await queryCoinDataByUUID(uuid);
    return [...data].sort((a, b) => b.value - a.value);
  }

  function prettyNumber(
    number: number,
    type: "price" | "amount" | "value",
    shouldMask = false,
    convertCurrency = false,
  ): string {
    if (shouldMask) {
      return "***";
    }
    if (!number) {
      return "-";
    }

    let convertedNumber = number;
    if (convertCurrency) {
      convertedNumber = currencyWrapper(currency)(number);
    }

    let res = `${convertedNumber}`;
    if (type === "price") {
      res = prettyPriceNumberToLocaleString(convertedNumber);
    } else if (type === "amount") {
      res = `${prettyNumberKeepNDigitsAfterDecimalPoint(convertedNumber, 8)}`;
    } else if (type === "value") {
      res = prettyNumberToLocaleString(convertedNumber);
    }

    if (convertCurrency) {
      return `${currency.symbol}${isMobile ? "" : " "}${res}`;
    }
    return res;
  }

  function formatVal(val: number, type: "price" | "amount" | "value"): string {
    const shouldMask = shouldMaskValue && type !== "price";
    const shouldConvertCurrency = type === "price" || type === "value";
    return prettyNumber(val, type, shouldMask, shouldConvertCurrency);
  }

  function formatChangePercent(percent: number): string {
    const absStr = prettyNumberToLocaleString(Math.abs(percent));
    if (absStr === "0.00" || absStr === "-0.00") return "—";
    const prefix = percent > 0 ? "↑ " : "↓ ";
    return prefix + absStr + "%";
  }

  function formatDeltaValue(
    diff: number,
    type: "price" | "amount" | "value",
  ): string {
    if (diff === 0) return "—";
    const prefix = diff > 0 ? "+" : "-";
    const abs = Math.abs(diff);
    const raw = formatVal(abs, type);
    if (raw === "-") {
      return "-";
    }
    return `${prefix}${raw}`;
  }

  function changeClass(percent: number): string {
    const absStr = prettyNumberToLocaleString(Math.abs(percent));
    if (absStr === "0.00" || absStr === "-0.00") {
      return "text-muted-foreground";
    }

    const color = positiveNegativeTone(percent, quoteColor);
    if (color === "green") {
      return "text-positive";
    }
    if (color === "red") {
      return "text-negative";
    }
    return "text-muted-foreground";
  }

  function onQuickCompareButtonClick(type: QuickCompareType) {
    clearAssistantComparisonDates();
    setCurrentQuickCompare(type);
    if (isMobile) haptic("selection");
  }

  const hasData = coinComparisons.length > 0;

  if (compact) return <ComparisonFidelity currency={currency} quoteColor={quoteColor} busy={pageLoading}
    dateOptions={dateOptions} baseId={baseId} headId={headId} onBaseChange={onBaseDateChange}
    onHeadChange={onHeadDateChange} coins={visibleComparisons} moverCoins={coinComparisons}
    sort={sort} baseTotal={totalValue.base} headTotal={totalValue.head}
    masked={shouldMaskValue} onToggleMask={onViewOrHideClick}
    smallHoldingsToggle={smallComparisons.length > 0 ? <button type="button" data-testid="small-holdings-toggle"
      className="px-4 py-2 text-sm text-muted-foreground"
      onClick={() => setShowSmallHoldings((shown) => !shown)}>
      {t(showSmallHoldings ? "holdings.small.hide" : "holdings.small.show")
        .replace("{count}", String(smallComparisons.length))}
    </button> : undefined} />;
  return (
    <div className="d2-comparison analyze-comparison relative min-h-[400px]" aria-busy={pageLoading}>
      {!isMobile && <h1 className="sr-only">{t("comparison.h1")}</h1>}
      <StaggerContainer className="space-y-3">
        <FadeUp>
          <Card className="comparison-controls-card">
            <CardContent className="pt-5 pb-4">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div className="flex items-center touch:min-w-0 touch:flex-wrap gap-3">
                  <Button
                    type="button"
                    onClick={onViewOrHideClick}
                    variant="ghost"
                    size={isMobile ? "sm" : "icon"}
                    className="comparison-mask-toggle touch:h-11 text-muted-foreground hover:text-foreground h-9"
                    aria-label={t(shouldMaskValue ? "comparison.showValues" : "comparison.hideValues")}
                    aria-pressed={shouldMaskValue}
                  >
                    {shouldMaskValue ? (
                      <EyeClosedIcon
                        className="h-[22px] w-[22px] text-current"
                        aria-hidden="true"
                      />
                    ) : (
                      <EyeOpenIcon
                        className="h-[22px] w-[22px] text-current"
                        aria-hidden="true"
                      />
                    )}
                    {isMobile && <span>{t(shouldMaskValue ? "comparison.showValues" : "comparison.hideValues")}</span>}
                  </Button>
                  <div className="comparison-date-controls flex items-center gap-2">
                    <div className="comparison-date-field"><span>{t("comparison.baseDate")}</span>
                      <ComparisonDatePicker label={t("comparison.baseDate")} value={baseId}
                        dateOptions={dateOptions} onChange={onBaseDateChange} />
                    </div>
                    {!isMobile && <span className="text-muted-foreground text-sm">vs</span>}
                    <div className="comparison-date-field"><span>{t("comparison.headDate")}</span>
                      <ComparisonDatePicker label={t("comparison.headDate")} value={headId}
                        dateOptions={dateOptions} onChange={onHeadDateChange} />
                    </div>
                  </div>
                </div>
                <div className="comparison-quick-control flex items-center touch:min-w-0 touch:flex-wrap gap-2">
                  <span className="text-muted-foreground text-sm">
                    {t("comparison.quick")}
                  </span>
                  {isMobile ? <div className="comparison-quick-segments"
                    onTouchStart={(event) => {
                      quickSwipeStart.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
                    }}
                    onTouchEnd={(event) => {
                      if (!quickSwipeStart.current) return;
                      const dx = event.changedTouches[0].clientX - quickSwipeStart.current.x;
                      const dy = event.changedTouches[0].clientY - quickSwipeStart.current.y;
                      quickSwipeStart.current = null;
                      if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy)) return;
                      event.preventDefault();
                      if (!currentQuickCompare) {
                        onQuickCompareButtonClick("7D");
                        return;
                      }
                      const index = quickRanges.indexOf(currentQuickCompare);
                      onQuickCompareButtonClick(quickRanges[Math.max(0, Math.min(quickRanges.length - 1, index + (dx < 0 ? 1 : -1)))]);
                    }}>
                    <SegmentedControl value={currentQuickCompare} onChange={onQuickCompareButtonClick}
                    label={t("comparison.quick")}
                    options={quickRanges.map((value) => ({ value, label: t(`comparison.${value === "YTD" ? "ytd" : value === "ALL" ? "all" : value}`) }))} />
                  </div> : <ButtonGroup
                    value={currentQuickCompare || ""}
                    onValueChange={(val: string) => onQuickCompareButtonClick(val as QuickCompareType)}
                  >
                    <ButtonGroupItem value="7D">
                      {t("comparison.7D")}
                    </ButtonGroupItem>
                    <ButtonGroupItem value="1M">
                      {t("comparison.1M")}
                    </ButtonGroupItem>
                    <ButtonGroupItem value="1Y">
                      {t("comparison.1Y")}
                    </ButtonGroupItem>
                    <ButtonGroupItem value="YTD">
                      {t("comparison.ytd")}
                    </ButtonGroupItem>
                    <ButtonGroupItem value="ALL">
                      {t("comparison.all")}
                    </ButtonGroupItem>
                  </ButtonGroup>}
                </div>
              </div>
            </CardContent>
          </Card>
        </FadeUp>

        {!hasData && !pageLoading && (
          <FadeUp>
            <Card>
              <CardContent className="pt-5">
                <div className="text-lg text-muted-foreground text-center py-8">
                  {t("common.noData")}
                </div>
              </CardContent>
            </Card>
          </FadeUp>
        )}

        {hasData && (
          <>
            <FadeUp>
              <Card className="comparison-totals-card">
                <CardContent className="pt-5 pb-4">
                  <p className="text-sm font-medium text-muted-foreground mb-3">
                    {t("comparison.totalValue")}
                  </p>
                  <div className="comparison-total-grid grid grid-cols-[minmax(0,1fr)_96px_minmax(0,1fr)] items-center gap-2">
                    <div className="comparison-total-base min-w-0">
                      <p className="text-xs text-muted-foreground truncate">
                        {baseDate}
                      </p>
                      <p
                        className="text-xl font-semibold tracking-tight truncate tabular-nums"
                        title={formatVal(totalValue.base, "value")}
                      >
                        {formatVal(totalValue.base, "value")}
                      </p>
                    </div>
                    <div className="comparison-total-delta text-center min-w-0">
                      <p className="comparison-total-delta-label text-xs text-muted-foreground">
                        {t("common.changeLabel")}
                      </p>
                      {isMobile ? <DeltaPill value={totalValue.changePercent} quoteColor={quoteColor}>
                        {formatChangePercent(totalValue.changePercent)}
                      </DeltaPill> : <p
                        className={`text-sm font-semibold tabular-nums truncate ${changeClass(totalValue.changePercent)}`}
                      >
                        {formatChangePercent(totalValue.changePercent)}
                      </p>}
                      <p
                        className={`text-xs tabular-nums truncate ${changeClass(
                          totalValue.changePercent,
                        )}`}
                        title={formatDeltaValue(
                          totalValue.head - totalValue.base,
                          "value",
                        )}
                      >
                        {formatDeltaValue(
                          totalValue.head - totalValue.base,
                          "value",
                        )}
                      </p>
                    </div>
                    <div className="comparison-total-head text-right min-w-0">
                      <p className="text-xs text-muted-foreground truncate">
                        {headDate}
                      </p>
                      <p
                        className="text-xl font-semibold tracking-tight truncate tabular-nums"
                        title={formatVal(totalValue.head, "value")}
                      >
                        {formatVal(totalValue.head, "value")}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </FadeUp>

            <FadeUp>
              <ComparisonSortSelect value={sort} onChange={setSort} t={t} />
              <div className="grid gap-3 grid-cols-1 md:grid-cols-2">
                {sortComparisonRows(visibleComparisons, sort).map((coin) => (
                  <CoinCard
                    key={getAssetKey(coin)}
                    coin={coin}

                    headDate={headDate}
                    formatVal={formatVal}
                    formatChangePercent={formatChangePercent}
                    formatDeltaValue={formatDeltaValue}
                    changeClass={changeClass}
                  />
                ))}
              </div>
              {smallComparisons.length > 0 && <button type="button" data-testid="small-holdings-toggle"
                className="mt-3 text-sm text-muted-foreground hover:text-foreground"
                onClick={() => setShowSmallHoldings((shown) => !shown)}>
                {t(showSmallHoldings ? "holdings.small.hide" : "holdings.small.show")
                  .replace("{count}", String(smallComparisons.length))}
              </button>}
            </FadeUp>
            <FadeUp>
              <ComparisonMoversPanel rows={coinComparisons} currency={currency} quoteColor={quoteColor} t={t} shouldMaskValue={shouldMaskValue} />
            </FadeUp>
          </>
        )}
      </StaggerContainer>
      {pageLoading && (
        <PageLoadingOverlay
          title={t("loading.comparison")}
          description={t("loading.comparisonDesc")}
        />
      )}
    </div>
  );
};

function ComparisonDatePicker({
  label,
  value,
  dateOptions,
  onChange,
}: {
  label: string;
  value: string;
  dateOptions: DateOption[];
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [activeDateLabel, setActiveDateLabel] = useState<string | undefined>();
  const selectedOption = useMemo(
    () => dateOptions.find((item) => item.value === value),
    [dateOptions, value],
  );
  const selectedDate = selectedOption
    ? dateOptionToDate(selectedOption)
    : undefined;
  const optionsByDate = useMemo(
    () =>
      dateOptions.reduce(
        (acc, opt) => {
          (acc[opt.label] = acc[opt.label] || []).push(opt);
          return acc;
        },
        {} as Record<string, typeof dateOptions>,
      ),
    [dateOptions],
  );
  const selectableDates = useMemo(
    () => dateOptions.map(dateOptionToDate),
    [dateOptions],
  );
  const multipleSnapshotDates = useMemo(
    () =>
      Object.values(optionsByDate)
        .filter((options) => options.length > 1)
        .map((options) => dateOptionToDate(options[0])),
    [optionsByDate],
  );
  const activeDateOptions = activeDateLabel
    ? optionsByDate[activeDateLabel] || []
    : [];
  const calendarSelectedDate =
    activeDateOptions.length > 0
      ? dateOptionToDate(activeDateOptions[0])
      : selectedDate;

  useEffect(() => {
    if (open) {
      setActiveDateLabel(selectedOption?.label);
    }
  }, [open, selectedOption?.label]);

  function onDateSelect(date?: Date) {
    if (!date) {
      return;
    }

    const dateSnapshots = dateOptions.filter((option) =>
      isSameDay(dateOptionToDate(option), date),
    );
    if (dateSnapshots.length === 0) {
      return;
    }

    if (dateSnapshots.length > 1) {
      setActiveDateLabel(dateSnapshots[0].label);
      return;
    }

    onChange(dateSnapshots[0].value);
    setOpen(false);
  }

  function onSnapshotSelect(option: DateOption) {
    onChange(option.value);
    setOpen(false);
  }

  function isDayDisabled(day: Date) {
    return !selectableDates.some((date) => isSameDay(date, day));
  }

  if (isMobile) {
    return <>
      <Button type="button" variant="outline" className="comparison-date-button min-h-11 min-w-0 max-w-[8.5rem] touch:max-w-none touch:px-2 justify-start"
        disabled={dateOptions.length === 0} aria-label={selectedOption ? `${label}: ${selectedOption.displayLabel}` : label} onClick={() => setOpen(true)}>
        <CalendarIcon aria-hidden="true" className="mr-1 h-4 w-4 shrink-0" />
        <span className="truncate">{selectedOption?.displayLabel || label}</span>
      </Button>
      <BottomSheet open={open} onOpenChange={setOpen} title={label}>
        <div className="space-y-4">
          <label className="grid gap-1 text-sm">{label}
            <input type="date" className="mobile-date-input"
              min={dateOptions.at(-1)?.label} max={dateOptions[0]?.label}
              value={activeDateLabel ?? selectedOption?.label ?? ""}
              onChange={(event) => setActiveDateLabel(event.target.value)} />
          </label>
          <div className="mobile-date-snapshots">
            {activeDateOptions.map((option) => <button type="button" key={option.value}
              className="mobile-date-snapshot" aria-current={option.value === value ? "true" : undefined}
              onClick={() => onSnapshotSelect(option)}>
              <span>{option.displayLabel}</span>
              {option.value === value && <span className="text-sm text-muted-foreground">{t("comparison.selected")}</span>}
            </button>)}
          </div>
        </div>
      </BottomSheet>
    </>;
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="w-[150px] touch:w-[min(150px,100%)] justify-start gap-2 px-3 font-normal"
          disabled={dateOptions.length === 0}
        >
          <CalendarIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="sr-only">{label}: </span>
          <span className="truncate">
            {selectedOption?.displayLabel || label}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={calendarSelectedDate}
          onSelect={onDateSelect}
          defaultMonth={calendarSelectedDate}
          disabled={isDayDisabled}
          modifiers={{ multipleSnapshots: multipleSnapshotDates }}
          modifiersClassNames={{
            multipleSnapshots: "font-semibold underline underline-offset-4",
          }}
          initialFocus
        />
        {activeDateOptions.length > 1 && (
          <div className="border-t px-3 py-3">
            <div className="mb-2 text-xs text-muted-foreground">
              {t("comparison.snapshots")
                .replace("{count}", String(activeDateOptions.length))
                .replace("{date}", activeDateLabel || "")}
            </div>
            <div
              className="grid gap-1"
              role="group"
              aria-label={t("comparison.snapshotsAria")
                .replace("{label}", label)
                .replace("{date}", activeDateLabel || "")}
            >
              {activeDateOptions.map((option) => (
                <Button
                  key={option.value}
                  type="button"
                  variant={option.value === value ? "secondary" : "ghost"}
                  size="sm"
                  className="h-8 justify-start px-2 text-xs font-normal"
                  onClick={() => onSnapshotSelect(option)}
                >
                  <span className="sr-only">{t("comparison.selectSnapshot").replace("{date}", option.displayLabel)}</span>
                  <span>{option.snapshotLabel}</span>
                  {option.value === value && (
                    <span className="ml-auto text-[11px] text-muted-foreground">
                      {t("comparison.selected")}
                    </span>
                  )}
                </Button>
              ))}
            </div>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function dateOptionToDate(option: DateOption): Date {
  return new Date(parseDateToTS(option.label));
}

function formatSnapshotLabel(createdAt: string | undefined, index: number) {
  if (!createdAt) {
    return `Snapshot ${index}`;
  }

  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) {
    return `Snapshot ${index}`;
  }

  const time = timeToDateStr(date, true).split(" ")[1];
  return time || `Snapshot ${index}`;
}

function CoinCard({
  coin,
  baseDate,
  headDate,
  formatVal,
  formatChangePercent,
  formatDeltaValue,
  changeClass,
}: {
  coin: CoinComparison;
  baseDate?: string;
  headDate?: string;
  formatVal: (val: number, type: "price" | "amount" | "value") => string;
  formatChangePercent: (percent: number) => string;
  formatDeltaValue: (
    diff: number,
    type: "price" | "amount" | "value",
  ) => string;
  changeClass: (percent: number) => string;
}) {
  const { t } = useTranslation();
  const metrics: {
    label: string;
    type: "amount" | "price" | "value";
    row: MetricRow;
  }[] = [
    { label: t("common.amountLabel"), type: "amount", row: coin.amount },
    { label: t("common.priceLabel"), type: "price", row: coin.price },
    { label: t("common.valueLabel"), type: "value", row: coin.value },
  ];

  return (
    <Card>
      <CardContent className="pt-4 pb-3">
        <div className="flex items-center mb-3">
          <AssetLabel asset={coin} labelClassName="text-sm font-medium" />
        </div>

        <div className="comparison-metric-header grid grid-cols-[56px_minmax(0,1fr)_96px_minmax(0,1fr)] mb-1 gap-2">
          <span className="text-xs text-muted-foreground">
            {t("common.metricLabel")}
          </span>
          <span className="text-xs text-muted-foreground truncate">
            {baseDate}
          </span>
          <span className="text-xs text-muted-foreground text-center">
            {t("common.changeLabel")}
          </span>
          <span className="text-xs text-muted-foreground text-right truncate">
            {headDate}
          </span>
        </div>

        <div className="space-y-2">
          {metrics.map((m) => {
            const baseText = formatVal(m.row.base, m.type);
            const headText = formatVal(m.row.head, m.type);
            const diffText = formatDeltaValue(m.row.head - m.row.base, m.type);
            return (
              <div
                key={m.type}
                className="comparison-metric-row grid grid-cols-[56px_minmax(0,1fr)_128px_minmax(0,1fr)] items-center gap-3 py-0.5"
              >
                <div className="comparison-metric-label text-xs text-muted-foreground">{m.label}</div>
                <span
                  className="comparison-metric-base text-sm truncate tabular-nums"
                  title={baseText}
                >
                  {baseText}
                </span>
                <div
                  className="comparison-metric-delta min-w-0 text-center truncate"
                  title={m.row.head === m.row.base ? "—" : `${formatChangePercent(m.row.changePercent)} (${diffText})`}
                >
                  <span
                    className={`text-xs tabular-nums ${changeClass(m.row.changePercent)}`}
                  >
                    {formatChangePercent(m.row.changePercent)}
                  </span>
                  {m.row.head !== m.row.base && <span className="text-[11px] text-muted-foreground tabular-nums ml-1">
                    ({diffText})
                  </span>}
                </div>
                <span
                  className="comparison-metric-head text-sm text-right truncate tabular-nums"
                  title={headText}
                >
                  {headText}
                </span>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

export default App;
