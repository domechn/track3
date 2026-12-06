import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "@/mobile/i18n";
import {
  ALERTS_CHANGED_EVENT, acknowledgeAlert, acknowledgeAllAlerts, clearAlertHistory,
  countUnreadAlerts, deleteAlertRule, listAlertHistory, listAlertRules, loadAlertEvaluationData,
  measureRule, saveAlertRule, setAlertRuleEnabled,
  type AlertComparator, type AlertHistory, type AlertKind, type AlertPrices,
  type AlertRule, type AlertSnapshot, type AlertWindow,
} from "@/middlelayers/alerts";
import { enableSystemNotifications, systemNotificationsEnabled } from "@/middlelayers/alert-notifications";
import { formatAlert } from "@/middlelayers/alert-notifications";
import type { RebalanceProfile } from "@/middlelayers/rebalance";
import type { AssetType } from "@/middlelayers/datafetch/types";
import { alertRuleFromDraft, alertDraftFromRule, needsAsset, needsWindow, type AlertDraft } from "@/middlelayers/ui-state/alert-draft";
import { useDataChangedVersion } from "@/contexts/data-changed";
import { Button } from "@/components/ui/button";
import { formatPhoneMoney } from "@/mobile/currency";
import AISetupCard from "@/mobile/components/common/ai-setup-card";
import { FinanceChartSkeleton, GoalChart } from "@/mobile/components/finance-charts";
import { alertSentence, goalEtaDays } from "@/components/finance-visuals";
import { queryPNLChartValue } from "@/middlelayers/charts-timeseries";
import { BarChartIcon, ClockIcon, DashboardIcon, MagicWandIcon, MixIcon, PieChartIcon } from "@radix-ui/react-icons";
import ConfirmDeleteDialog from "@/mobile/components/common/confirm-delete-dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/mobile/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/mobile/components/ui/switch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from "@/mobile/components/ui/alert-dialog";
import { isIOS } from "@/utils/platform";
import { ModalPage } from "@/mobile/components/mobile/overlays";
import GoalsFidelity from "@/mobile/components/goals-fidelity";
import { usePhoneWidth } from "@/mobile/components/mobile/size-class";
import { BellIcon, CheckIcon, TargetIcon } from "@radix-ui/react-icons";
import { alertTemplateDraft, alertTemplates } from "@/components/goals-alert-templates";
import EmptyState from "@/components/empty-state";
import { AttributionPager, useAttributionPage } from "@/components/attribution-pager";

const emptyDraft: AlertDraft = {
  id: 0, kind: "total_value_target", assetType: "crypto", symbol: "",
  comparator: "gte", threshold: "", window: "24h", cooldownMinutes: "60",
};
const templates: AlertKind[] = ["total_value_target", "asset_value_target", "asset_price_target", "asset_price_move", "allocation_deviation", "period_pnl", "portfolio_value_change"];
const ruleIcons = {
  total_value_target: DashboardIcon,
  asset_value_target: PieChartIcon,
  asset_price_target: MagicWandIcon,
  asset_price_move: BarChartIcon,
  allocation_deviation: MixIcon,
  period_pnl: ClockIcon,
  portfolio_value_change: ClockIcon,
};
const historySeverity = (kind: AlertKind) =>
  kind === "period_pnl" || kind === "portfolio_value_change" ? "high" : kind === "allocation_deviation" || kind === "asset_price_move" ? "medium" : "low";

