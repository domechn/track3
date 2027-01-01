import {
  Chart as ChartJS,
  registerables,
  CategoryScale,
  LinearScale,
  PointElement,
  ArcElement,
  LineElement,
  Title,
  Tooltip as ChartTooltip,
  Legend,
} from "chart.js";
import FirstRunOnboarding from "@/components/onboarding";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import RefreshData from "../refresh-data";
import ChartDataLabels from "chartjs-plugin-datalabels";
import PageWrapper from "../page-wrapper";
import DatePicker from "../date-picker";
import RealTimeTotalValue from "../realtime-total-value";
import Sidebar from "../sidebar";
import ShareDialog from "../share-card/share-dialog";
import { PageActionsSlotContext } from "../page-actions";
import { useScrollbarGutterVar } from "../use-scrollbar-gutter";
import { createPortal } from "react-dom";
import { AnimatedPage } from "../motion";
import PageLoadingOverlay from "../page-loading-overlay";
import AutoBackupIndicator from "../auto-backup-indicator";
import SyncStatusIndicator from "../sync-status-indicator";
import DesktopOverviewSkeleton from "../desktop-overview-skeleton";
import DesktopErrorBoundary from "../desktop-error-boundary";
import { SummaryLoadingContext } from "../summary-loading-context";
import { SummaryFidelityRangeContext } from "../summary-fidelity-range-context";
import { summaryPresetRange } from "@/middlelayers/summary-range";
import "./index.css";
import { Route, Routes, HashRouter, Outlet, Navigate, useLocation, Link } from "react-router-dom";
import { BellIcon } from "@radix-ui/react-icons";
import { useAlertBadge } from "../use-alert-badge";

import { CurrencyRateDetail, QuoteColor, TDateRange } from "@/middlelayers/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getAvailableDates,
  queryLastRefreshAt,
  getDataFingerprint,
} from "@/middlelayers/charts";
import {
  queryPreferCurrency,
  getLicenseIfIsPro,
  getInitialQueryDateRange,
  getQuoteColor,
} from "@/middlelayers/configuration";
import React from "react";
import { Progress } from "../ui/progress";
import {
  autoBackupHistoricalData,
  autoImportHistoricalData,
} from "@/middlelayers/data";
import { DateRange } from "react-day-picker";
import { isValid, parseISO } from "date-fns";
import { invalidateCacheGroups } from "@/middlelayers/datafetch/utils/cache";
import { CACHE_GROUP_KEYS } from "@/middlelayers/consts";
import { APP_SOFT_REFRESH_EVENT } from "@/utils/hook";
import { ASSISTANT_APP_ACTION_EVENT, validateActionArgs } from "@/middlelayers/ai/actions";
import { setCurrentDateRange, readAssistantDateRange, clearAssistantDateRange } from "@/middlelayers/ui-state/page-prefs";
import { ChartResizeContext } from "@/App";
import { useTranslation } from "@/i18n";
import { DataChangedContext } from "@/contexts/data-changed";
import { reloadGroupFiat } from "@/contexts/group-fiat";
import { LatestSourceNamesProvider } from "@/components/source-name-order";
import { processAlerts } from "@/middlelayers/alerts";
import { deliverAlerts, formatAlert } from "@/middlelayers/alert-notifications";
import { syncRuntime } from "@/middlelayers/sync/runtime";
import { toast } from "@/components/ui/use-toast";
import { DisplayCurrencyContext, useDisplayCurrencyState } from "@/contexts/display-currency";
import { redactSecrets, sanitizeUntrustedText } from "@/middlelayers/security/redact";

const Setting = React.lazy(() => import("../settings"));
const HistoricalData = React.lazy(() => import("../historical-data"));
const Overview = React.lazy(() => import("../overview"));
const Comparison = React.lazy(() => import("../comparison"));
const Rebalance = React.lazy(() => import("../rebalance"));
const GoalsAlerts = React.lazy(() => import("../goals-alerts"));
const GoalsKinds = React.lazy(() => import("../goals-desktop").then((module) => ({ default: module.GoalsKinds })));
const WalletAnalysis = React.lazy(() => import("../wallet-analytics"));
const CoinAnalysis = React.lazy(() => import("../coin-analytics"));
const Configuration = React.lazy(() => import("@/components/configuration"));
const DataManagement = React.lazy(() => import("@/components/data-management"));
const SystemInfo = React.lazy(() => import("@/components/system-info"));
const ChatPage = React.lazy(() => import("@/components/assistant/chat-page"));
const AssistantSettings = React.lazy(
  () => import("@/components/settings/assistant"),
);
const SyncSettingsPage = React.lazy(() => import("@/components/settings/sync"));
const Summary = React.lazy(() => import("../summary"));
const Appearance = React.lazy(() => import("../appearance"));
const CostBasis = React.lazy(() => import("../cost-basis"));

ChartJS.register(
  ...registerables,
  ArcElement,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Title,
  ChartTooltip,
  Legend,
  ChartDataLabels,
);

export const RefreshButtonLoadingContext = React.createContext<{
  buttonLoading: boolean;
  setButtonLoading: React.Dispatch<React.SetStateAction<boolean>>;
  progress: number;
  setProgress: React.Dispatch<React.SetStateAction<number>>;
}>(null as any);