export default function GoalsAlerts() {
  const { t, locale } = useTranslation();
  const phoneWidth = usePhoneWidth();
  const dataChangedVersion = useDataChangedVersion();
  const [draft, setDraft] = useState<AlertDraft>(emptyDraft);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [history, setHistory] = useState<AlertHistory[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [snapshots, setSnapshots] = useState<AlertSnapshot[]>([]);
  const [portfolioValues, setPortfolioValues] = useState<Array<{ date: string; value: number }>>([]);
  const [prices, setPrices] = useState<AlertPrices>({});
  const [targets, setTargets] = useState<RebalanceProfile>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [validationField, setValidationField] = useState<"threshold" | "cooldown" | "symbol" | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(!isIOS());
  const manualInitialized = useRef(false);
  const savingRef = useRef(false);
  const rulePaging = useAttributionPage(rules, rules.map((rule) => rule.id).join(","), 20);
  const historyPaging = useAttributionPage(history, history.map((alert) => alert.id).join(","), 20);

  async function reload() {
    try {
      const [nextRules, nextHistory, nextUnreadCount] = await Promise.all([listAlertRules(), listAlertHistory(), countUnreadAlerts()]);
      const pnlWindows = nextRules.filter((rule) => rule.enabled && rule.kind === "period_pnl" && rule.window)
        .map((rule) => rule.window as AlertWindow);
      const evaluation = await loadAlertEvaluationData(undefined, undefined, new Date(), pnlWindows);
      const series = await queryPNLChartValue(
        { start: new Date(0), end: new Date() }, 80, evaluation.excludedSymbols,
      ).catch(() => []);
      setRules(nextRules);
      if (!manualInitialized.current) {
        if (!isIOS()) setManualOpen(nextRules.length === 0);
        manualInitialized.current = true;
      }
      setHistory(nextHistory);
      setUnreadCount(nextUnreadCount);
      setSnapshots(evaluation.snapshots);
      setPortfolioValues(series.map((point) => ({ date: new Date(point.timestamp).toISOString().slice(0, 10), value: point.totalValue })));
      setPrices(evaluation.prices);
      setTargets(evaluation.targets);
      setError("");
    } catch {
      setError(t("goals.loadError"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reload();
    const onChanged = () => { void reload(); };
    window.addEventListener(ALERTS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(ALERTS_CHANGED_EVENT, onChanged);
  }, [dataChangedVersion]);

  useEffect(() => {
    void systemNotificationsEnabled().then(setNotificationsEnabled);
  }, []);

  function toRule(): AlertRule {
    // The draft has no enabled field: an edit keeps the rule's switch as it is.
    return { ...alertRuleFromDraft(draft), enabled: rules.find((rule) => rule.id === draft.id)?.enabled ?? true };
  }

  async function save() {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      await saveAlertRule(toRule());
      setDraft(emptyDraft);
      setValidationField(null);
      setStatus(t("goals.saved"));
      await reload();
      if (isIOS()) setManualOpen(false);
    } catch (cause) {
      setValidationField(cause instanceof Error
        ? cause.message === "Invalid threshold" ? "threshold"
          : cause.message === "Invalid cooldown" ? "cooldown"
            : cause.message === "Invalid asset" ? "symbol" : null : null);
      setStatus(cause instanceof Error && cause.message.startsWith("Invalid")
        ? t("goals.validation") : t("goals.saveError"));
    } finally {
      savingRef.current = false;
    }
  }

  function edit(rule: AlertRule) {
    setDraft(alertDraftFromRule(rule));
    setStatus("");
    setManualOpen(true);
    if (!isIOS()) document.getElementById("goal-rule-editor")?.scrollIntoView?.({ behavior: "smooth" });
  }

  async function mutate(action: () => Promise<unknown>) {
    try {
      await action();
      await reload();
      setStatus("");
    } catch {
      setStatus(t("goals.saveError"));
    }
  }

  if (isIOS() && phoneWidth) return <>
    <GoalsFidelity
    rules={rules} history={history} unreadCount={unreadCount} snapshots={snapshots}
    prices={prices} targets={targets} loading={loading} error={error} status={status}
    draft={draft} editorOpen={manualOpen} onDraft={setDraft}
    onOpenEditor={(rule, templateDraft) => { if (rule) edit(rule); else { setDraft(templateDraft ?? emptyDraft); setStatus(""); setManualOpen(true); } }}
    onCloseEditor={() => { setManualOpen(false); setValidationField(null); setStatus(""); }}
    onSave={save}
    onToggle={(rule, enabled) => void mutate(() => setAlertRuleEnabled(rule.id, enabled))}
    onDelete={(rule) => void mutate(() => deleteAlertRule(rule.id))}
    onAck={(alert) => void mutate(() => acknowledgeAlert(alert.id))}
    onAckAll={() => void mutate(acknowledgeAllAlerts)}
    onClear={() => void mutate(clearAlertHistory)}
    onAdvanced={() => setAdvancedOpen(true)} />
    {advancedOpen && <ModalPage title={t("fidelity.goals.advanced")} onDismiss={() => setAdvancedOpen(false)}>
      <div className="pf-advanced">
        <button className="pf-advanced-back" onClick={() => setAdvancedOpen(false)}>{t("common.back")}</button>
        <h1>{t("fidelity.goals.advanced")}</h1>
        <Card className="t3-goals-notifications">
          <CardHeader className="pb-3"><CardTitle className="text-base">{t("goals.notifications")}</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-2xl text-sm text-muted-foreground">{t("goals.notificationExplanation")}</p>
            {notificationsEnabled ? <span className="t3-goals-notification-status"><CheckIcon aria-hidden />{t("goals.notificationEnabled")}</span> : <Button variant="outline" onClick={async () => {
              const allowed = await enableSystemNotifications();
              setNotificationsEnabled(allowed);
              setStatus(t(allowed ? "goals.notificationEnabled" : "goals.notificationFallback"));
            }}>{t("goals.enableNotifications")}</Button>}
            {status && <p role="status">{status}</p>}
          </CardContent>
        </Card>
        <AISetupCard page="goals"
          summary={rules.length ? rules.map((rule) => `${rule.id}: ${rule.kind} ${rule.symbol ?? ""} ${rule.comparator} ${rule.threshold} ${rule.window ?? ""} ${rule.enabled ? "enabled" : "disabled"}`).join("; ") : "No alert rules"}
          suggestions={["goals.ai.drop", "goals.ai.btc", "goals.ai.deviation"].map((key) => t(key))} />
        {loading ? <FinanceChartSkeleton /> : <GoalChart rules={rules} snapshots={snapshots} portfolioValues={portfolioValues} />}
      </div>
    </ModalPage>}
  </>;

  const editor = <Card id="goal-rule-editor" className="border-0 shadow-none">
    <CardHeader className="ios-d3-goal-editor-heading pb-3"><CardTitle className="text-base">{t(draft.id ? "goals.editRule" : "goals.newRule")}</CardTitle></CardHeader>
    <CardContent className="ios-d3-goal-editor-content space-y-4">
      {!isIOS() && <div className="flex flex-wrap gap-2" aria-label={t("goals.templates")}>
        {templates.map((kind) => (
          <Button key={kind} size="sm" variant={draft.kind === kind ? "default" : "outline"}
            onClick={() => setDraft({ ...emptyDraft, kind })}>{t(`goals.kind.${kind}`)}</Button>
        ))}
      </div>}
      <p className="text-xs text-muted-foreground">{t("goals.units")}</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="space-y-1 text-sm">
          <span>{t("goals.kind")}</span>
          <Select value={draft.kind} onValueChange={(value) => setDraft({ ...draft, kind: value as AlertKind })}><SelectTrigger aria-label={t("goals.kind")} className="h-10 w-full rounded-md border bg-background px-3"><SelectValue /></SelectTrigger><SelectContent>
            {templates.map((kind) => <SelectItem key={kind} value={kind}>{t(`goals.kind.${kind}`)}</SelectItem>)}
          </SelectContent></Select>
        </label>
        {needsAsset(draft.kind) && <>
          <label className="space-y-1 text-sm">
            <span>{t("goals.assetType")}</span>
            <Select value={draft.assetType} onValueChange={(value) => setDraft({ ...draft, assetType: value as AssetType })}><SelectTrigger aria-label={t("goals.assetType")} className="h-10 w-full rounded-md border bg-background px-3"><SelectValue /></SelectTrigger><SelectContent>
              <SelectItem value="crypto">{t("rebalance.crypto")}</SelectItem><SelectItem value="stock">{t("rebalance.stock")}</SelectItem>
            </SelectContent></Select>
          </label>
          <label className="space-y-1 text-sm">
            <span>{t("goals.symbol")}</span>
            <Input value={draft.symbol} aria-invalid={validationField === "symbol"}
              aria-describedby={validationField === "symbol" ? "goal-rule-status" : undefined}
              onChange={(e) => { setValidationField(null); setDraft({ ...draft, symbol: e.target.value }); }} />
          </label>
        </>}
        <label className="space-y-1 text-sm">
          <span>{t("goals.comparator")}</span>
          <Select value={draft.comparator} onValueChange={(value) => setDraft({ ...draft, comparator: value as AlertComparator })}><SelectTrigger aria-label={t("goals.comparator")} className="h-10 w-full rounded-md border bg-background px-3"><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value="gte">{t("goals.atLeast")}</SelectItem><SelectItem value="lte">{t("goals.atMost")}</SelectItem>
          </SelectContent></Select>
        </label>
        <label className="space-y-1 text-sm">
          <span>{t("goals.threshold")}</span>
          <Input type="number" min={needsWindow(draft.kind) ? undefined : "0"} step="any" value={draft.threshold}
            placeholder={t("goals.threshold")}
            aria-invalid={validationField === "threshold"}
            aria-describedby={validationField === "threshold" ? "goal-rule-status" : undefined}
            onChange={(e) => { setValidationField(null); setDraft({ ...draft, threshold: e.target.value }); }} />
        </label>
        {needsWindow(draft.kind) && <label className="space-y-1 text-sm">
          <span>{t("goals.window")}</span>
          <Select value={draft.window} onValueChange={(value) => setDraft({ ...draft, window: value as AlertWindow })}><SelectTrigger aria-label={t("goals.window")} className="h-10 w-full rounded-md border bg-background px-3"><SelectValue /></SelectTrigger><SelectContent>
            <SelectItem value="24h">24h</SelectItem><SelectItem value="7d">7d</SelectItem><SelectItem value="30d">30d</SelectItem>
          </SelectContent></Select>
        </label>}
        <label className="space-y-1 text-sm">
          <span>{t("goals.cooldown")}</span>
          <Input type="number" min="0" step="1" value={draft.cooldownMinutes}
            aria-invalid={validationField === "cooldown"}
            aria-describedby={validationField === "cooldown" ? "goal-rule-status" : undefined}
            onChange={(e) => { setValidationField(null); setDraft({ ...draft, cooldownMinutes: e.target.value }); }} />
        </label>
      </div>
      {!isIOS() && <div className="ios-d3-goal-editor-actions flex gap-2">
        <Button onClick={() => void save()}>{t("goals.saveRule")}</Button>
        {draft.id > 0 && <Button variant="outline" onClick={() => { setDraft(emptyDraft); setManualOpen(false); }}>{t("common.cancel")}</Button>}
      </div>}
      {validationField && status && <p id="goal-rule-status" role="alert" className="text-sm text-destructive">{status}</p>}
      {!validationField && status && <p role="status" className="text-sm">{status}</p>}
    </CardContent>
  </Card>;

  return (
    <div className="t3-manage-goals ios-d3-goals mx-auto gap-4 pb-8">
      {isIOS() && document.getElementById("app-top-bar") && createPortal(
        <span className="ios-d3-pushed-title">{t("goals.title")}</span>, document.getElementById("app-top-bar")!)}
      <div className="t3-goals-heading ios-d3-goals-heading flex items-start justify-between gap-2">
        <div>
          <h1 className={isIOS() ? "ios-large-title" : "text-2xl font-semibold"}>{t("goals.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("goals.subtitle")}</p>
        </div>
        {isIOS() && <Button type="button" variant="ghost" className="ios-d3-goals-add" aria-label={t("goals.mobile.add")} onClick={() => setManualOpen(true)}><span aria-hidden="true">+</span></Button>}
      </div>
      <div className="t3-goals-summary" data-testid="goals-summary">
        <div><span>{t("goals.summary.active")}</span><strong>{rules.filter((rule) => rule.enabled).length} / {rules.length}</strong></div>
        <div><span>{t("goals.summary.unread")}</span><strong>{unreadCount}</strong></div>
        <div><span>{t("goals.summary.recentTriggered")}</span><strong>{history.length}</strong></div>
        <div><span>{t("goals.summary.lastCheck")}</span><strong>{snapshots[0] ? new Intl.DateTimeFormat(locale === "zh" ? "zh-CN" : "en-US", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(snapshots[0].at)) : "—"}</strong></div>
      </div>
      <AISetupCard page="goals"
        summary={rules.length ? rules.map((rule) => `${rule.id}: ${rule.kind} ${rule.symbol ?? ""} ${rule.comparator} ${rule.threshold} ${rule.window ?? ""} ${rule.enabled ? "enabled" : "disabled"}`).join("; ") : "No alert rules"}
        suggestions={["goals.ai.drop", "goals.ai.btc", "goals.ai.deviation"].map((key) => t(key))} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Card className="t3-goals-notifications">
        <CardHeader className="pb-3"><CardTitle className="text-base">{t("goals.notifications")}</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-2xl text-sm text-muted-foreground">{t("goals.notificationExplanation")}</p>
          {notificationsEnabled ? <span className="t3-goals-notification-status"><CheckIcon aria-hidden />{t("goals.notificationEnabled")}</span> : <Button variant="outline" onClick={async () => {
            const allowed = await enableSystemNotifications();
            setNotificationsEnabled(allowed);
            setStatus(t(allowed ? "goals.notificationEnabled" : "goals.notificationFallback"));
          }}>{t("goals.enableNotifications")}</Button>}
        </CardContent>
      </Card>
      {isIOS() ? <>
        {manualOpen && <ModalPage title={t("goals.mobile.add")} onDismiss={() => setManualOpen(false)}>
          <div className="ios-d3-goal-editor">
          <div className="ios-d3-goal-editor-nav"><Button type="button" variant="ghost" className="min-h-11" onClick={() => setManualOpen(false)}>{t("common.cancel")}</Button><h2>{t(draft.id ? "goals.editRule" : "goals.newRule")}</h2><Button type="button" variant="ghost" className="ios-d3-goal-nav-save min-h-11" onClick={() => void save()}>{t("goals.saveRule")}</Button></div>
          {editor}
          </div>
        </ModalPage>}
      </> : <details
        open={manualOpen}
        onToggle={(event) => setManualOpen(event.currentTarget.open)}
        className="t3-goals-editor rounded-lg border bg-card">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 py-2 text-sm font-medium">{t("aiSetup.manual")}</summary>
        {editor}
      </details>}
      <div className="t3-goals-chart">{loading ? <FinanceChartSkeleton /> : <GoalChart rules={rules} snapshots={snapshots} portfolioValues={portfolioValues} />}</div>
      <Card className="t3-goals-rules ios-d3-rules-card">
        <CardHeader className="pb-3"><CardTitle className="text-base">{t("goals.rules")}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {loading ? <p className="text-sm text-muted-foreground">{t("goals.loading")}</p>
            : rules.length === 0 ? <EmptyState icon={TargetIcon} title={<><span aria-hidden="true" className="t3-empty-state-kicker">{t("goals.empty")}</span>{t("goals.empty.title")}</>} hint={t("goals.empty.hint")} className="t3-goals-empty">
              <Button onClick={() => { setDraft(emptyDraft); setManualOpen(true); }}>{t("goals.newRule")}</Button>
              <div className="t3-empty-state-chips">{alertTemplates.map((template) => <Button key={template} variant="outline" size="sm"
                onClick={() => { setDraft(alertTemplateDraft(template, snapshots[0])); setManualOpen(true); }}>{t(`goals.template.${template}`)}</Button>)}</div>
            </EmptyState>
              : rulePaging.rows.map((rule) => {
                 const RuleIcon = ruleIcons[rule.kind] ?? ClockIcon;
                const measurement = measureRule(rule, snapshots, prices, targets);
                const isGoal = rule.kind === "total_value_target" || rule.kind === "asset_value_target";
                const progress = isGoal && measurement.value !== undefined
                  ? Math.max(0, Math.min(100, rule.comparator === "gte"
                    ? rule.threshold > 0 ? measurement.value / rule.threshold * 100 : 100
                    : measurement.value <= rule.threshold ? 100 : rule.threshold / measurement.value * 100)) : 0;
                const eta = rule.kind === "total_value_target" && rule.comparator === "gte"
                  ? goalEtaDays(portfolioValues, rule.threshold) : null;
                return <div key={rule.id} className="ios-d3-goal-rule rounded-md p-3 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-2">
                      <RuleIcon aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <div>
                      <div className="font-medium text-sm">{alertSentence(rule, t)}</div>
                      <div className="text-xs text-muted-foreground">
                        {measurement.status === "data-stale" ? t("goals.dataStale") :
                          measurement.status === "unavailable" ? t("goals.unavailable") :
                            `${t("goals.current")}${isIOS() ? "" : ":"} ${measurement.value === undefined ? "—" : isIOS() ? formatPhoneMoney(measurement.value, "$") : measurement.value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                      </div>
                      </div>
                    </div>
                    <div className="ios-d3-goal-rule-actions flex items-center gap-2">
                      {!isIOS() && <span className={`rounded-full px-2 py-0.5 text-[11px] ${rule.enabled ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>
                        {t(rule.enabled ? "goals.enabled" : "finance.paused")}
                      </span>}
                      <label className="flex items-center gap-1 text-xs">
                        <Switch checked={rule.enabled} aria-label={t("goals.enableRule").replace("{kind}", t(`goals.kind.${rule.kind}`))}
                          onCheckedChange={(checked) => void mutate(() => setAlertRuleEnabled(rule.id, checked))} />
                        {t(isIOS() && !rule.enabled ? "finance.paused" : "goals.enabled")}
                      </label>
                      <Button size="sm" variant="ghost" onClick={() => edit(rule)}>{t("goals.edit")}</Button>
                      <ConfirmDeleteDialog
                        trigger={<Button size="sm" variant="ghost" className="text-destructive">{t("common.delete")}</Button>}
                        title={t("common.delete")}
                        description={t("goals.deleteConfirm")}
                        cancelLabel={t("common.cancel")}
                        actions={[{ label: t("common.delete"), onClick: () => void mutate(() => deleteAlertRule(rule.id)) }]}
                      />
                    </div>
                  </div>
                  {isGoal && measurement.status === "ready" && <div className="flex items-center gap-3">
                    <div role="img" aria-label={t("goals.progress").replace("{kind}", t(`goals.kind.${rule.kind}`)) + `: ${progress.toFixed(0)}%`}
                      className="grid h-11 w-11 shrink-0 place-items-center rounded-md bg-muted">
                      <span className="text-xs font-semibold">{progress.toFixed(0)}%</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <Progress value={progress} aria-label={t("goals.progress").replace("{kind}", t(`goals.kind.${rule.kind}`))} />
                      <p className="pt-1 text-xs text-muted-foreground">{isIOS()
                        ? `${formatPhoneMoney(measurement.value ?? 0, "$")} / ${formatPhoneMoney(rule.threshold, "$")}`
                        : `${measurement.value?.toLocaleString()} / ${rule.threshold.toLocaleString()} USD`} · {eta === null
                        ? t("finance.etaUnavailable")
                        : eta === 0 ? t("finance.goalReached")
                          : t("finance.etaDays").replace("{days}", String(eta))}</p>
                    </div>
                  </div>}
                </div>;
              })}
          <AttributionPager count={rules.length} {...rulePaging} t={t} ariaLabel={t("goals.rules")} />
        </CardContent>
      </Card>
      <Card className="t3-goals-history">
        <CardHeader className="pb-3"><CardTitle className="text-base">{t("goals.history")}</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!history.some((alert) => !alert.acknowledgedAt)}
              onClick={() => void mutate(acknowledgeAllAlerts)}>{t("goals.ackAll")}</Button>
            <AlertDialog>
              <AlertDialogTrigger asChild><Button size="sm" variant="outline" disabled={!history.length}>{t("goals.clearHistory")}</Button></AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("goals.clearHistory")}</AlertDialogTitle>
                  <AlertDialogDescription>{t("goals.clearConfirm")}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                  <AlertDialogAction onClick={() => void mutate(clearAlertHistory)}>{t("goals.clearHistory")}</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
          {!loading && !history.length && <EmptyState icon={BellIcon} title={t("goals.noHistory")} hint={t("goals.history.empty.hint")} />}
          <ol className="space-y-2">
            {historyPaging.rows.map((alert) => {
              const severity = historySeverity(alert.kind);
              const HistoryIcon = ruleIcons[alert.kind] ?? ClockIcon;
              return <li key={alert.id} data-severity={severity} className={`flex flex-wrap items-center justify-between gap-2 rounded-md border border-l-4 p-3 ${
                severity === "high" ? "border-l-rose-500" : severity === "medium" ? "border-l-amber-500" : "border-l-primary/50"
              }`}>
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-sm font-medium"><HistoryIcon aria-hidden className={`h-3.5 w-3.5 ${
                  severity === "high" ? "text-rose-500" : severity === "medium" ? "text-amber-500" : "text-primary"
                }`} />{formatAlert(alert, t).title}</p>
                <p className="break-words text-xs text-muted-foreground">{formatAlert(alert, t).message}</p>
                <time className="text-xs text-muted-foreground" dateTime={alert.triggeredAt}>{new Date(alert.triggeredAt).toLocaleString()}</time>
              </div>
              {!alert.acknowledgedAt && <Button size="sm" variant="outline" onClick={() => void mutate(() => acknowledgeAlert(alert.id))}>{t("goals.ack")}</Button>}
            </li>;
            })}
          </ol>
          <AttributionPager count={history.length} {...historyPaging} t={t} ariaLabel={t("goals.history")} />
        </CardContent>
      </Card>
    </div>
  );
}