// Lives above the top bar, which unmounts on the Assistant page, so a running refresh keeps its state.
function RefreshStateProvider({ children }: { children: React.ReactNode }) {
  const [buttonLoading, setButtonLoading] = useState(false);
  const [progress, setProgress] = useState(0);
  const value = useMemo(() => ({ buttonLoading, setButtonLoading, progress, setProgress }), [buttonLoading, progress]);
  return <RefreshButtonLoadingContext.Provider value={value}>{children}</RefreshButtonLoadingContext.Provider>;
}

type DateChange = (selectedTimes: number, nextDateRange: DateRange | undefined) => void;

// The shell knows which page is open; its page-specific controls move into that page's title row.
function PageControls({
  page, currentCurrency, availableDates, dateRange, onDatePickerValueChange, lastRefreshAt, fidelityBusy,
}: {
  page: "overview" | "summary" | "coin" | "wallets";
  currentCurrency: CurrencyRateDetail;
  availableDates: Date[];
  dateRange: DateRange | undefined;
  onDatePickerValueChange: DateChange;
  lastRefreshAt?: string;
  fidelityBusy?: boolean;
}) {
  const { t } = useTranslation();
  const { range: fidelityRange, setRange: setSummaryRange, label: selectedFidelityRange, setLabel: setSelectedFidelityRange } = React.useContext(SummaryFidelityRangeContext);
  const fidelityPage = page === "summary" || page === "coin";
  const isOverview = page === "overview";
  const selectedSnapshots = availableDates.filter((date) => dateRange?.from && dateRange.to && date >= dateRange.from && date <= dateRange.to).length;
  const fidelityDateRange = fidelityRange
    ? { from: fidelityRange.start, to: fidelityRange.end }
    : { from: availableDates[0], to: availableDates.at(-1) };
  const overviewPresets = [
    { label: "1D", days: 1 }, { label: "7D", days: 7 }, { label: "30D", days: 30 },
    { label: "90D", days: 90 }, { label: "1Y", days: 365 }, { label: "All", days: -1 },
  ] as const;
  const rangeSpan = dateRange?.from && dateRange.to
    ? Math.round((dateRange.to.getTime() - dateRange.from.getTime()) / 86400000) : -1;
  const activeOverviewPreset = overviewPresets.find((preset) => preset.days === rangeSpan)?.label ??
    (selectedSnapshots === availableDates.length ? "All" : "");

  return <div className={fidelityPage ? `t3-fidelity-topbar-controls t3-fidelity-topbar-${page} flex items-center` : `t3-page-controls t3-page-controls-${page} flex items-center`}>
    {page === "summary" && <div className="t3-fidelity-ranges" role="group" aria-label={t("datePicker.predefined")}>
      {(["1D", "7D", "30D", "90D", "1Y", "All"] as const).map((label) => {
        const chosen = summaryPresetRange(availableDates, label);
        const isSelected = fidelityBusy ? label === "All"
          : availableDates.length < 2 ? label === "1D"
          : label === selectedFidelityRange;
        return <button key={label} type="button" aria-pressed={!!isSelected} disabled={!chosen || availableDates.length < 2 || fidelityBusy}
          onClick={() => {
            if (!chosen) return;
            setSelectedFidelityRange(label);
            setSummaryRange(label === "All" ? undefined : chosen);
            onDatePickerValueChange(availableDates.filter((date) => date >= chosen.start && date <= chosen.end).length,
              { from: chosen.start, to: chosen.end });
          }}>{label}</button>;
      })}
    </div>}
    {!fidelityPage && availableDates.length > 0 && <div className="t3-topbar-ranges" role="group" aria-label={t("datePicker.predefined")}>
      {([10, 30, 50, 100, -1] as const).map((count) => {
        const selected = count < 0 ? availableDates : availableDates.slice(-count);
        return <button key={count} type="button"
          aria-label={count < 0 ? `${t("datePicker.all")} ${t("datePicker.predefined")}` : t(`datePicker.last${count}`)}
          aria-pressed={count < 0 ? selectedSnapshots === availableDates.length : count <= availableDates.length && selectedSnapshots === count}
          onClick={() => onDatePickerValueChange(selected.length, { from: selected[0], to: selected[selected.length - 1] })}>
          {count < 0 ? t("datePicker.all") : count}
        </button>;
      })}
    </div>}
    {isOverview && availableDates.length > 0 && <div className="t3-fidelity-ranges" role="group" aria-label={t("overview.fidelity.period")}>
      {overviewPresets.map(({ label, days }) => <button key={label} type="button"
        aria-pressed={activeOverviewPreset === label}
        onClick={() => {
          const latest = availableDates.at(-1);
          const selected = days < 0 || !latest ? availableDates
            : availableDates.filter((date) => date.getTime() >= latest.getTime() - days * 86400000);
          onDatePickerValueChange(selected.length, { from: selected[0], to: selected.at(-1) });
        }}>{label}</button>)}
    </div>}
    {fidelityPage && (fidelityBusy || lastRefreshAt) && <span className="t3-fidelity-stamp"><i className={fidelityBusy ? "off" : ""} />{fidelityBusy ? t("summary.fidelity.loadingLabel") : `${t("summary.fidelity.updated")} ${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(lastRefreshAt ?? 0))}`}</span>}
    <div className={fidelityPage ? "t3-fidelity-date-control" : undefined}><DatePicker
      availableDates={availableDates}
      value={fidelityPage ? fidelityDateRange : dateRange}
      currency={currentCurrency}
      onDateChange={(count, next) => {
        if (fidelityPage) {
          const all = next?.from?.getTime() === availableDates[0]?.getTime() && next?.to?.getTime() === availableDates.at(-1)?.getTime();
          setSummaryRange(all || !next?.from || !next.to ? undefined : { start: next.from, end: next.to });
          setSelectedFidelityRange(all ? "All" : "custom");
        }
        onDatePickerValueChange(count, next);
      }}
      overviewFidelity={isOverview}
    /></div>
  </div>;
}

// One desktop top bar on every route: live total and source status on the left; sync, Refresh and alerts on the right.
function TopBar({
  isProUser,
  syncVariant,
  quoteColor,
  currentCurrency,
  lastRefreshAt,
  onRefreshSuccess,
  refreshDisabled,
}: {
  isProUser: boolean;
  syncVariant: "overview" | "records" | "default";
  quoteColor: QuoteColor;
  currentCurrency: CurrencyRateDetail;
  lastRefreshAt?: string;
  onRefreshSuccess: () => void;
  refreshDisabled?: boolean;
}) {
  const { t } = useTranslation();
  const unreadAlerts = useAlertBadge();
  const { pathname } = useLocation();
  const isOverview = pathname === "/overview";
  const recordsPage = pathname === "/history" || pathname === "/cost-basis";
  const barRef = useRef<HTMLElement>(null);
  const [sourceSlot, setSourceSlot] = useState<HTMLDivElement | null>(null);
  const { buttonLoading: refreshButtonLoading, progress: refreshProgress } = React.useContext(RefreshButtonLoadingContext);

  return (
    <header ref={barRef} className="t3-topbar" data-testid="desktop-topbar">
      <div className="t3-topbar-left" data-testid="desktop-topbar-left">
        {isProUser && <RealTimeTotalValue quoteColor={quoteColor} currency={currentCurrency} />}
        <div ref={setSourceSlot} className="t3-topbar-source" />
      </div>
      <div className="t3-topbar-right" data-testid="desktop-topbar-right">
        <SyncStatusIndicator overviewFidelity={syncVariant === "overview"} recordsStamp={syncVariant === "records"} />
        <fieldset disabled={refreshDisabled} className={`t3-fidelity-refresh-control${refreshDisabled ? " t3-fidelity-refresh-disabled" : ""}`}><TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <div>
                <RefreshData
                  loading={refreshButtonLoading}
                  overviewFlow={isOverview}
                  liveTotalVisible={isProUser}
                  sourceSlot={sourceSlot}
                  anchorScope={barRef}
                  afterRefresh={(success) => {
                    if (success) {
                      onRefreshSuccess();
                    }
                  }}
                />
              </div>
            </TooltipTrigger>
            <TooltipContent>
              <p>
                {lastRefreshAt
                  ? t("topbar.lastRefreshAt") + lastRefreshAt
                  : t("topbar.neverRefreshBefore")}
              </p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider></fieldset>
        {/* The badge sits beside the link, not inside it, so the link's visible text matches its label. */}
        <span className="t3-topbar-bell">
          <Link to="/goals" aria-label={t("overview.fidelity.alerts")} className="t3-topbar-bell-link">
            <BellIcon aria-hidden="true" />
          </Link>
          {unreadAlerts > 0 && <span aria-hidden="true">{unreadAlerts > 99 ? "99+" : unreadAlerts}</span>}
        </span>
      </div>
      {refreshProgress > 0 && refreshButtonLoading && (
        <div className="t3-topbar-progress pointer-events-none">
          <Progress value={refreshProgress} className="h-1 w-full rounded-none" />
        </div>
      )}
    </header>
  );
}

function RouteLoadingFallback({ hidden }: { hidden: boolean }) {
  const { t } = useTranslation();
  if (hidden) {
    return null;
  }

  return (
    <PageLoadingOverlay
      title={t("loading.route")}
      description={t("loading.routeDesc")}
    />
  );
}

type LayoutProps = {
  hasData: boolean;
  sidebarCollapsed: boolean;
  onSidebarToggle: () => void;
  initializing: boolean;
  loadError: string | null;
  onRetryDataLoad: () => void;
  isProUser: boolean;
  quoteColor: QuoteColor;
  currentCurrency: CurrencyRateDetail;
  availableDates: Date[];
  dateRange: DateRange | undefined;
  onDatePickerValueChange: (
    selectedTimes: number,
    nextDateRange: DateRange | undefined,
  ) => void;
  lastRefreshAt?: string;
  onRefreshSuccess: () => void;
};

function Layout({
  hasData,
  sidebarCollapsed,
  onSidebarToggle,
  initializing,
  loadError,
  onRetryDataLoad,
  isProUser,
  quoteColor,
  currentCurrency,
  availableDates,
  dateRange,
  onDatePickerValueChange,
  lastRefreshAt,
  onRefreshSuccess,
}: LayoutProps) {
  const { t } = useTranslation();
  const location = useLocation();
  const assistantPage = location.pathname === "/assistant" || location.pathname.startsWith("/assistant/");
  const settingsPage = location.pathname.startsWith("/settings");
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const wideViewport = viewportWidth >= 1400;
  useEffect(() => {
    const onResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const recordsPage = location.pathname === "/history" || location.pathname === "/cost-basis";
  // Each route keeps the sync popover flavour it had before the bar was unified.
  const syncVariant = recordsPage ? "records"
    : location.pathname === "/overview" || (wideViewport && (location.pathname === "/comparison" || location.pathname === "/wallets")) ? "overview"
    : "default";
  const sidebarWidth = sidebarCollapsed ? 56 : 216;
  const fidelityPage = location.pathname === "/summary" ? "summary" : location.pathname.startsWith("/coins/") ? "coin" : undefined;
  // Only routes whose content follows the shared range get its controls in their title row.
  const pageControls = location.pathname === "/overview" ? "overview"
    : fidelityPage ?? (location.pathname === "/wallets" && !wideViewport ? "wallets" : undefined);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryRange, setSummaryRange] = useState<TDateRange>();
  const [summaryRangeLabel, setSummaryRangeLabel] = useState("All");
  const [recordsToolsOpen, setRecordsToolsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  useScrollbarGutterVar(mainRef);
  const previousRoute = useRef(location.pathname);
  useEffect(() => {
    if (previousRoute.current === location.pathname) return;
    previousRoute.current = location.pathname;
    const main = mainRef.current;
    if (!main) return;
    main.scrollTop = 0;
    main.focus({ preventScroll: true });
  }, [location.pathname]);
  useEffect(() => {
    const open = () => setRecordsToolsOpen(true);
    const toggle = () => setRecordsToolsOpen((value) => !value);
    window.addEventListener("records-controls-open", open);
    window.addEventListener("records-controls-toggle", toggle);
    return () => {
      window.removeEventListener("records-controls-open", open);
      window.removeEventListener("records-controls-toggle", toggle);
    };
  }, []);

  // One name for the boot phase, for tests and agents; transition table in docs/state-machines/ui.md.
  const bootState = initializing ? "booting" : loadError !== null ? "failed" : hasData ? "ready" : "empty";

  return (
    <div data-boot-state={bootState} className={["t3-desktop-shell", fidelityPage && `t3-fidelity-shell t3-fidelity-${fidelityPage}-shell`,
      location.pathname === "/comparison" && "t3-route-comparison", location.pathname === "/wallets" && "t3-route-wallets",
      location.pathname === "/overview" && !hasData && "t3-route-first-run",
      location.pathname === "/overview" && initializing && "t3-route-overview-loading"].filter(Boolean).join(" ")}>
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggle={onSidebarToggle}
        isProUser={isProUser}
        fidelity={!!fidelityPage}
        recordsToolsOpen={recordsToolsOpen}
        share={{ state: bootState, onOpen: () => setShareOpen(true) }}
      />
      <ShareDialog currency={currentCurrency} quoteColor={quoteColor} open={shareOpen && bootState === "ready"} onOpenChange={setShareOpen} />

      <div
        style={{ marginLeft: sidebarWidth }}
        className={`t3-desktop-column transition-[margin-left] duration-300 ease-in-out ${recordsPage ? "t3-records-fidelity-shell" : ""}`}
      >
        <SummaryFidelityRangeContext.Provider value={{ range: summaryRange, setRange: setSummaryRange,
          label: summaryRangeLabel, setLabel: setSummaryRangeLabel, availableDates }}>
        <SummaryLoadingContext.Provider value={setSummaryLoading}>
        <RefreshStateProvider><TopBar
          isProUser={isProUser}
          syncVariant={syncVariant}
          quoteColor={quoteColor}
          currentCurrency={currentCurrency}
          lastRefreshAt={lastRefreshAt}
          onRefreshSuccess={onRefreshSuccess}
          refreshDisabled={fidelityPage === "summary" && summaryLoading}
        /></RefreshStateProvider>
        {pageControls && actionsSlot && createPortal(<PageControls
          page={pageControls}
          currentCurrency={currentCurrency}
          availableDates={availableDates}
          dateRange={dateRange}
          onDatePickerValueChange={onDatePickerValueChange}
          lastRefreshAt={lastRefreshAt}
          fidelityBusy={fidelityPage === "summary" && summaryLoading}
        />, actionsSlot)}
        {/* The records pages keep their collapsible tray, opened from the sidebar; its Refresh and live total now live in the top bar. */}
        {recordsPage && <div className="t3-records-toolbar" data-open={recordsToolsOpen}>
          <div id="t3-records-toolbar-panel" className="t3-records-toolbar-panel flex h-12 items-center gap-3 px-4">
            <Link to="/settings" className="t3-records-settings-link">{t("nav.settings")}</Link>
          </div>
        </div>}

        {/* Main content */}
        <PageActionsSlotContext.Provider value={setActionsSlot}>
        <main ref={mainRef} id="app-main-content" tabIndex={0} className="mx-auto w-full max-w-[1560px] px-7 py-5">
          <div className="relative min-h-[400px]" aria-busy={initializing}>
            <div className="t3-desktop-loading-legacy">
            {loadError !== null && (
              <div className="flex min-h-[400px] items-center justify-center" role="alert">
                <div className="t3-desktop-error-card">
                  <h1>{t("startup.load.error.title")}</h1>
                  <div className="t3-desktop-error-details">
                    <span>{t("startup.load.error.reason").replace("{reason}", () => loadError)}</span>
                  </div>
                  <div className="t3-desktop-error-actions">
                    <button type="button" onClick={onRetryDataLoad}>{t("startup.load.error.retry")}</button>
                  </div>
                </div>
              </div>
            )}
            {(loadError === null || settingsPage || assistantPage) && (
            <React.Suspense
              fallback={<RouteLoadingFallback hidden={initializing} />}
            >
              <Outlet />
            </React.Suspense>
            )}
            {initializing && (
              <PageLoadingOverlay
                title={t("loading.portfolio")}
                description={t("loading.portfolioDesc")}
              />
            )}
            </div>
            {location.pathname === "/overview" && initializing && viewportWidth >= 1400 && <DesktopOverviewSkeleton />}
          </div>
        </main>
        </PageActionsSlotContext.Provider>
        </SummaryLoadingContext.Provider>
        </SummaryFidelityRangeContext.Provider>
      </div>
    </div>
  );
}

type AppRoutesProps = {
  sidebarCollapsed: boolean;
  onSidebarToggle: () => void;
  initializing: boolean;
  loadError: string | null;
  onRetryDataLoad: () => void;
  isProUser: boolean;
  setIsProUser: React.Dispatch<React.SetStateAction<boolean>>;
  quoteColor: QuoteColor;
  setQuoteColor: React.Dispatch<React.SetStateAction<QuoteColor>>;
  currentCurrency: CurrencyRateDetail;
  availableDates: Date[];
  dateRange: DateRange | undefined;
  tDateRange: { start: Date; end: Date };
  maxDateRange: { start: Date; end: Date };
  hasData: boolean;
  onDatePickerValueChange: (
    selectedTimes: number,
    nextDateRange: DateRange | undefined,
  ) => void;
  lastRefreshAt?: string;
  onDataChanged: () => void;
  handleConfigurationSave: (aliasChanged?: boolean) => void;
};

function AppRoutes({
  sidebarCollapsed,
  onSidebarToggle,
  initializing,
  loadError,
  onRetryDataLoad,
  isProUser,
  setIsProUser,
  quoteColor,
  setQuoteColor,
  currentCurrency,
  availableDates,
  dateRange,
  tDateRange,
  maxDateRange,
  hasData,
  onDatePickerValueChange,
  lastRefreshAt,
  onDataChanged,
  handleConfigurationSave,
}: AppRoutesProps) {
  return (
    <Routes>
      <Route
        path="/"
        element={
          <Layout
            hasData={hasData}
            sidebarCollapsed={sidebarCollapsed}
            onSidebarToggle={onSidebarToggle}
            initializing={initializing}
            loadError={loadError}
            onRetryDataLoad={onRetryDataLoad}
            isProUser={isProUser}
            quoteColor={quoteColor}
            currentCurrency={currentCurrency}
            availableDates={availableDates}
            dateRange={dateRange}
            onDatePickerValueChange={onDatePickerValueChange}
            lastRefreshAt={lastRefreshAt}
            onRefreshSuccess={() => {
              onDataChanged();
              syncRuntime.trigger("refresh");
            }}
          />
        }
      >
        <Route index element={<Navigate to="/overview" />} />
        <Route
          path="overview"
          element={
            <AnimatedPage>
              <PageWrapper dateRange={tDateRange} hasData={hasData} firstRunOverview>
                <Overview
                  currency={currentCurrency}
                  dateRange={tDateRange}
                  quoteColor={quoteColor}
                  allTimeRange={maxDateRange}
                />
              </PageWrapper>
            </AnimatedPage>
          }
        />
        <Route
          path="summary"
          element={
            <AnimatedPage>
              <PageWrapper dateRange={maxDateRange} hasData={hasData}>
                <Summary
                  currency={currentCurrency}
                  dateRange={maxDateRange}
                  quoteColor={quoteColor}
                />
              </PageWrapper>
            </AnimatedPage>
          }
        />
        <Route
          path="wallets"
          element={
            <AnimatedPage>
              <PageWrapper dateRange={tDateRange} hasData={hasData}>
                <WalletAnalysis
                  currency={currentCurrency}
                  dateRange={tDateRange}
                  quoteColor={quoteColor}
                  availableDates={availableDates}
                  onDatePickerValueChange={onDatePickerValueChange}
                />
              </PageWrapper>
            </AnimatedPage>
          }
        />
        <Route
          path="comparison"
          element={
            <AnimatedPage>
              <PageWrapper dateRange={tDateRange} hasData={hasData}>
                <Comparison
                  currency={currentCurrency}
                  quoteColor={quoteColor}
                />
              </PageWrapper>
            </AnimatedPage>
          }
        />
        <Route
          path="rebalance"
          element={
            <AnimatedPage>
              <Rebalance currency={currentCurrency} quoteColor={quoteColor} lastRefreshAt={lastRefreshAt} isProUser={isProUser} />
            </AnimatedPage>
          }
        />
        <Route path="goals" element={<AnimatedPage><GoalsAlerts currency={currentCurrency} isProUser={isProUser} /></AnimatedPage>} />
        <Route path="goals/kinds" element={<AnimatedPage><GoalsKinds currency={currentCurrency} isProUser={isProUser} /></AnimatedPage>} />
        <Route
          path="history"
          element={
            <HistoricalData
              currency={currentCurrency}
              dateRange={tDateRange}
              quoteColor={quoteColor}
              afterDataChanged={onDataChanged}
            />
          }
        />
        <Route
          path="cost-basis"
          element={<CostBasis quoteColor={quoteColor} />}
        />
        <Route
          path="assistant"
          element={
            <AnimatedPage>
              <ChatPage isProUser={isProUser} />
            </AnimatedPage>
          }
        />
        <Route
          path="assistant/:sessionId"
          element={
            <AnimatedPage>
              <ChatPage isProUser={isProUser} />
            </AnimatedPage>
          }
        />
        <Route
          path="settings"
          element={
            <AnimatedPage>
              <Setting />
            </AnimatedPage>
          }
        >
          <Route
            path="configuration"
            element={
              <Configuration onConfigurationSave={handleConfigurationSave} />
            }
          />
          <Route
            path="appearance"
            element={
              <Appearance onQuoteColorChange={(v) => setQuoteColor(v)} />
            }
          />
          <Route
            path="data"
            element={<DataManagement onDataImported={onDataChanged} currency={currentCurrency} />}
          />
          <Route
            path="systemInfo"
            element={
              <SystemInfo
                onProStatusChange={(act: boolean) => {
                  setIsProUser(act);
                }}
              />
            }
          />
          <Route path="assistant" element={<AssistantSettings />} />
          <Route path="sync" element={<SyncSettingsPage />} />
        </Route>
        <Route
          path="coins/:symbol"
          element={
            <AnimatedPage>
              <CoinAnalysis
                currency={currentCurrency}
                dateRange={maxDateRange}
                quoteColor={quoteColor}
                onDataChanged={onDataChanged}
                fidelity
              />
            </AnimatedPage>
          }
        />
        <Route path="*" element={<div>not found</div>} />
      </Route>
    </Routes>
  );
}

const App = () => {
  const { t } = useTranslation();
  const { setNeedResize } = React.useContext(ChartResizeContext);
  // todo: auto update this value, if user active or inactive
  const [isProUser, setIsProUser] = useState(false);
  const [quoteColor, setQuoteColor] = useState<QuoteColor>("green-up-red-down");
  useEffect(() => {
    document.documentElement.dataset.quote = quoteColor === "red-up-green-down" ? "red-up" : "green-up";
  }, [quoteColor]);

  const [availableDates, setAvailableDates] = useState<Date[]>([]);

  const [dateRange, setDateRange] = useState<DateRange | undefined>(undefined);
  const [lastRefreshAt, setLastRefreshAt] = useState<string | undefined>(
    undefined,
  );
  const displayCurrencyState = useDisplayCurrencyState(() => toast({ description: t("currency.quick.failed"), variant: "destructive" }));
  const { displayCurrency: currentCurrency, updatePreferredCurrency: setCurrentCurrency } = displayCurrencyState;

  const [originalQuerySize, setOriginalQuerySize] = useState<number>(0);
  const [hasData, setHasData] = useState(true);
  const [initializing, setInitializing] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const retryLoad = useRef<(() => void) | null>(null);
  const [dataChangedVersion, setDataChangedVersion] = useState(0);
  // Display-only "Combine fiat into USD": read at startup and after every data change, which
  // includes a sync pull that may bring a new settings row.
  useEffect(() => { void reloadGroupFiat(); }, [dataChangedVersion]);
  const [autoBackupStatus, setAutoBackupStatus] = useState<
    "idle" | "running"
  >("idle");
  const lastSyncReport = useRef<object | undefined>(undefined);
  // Single mount guard reused by both boot and background effects.
  const activeRef = useRef(true);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  const sidebarResizeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;

    const loadStartupData = () => Promise.all([
      queryPreferCurrency().then((c) => {
        if (active) {
          setCurrentCurrency(c);
        }
      }),
      getLicenseIfIsPro().then((l) => {
        if (active) {
          setIsProUser(!!l);
        }
      }),
      getQuoteColor().then((c) => {
        if (active) {
          setQuoteColor(c);
        }
      }),
    ]).then(() => loadAllData(active));

    const start = () => {
      if (!active) return;
      let loadSucceeded = false;
      setLoadError(null);
      setInitializing(true);
      void loadStartupData().then(() => {
        if (!active) return;
        void processAlerts().then((alerts) => deliverAlerts(alerts, (alert) => {
          const text = formatAlert(alert, t);
          toast({ title: text.title, description: text.message });
        }, t)).catch(() => {
          console.warn("startup alert evaluation failed");
        });
        loadSucceeded = true;
      })
      .catch((error: unknown) => {
        if (!active) return;
        const reason = error instanceof Error && error.message
          ? sanitizeUntrustedText(error.message).slice(0, 300)
          : t("startup.load.error.unknown");
        setLoadError(reason);
      })
      .finally(() => {
        if (active) {
          setInitializing(false);
          // Defer to the next tick so the boot overlay clears first;
          // auto backup is intentionally off the critical path.
          if (loadSucceeded) window.setTimeout(() => {
            void runAutoBackupInBackground();
          }, 0);
        }
      });
    };
    retryLoad.current = start;
    start();

    return () => {
      active = false;
      retryLoad.current = null;
    };
  }, []);

  useEffect(() => {
    void syncRuntime.initialize();
    const onFocus = () => syncRuntime.trigger("focus");
    const onQuit = () => syncRuntime.stop();
    window.addEventListener("focus", onFocus);
    window.addEventListener("beforeunload", onQuit);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("beforeunload", onQuit);
      syncRuntime.stop();
    };
  }, []);

  useEffect(() => syncRuntime.subscribe(() => {
    const { sync } = syncRuntime.status();
    const report = sync.report;
    if (!report?.pulledFrom?.length || lastSyncReport.current === report) return;
    lastSyncReport.current = report;
    const names = [...new Set(report.pulledFrom ?? [])].map((id) =>
      syncRuntime.getSettings().deviceNames[id] ?? id.slice(0, 8));
    toast({ description: t("sync.pulledToast")
      .replace("{count}", String(report.pulledFrom.length))
      .replace("{device}", names.join(", ")) });
  }), [t]);

  const tDateRange = useMemo(
    () => ({
      start: dateRange?.from ?? parseISO("1970-01-01"),
      end: dateRange?.to ?? parseISO("1970-01-01"),
    }),
    [dateRange],
  );
  useEffect(() => {
    if (dateRange?.from && dateRange.to && isValid(dateRange.from) && isValid(dateRange.to)) {
      setCurrentDateRange(dateRange.from, dateRange.to);
    }
  }, [dateRange]);

  const maxDateRange = useMemo(
    () => ({
      start: availableDates[0] ?? parseISO("1970-01-01"),
      end: availableDates[availableDates.length - 1] ?? parseISO("1970-01-01"),
    }),
    [availableDates],
  );

  function loadConfiguration() {
    void reloadGroupFiat();
    void queryPreferCurrency().then((c) => {
      if (activeRef.current) setCurrentCurrency(c);
    }).catch(() => console.warn("currency settings reload failed"));
    void getLicenseIfIsPro().then((l) => {
      if (activeRef.current) setIsProUser(!!l);
    }).catch(() => console.warn("license settings reload failed"));
    void getQuoteColor().then((c) => {
      if (activeRef.current) setQuoteColor(c);
    }).catch(() => console.warn("quote color settings reload failed"));
  }

  useEffect(() => {
    const applyAssistantAction = () => {
      loadConfiguration();
      try {
        const raw = readAssistantDateRange();
        if (raw === undefined) return;
        const dates = validateActionArgs("set_date_range", raw);
        clearAssistantDateRange();
        setDateRange({ from: parseISO(String(dates.from)), to: parseISO(String(dates.to)) });
      } catch {
        clearAssistantDateRange();
      }
    };
    window.addEventListener(ASSISTANT_APP_ACTION_EVENT, applyAssistantAction);
    return () => window.removeEventListener(ASSISTANT_APP_ACTION_EVENT, applyAssistantAction);
  }, []);

  // Track unmount so the background backup never setState's a torn-down
  // component. activeRef is shared between boot + background effects.
  useEffect(() => {
    return () => {
      activeRef.current = false;
    };
  }, []);

  // Run auto import + auto backup in the background after the initial
  // render. The page-loading overlay has already cleared by the time we
  // get here, so this work no longer blocks "Loading portfolio data".
  //
  // Data-refresh policy: snapshot a fingerprint before import, then
  // compare after. Only refresh page data when the persisted state
  // actually changed — the no-op case (autoBackup returning false,
  // autoImport short-circuiting on already-current backup) must not
  // force a re-render of the user-facing data.
  async function runAutoBackupInBackground() {
    if (!activeRef.current) return;
    setAutoBackupStatus("running");

    try {
      const preFingerprint = await getDataFingerprint();
      const imported = await autoImportHistoricalData();
      if (!activeRef.current) return;

      if (imported) {
        const postFingerprint = await getDataFingerprint();
        if (postFingerprint !== preFingerprint) {
          // Data changed: refresh the page promptly so the user
          // sees the imported data without reloading manually.
          clearAllCache();
          await loadAllData(activeRef.current);
        }
      }
    } catch (e) {
      console.error("auto import failed", redactSecrets(String(e)));
    }

    try {
      // Backup writes to disk only; the in-memory data is unchanged so
      // no page refresh is needed.
      await autoBackupHistoricalData();
    } catch (e) {
      console.error("auto backup failed", redactSecrets(String(e)));
    } finally {
      if (activeRef.current) {
        setAutoBackupStatus("idle");
      }
    }
  }

  async function handleQuerySizeWhenConfigurationChange() {
    const { dr, size } = await getInitialQueryDateRange();
    if (size !== originalQuerySize) {
      setDateRange((prev) => {
        const prevFrom = prev?.from?.getTime() ?? 0;
        const prevTo = prev?.to?.getTime() ?? 0;
        const nextFrom = dr?.from?.getTime() ?? 0;
        const nextTo = dr?.to?.getTime() ?? 0;
        if (prevFrom === nextFrom && prevTo === nextTo) {
          return prev;
        }
        return dr;
      });
      setOriginalQuerySize(size);
    }
  }

  function onDataChanged(action?: "delete" | "undoDeletion") {
    const currentHash = window.location.hash || "";
    const isSettingsRoute = currentHash.startsWith("#/settings");
    // Bump the data-changed version first so any consumer that subscribes
    // through DataChangedContext sees a new value during this same tick,
    // even when the settings route skips loadAllData() below.
    setDataChangedVersion((v) => v + 1);
    clearAllCache();
    if (!isSettingsRoute) {
      void loadAllData(
        true,
        action === "delete" || action === "undoDeletion",
      ).catch(() => {
        console.warn("data reload failed");
      });
    }
    void autoBackupHistoricalData(true).catch(() => {
      console.warn("forced auto backup failed");
    });
  }

  const onDataChangedRef = useRef(onDataChanged);
  onDataChangedRef.current = onDataChanged;

  useEffect(() => {
    const handleSoftRefresh = () => {
      onDataChangedRef.current();
    };
    window.addEventListener(APP_SOFT_REFRESH_EVENT, handleSoftRefresh);
    return () => {
      window.removeEventListener(APP_SOFT_REFRESH_EVENT, handleSoftRefresh);
    };
  }, []);

  function clearAllCache() {
    console.debug("clear all cache");
    invalidateCacheGroups({
      localStorage: [CACHE_GROUP_KEYS.TOTAL_PROFIT_CACHE_GROUP_KEY],
      memory: [CACHE_GROUP_KEYS.REALTIME_ASSET_VALUES_CACHE_GROUP_KEY],
    });
  }

  function onDatePickerValueChange(
    _selectedTimes: number,
    nextDateRange: DateRange | undefined,
  ) {
    clearAssistantDateRange();
    setDateRange((prev) => {
      const prevFrom = prev?.from?.getTime() ?? 0;
      const prevTo = prev?.to?.getTime() ?? 0;
      const nextFrom = nextDateRange?.from?.getTime() ?? 0;
      const nextTo = nextDateRange?.to?.getTime() ?? 0;
      if (prevFrom === nextFrom && prevTo === nextTo) {
        return prev;
      }
      return nextDateRange;
    });
  }

  function loadAllData(active = true, preserveDateRange = false) {
    return Promise.all([
      queryLastRefreshAt(),
      getAvailableDates(),
      getInitialQueryDateRange(),
    ]).then(([lra, days, queryInfo]) => {
      if (!active) {
        return;
      }
      setLastRefreshAt((prev) => (prev === lra ? prev : lra));
      setHasData((prev) => {
        const nextHasData = !!lra;
        return prev === nextHasData ? prev : nextHasData;
      });
      setAvailableDates((prev) => (isSameDateList(prev, days) ? prev : days));

      const { dr, size } = queryInfo;
      if (!preserveDateRange) {
        let assistantDates: DateRange | undefined;
        try {
          const stored = readAssistantDateRange();
          if (stored !== undefined) {
            const dates = validateActionArgs("set_date_range", stored);
            assistantDates = { from: parseISO(String(dates.from)), to: parseISO(String(dates.to)) };
            clearAssistantDateRange();
          }
        } catch {
          clearAssistantDateRange();
        }
        setDateRange((prev) => {
          if (assistantDates) return assistantDates;
          const prevFrom = prev?.from?.getTime() ?? 0;
          const prevTo = prev?.to?.getTime() ?? 0;
          const nextFrom = dr?.from?.getTime() ?? 0;
          const nextTo = dr?.to?.getTime() ?? 0;
          if (prevFrom === nextFrom && prevTo === nextTo) {
            return prev;
          }
          return dr;
        });
      }
      setOriginalQuerySize((prev) => (prev === size ? prev : size));
    });
  }

  function isSameDateList(prev: Date[], next: Date[]) {
    if (prev.length !== next.length) {
      return false;
    }
    for (let i = 0; i < prev.length; i++) {
      if (prev[i]?.getTime() !== next[i]?.getTime()) {
        return false;
      }
    }
    return true;
  }

  const handleConfigurationSave = useCallback((aliasChanged?: boolean) => {
    handleQuerySizeWhenConfigurationChange();
    loadConfiguration();
    if (aliasChanged) setDataChangedVersion((version) => version + 1);
  }, [originalQuerySize]);

  const handleSidebarToggle = useCallback(() => {
    setSidebarCollapsed((prev) => !prev);

    if (sidebarResizeTimerRef.current) {
      window.clearTimeout(sidebarResizeTimerRef.current);
    }
    // Trigger resize after sidebar width transition ends.
    sidebarResizeTimerRef.current = window.setTimeout(() => {
      setNeedResize((prev) => prev + 1);
    }, 320);
  }, [setNeedResize]);

  useEffect(() => {
    return () => {
      if (sidebarResizeTimerRef.current) {
        window.clearTimeout(sidebarResizeTimerRef.current);
      }
    };
  }, []);

  return (
    <div className="t3-desktop-app">
      <AutoBackupIndicator status={autoBackupStatus} />
      <DataChangedContext.Provider value={dataChangedVersion}>
        <LatestSourceNamesProvider ready={!initializing && loadError === null}>
        <HashRouter>
          <DisplayCurrencyContext.Provider value={displayCurrencyState}>
          <FirstRunOnboarding variant="desktop" ready={!initializing && loadError === null} />
          <DesktopErrorBoundary><AppRoutes
          sidebarCollapsed={sidebarCollapsed}
          onSidebarToggle={handleSidebarToggle}
          initializing={initializing}
          loadError={loadError}
          onRetryDataLoad={() => retryLoad.current?.()}
          isProUser={isProUser}
          setIsProUser={setIsProUser}
          quoteColor={quoteColor}
          setQuoteColor={setQuoteColor}
          currentCurrency={currentCurrency}
          availableDates={availableDates}
          dateRange={dateRange}
          tDateRange={tDateRange}
          maxDateRange={maxDateRange}
          hasData={hasData}
          onDatePickerValueChange={onDatePickerValueChange}
          lastRefreshAt={lastRefreshAt}
          onDataChanged={onDataChanged}
          handleConfigurationSave={handleConfigurationSave}
        /></DesktopErrorBoundary>
          </DisplayCurrencyContext.Provider>
        </HashRouter>
        </LatestSourceNamesProvider>
      </DataChangedContext.Provider>
    </div>
  );
};

export default App;
