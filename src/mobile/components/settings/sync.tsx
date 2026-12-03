import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/mobile/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/mobile/components/ui/switch";
import { useToast } from "@/mobile/components/ui/use-toast";
import ConfirmDeleteDialog from "@/mobile/components/common/confirm-delete-dialog";
import { ConfigConflictChoices } from "@/components/sync-conflict-choices";
import { isIOS } from "@/utils/platform";
import { SyncActionButton } from "@/components/settings/sync-action-button";
import { SyncBiometricSetting, SyncBiometricUnlock } from "@/components/settings/sync-biometric";
import { SyncRecoveryUnlock } from "@/components/settings/sync-recovery";
import { SyncStatusCard, syncSkippedCount, syncSkippedLabel } from "@/components/settings/sync-status-card";
import { useSyncFeedback, waitForSyncResult } from "@/components/settings/use-sync-feedback";
import { useTranslation } from "@/mobile/i18n";
import { syncRuntime } from "@/middlelayers/sync/runtime";
import { syncBadge } from "@/middlelayers/ui-state/sync-badge";
import { syncCategories as categories, syncFields as fields, invalidConfigurationFields, syncFormWithField, syncFormWithCategory, syncFormWithPathStyle, type SyncField as Field } from "@/middlelayers/ui-state/config-form";
import {
  validateSyncSettings, type SyncConnectionResult, type SyncSettings,
} from "@/middlelayers/sync/settings";

export default function SyncSettingsPage() {
  const { t, locale } = useTranslation();
  const { toast } = useToast();
  const { busy, statusMessage, clearStatus, error, success, result, run } = useSyncFeedback(t, toast);
  const status = useSyncExternalStore(syncRuntime.subscribe, syncRuntime.status);
  const [form, setForm] = useState<SyncSettings>(() => syncRuntime.getSettings());
  const awaitingSettings = useRef(status.mode === "loading");
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [forgetText, setForgetText] = useState("");
  const [forgetOpen, setForgetOpen] = useState(false);
  const [configurationInvalid, setConfigurationInvalid] = useState<Set<Field>>(() => new Set());
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [unsavedCategories, setUnsavedCategories] = useState(false);
  const [unsavedPathStyle, setUnsavedPathStyle] = useState(false);
  const [devices, setDevices] = useState<Awaited<ReturnType<typeof syncRuntime.devices>>>([]);
  const [configConflicts, setConfigConflicts] = useState<Array<{ id: string }>>([]);

  useEffect(() => {
    if (awaitingSettings.current && status.mode !== "loading") {
      setForm(syncRuntime.getSettings());
      awaitingSettings.current = false;
    }
  }, [status.mode]);

  useEffect(() => {
    if (status.mode !== "ready" && status.mode !== "locked") {
      setDevices([]);
      setConfigConflicts([]);
      return;
    }
    let active = true;
    void Promise.all([
      syncRuntime.devices().catch(() => []),
      status.mode === "ready" ? syncRuntime.configConflicts().catch(() => []) : Promise.resolve([]),
    ]).then(([nextDevices, nextConflicts]) => {
      if (!active) return;
      setDevices(nextDevices);
      setConfigConflicts(nextConflicts);
    });
    return () => { active = false; };
  }, [status.mode, status.sync.report]);

  useEffect(() => {
    if (status.mode === "unreadable") error(t("sync.unreadable"));
  }, [status.mode]);

  useEffect(() => {
    if (!busy) return;
    const frame = requestAnimationFrame(() => {
      if (window.innerWidth > 700 && window.innerWidth < 1100) {
        document.getElementById("app-main-content")?.scrollTo(0, 0);
        return;
      }
      const button = document.querySelector(".sync-settings-page button[aria-busy=true]");
      const toast = document.querySelector(".ios-d3-toast-viewport .sync-toast");
      const tab = document.querySelector(".mobile-tab-bar");
      if (!button || !toast || !tab) return;
      const bounds = button.getBoundingClientRect();
      if (bounds.top < toast.getBoundingClientRect().bottom + 8 ||
          bounds.bottom > tab.getBoundingClientRect().top) {
        button.scrollIntoView({ block: "center" });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [busy]);

  async function resolveConfigConflict(id: string, choice: "local" | "remote") {
    await run(`conflict-${id}-${choice}`, async () => {
      await syncRuntime.resolveConfigConflict(id, choice);
      setConfigConflicts(await syncRuntime.configConflicts());
      success(t("sync.configConflict.resolved"), false, "sync.toast.resolved");
    }, "sync.configConflict.failed");
  }

  function updateField(name: typeof fields[number], value: string) {
    setForm((current) => syncFormWithField(current, name, value));
    setConfigurationInvalid(new Set());
    setConnectionFailed(false);
    clearStatus();
  }

  function showResult(outcome: SyncConnectionResult, successText: string, titleKey: string) {
    setConfigurationInvalid(outcome === "configuration" ? invalidConfigurationFields(form) : new Set());
    setConnectionFailed(outcome !== "ok");
    result(outcome, successText, true, titleKey);
  }

  function showConfigurationError(titleKey?: string) {
    setConfigurationInvalid(invalidConfigurationFields(form));
    setConnectionFailed(true);
    error(t("sync.connection.configuration"), titleKey);
  }

  async function testConnection() {
    if (validateSyncSettings(form)) { showConfigurationError("sync.toast.connectionFailed"); return; }
    await run("test", async () => {
      showResult(await syncRuntime.test(form, passphrase), t("sync.connection.ok"), "sync.toast.connectionOk");
    });
  }

  async function enable() {
    if (validateSyncSettings(form)) { showConfigurationError(); return; }
    if (status.mode !== "ready" && status.mode !== "locked") {
      if (passphrase.length < 16) { error(t("sync.passphrase.weak")); return; }
    }
    await run("save", async () => {
      if (status.mode !== "ready" && status.mode !== "locked" &&
          (!await syncRuntime.hasHeader(form) || confirmation) && passphrase !== confirmation) {
        error(t("sync.passphrase.mismatch"));
        return;
      }
      const outcome = await syncRuntime.configure(form, passphrase);
      showResult(outcome, t(status.mode === "ready" ? "sync.settingsSaved" : "sync.enabled"),
        status.mode === "ready" ? "sync.toast.settingsSaved" : "sync.toast.enabled");
      if (outcome === "ok") {
        setPassphrase("");
        setConfirmation("");
        setUnsavedCategories(false);
        setUnsavedPathStyle(false);
      }
    });
  }

  async function unlock() {
    await run("unlock", async () => {
      const outcome = await syncRuntime.unlock(passphrase);
      showResult(outcome, t("sync.unlocked"), "sync.toast.unlocked");
      if (outcome === "ok") setPassphrase("");
    });
  }

  async function forget() {
    await run("forget", async () => {
      await syncRuntime.forgetRemote();
      success(t("sync.forgotten"), true, "sync.toast.forgotten");
      setForgetOpen(false);
      setForgetText("");
    }, "sync.connection.network");
  }

  async function disable() {
    await run("disable", async () => {
      await syncRuntime.disable();
      success(t("sync.disabled"), false, "sync.toast.disabled");
    }, "sync.disableFailed");
  }

  async function syncNow() {
    await run("now", async () => {
      await syncRuntime.syncNow();
      await waitForSyncResult();
      const latest = syncRuntime.status().sync;
      if (latest.phase === "error") {
        error(t(latest.error === "sync" || !latest.error
          ? "sync.status.errorsPresent" : `sync.connection.${latest.error}`));
      } else if (latest.phase === "idle") {
        const pulled = latest.report?.pulled ?? 0;
        const pushed = latest.report?.pushed ?? 0;
        const skipped = syncSkippedCount(latest);
        success(skipped ? syncSkippedLabel(skipped, t) : pulled === 0 && pushed === 0 ? t("sync.nowUpToDate")
          : pulled === 0 ? t("sync.nowPushed").replace("{pushed}", String(pushed))
          : pushed === 0 ? t("sync.nowPulled").replace("{pulled}", String(pulled))
          : t("sync.nowSuccess").replace("{pulled}", String(pulled)).replace("{pushed}", String(pushed)),
        false, "sync.toast.complete");
      }
    });
  }

  const phone = isIOS();
  const badge = syncBadge(status);
  return (
    <div className={`sync-settings-page space-y-5 ${phone ? "ios-d3-sync-settings fidelity-b fidelity-b-sync" : ""}`} data-mode={status.mode} data-busy={busy ?? ""}>
      {phone && <><p className="fidelity-b-subtitle">{t("fidelity.b.sync.subtitle")}</p>
        <button type="button" className="fidelity-b-sync-status"
          onClick={() => document.querySelector<HTMLButtonElement>(".ios-d3-sync-indicator button")?.click()}>
          <span className={badge.state === "locked" || status.sync.partial ? "is-warning" : badge.state === "error" ? "is-error" : ""} />
          {badge.state === "locked" ? t("fidelity.b.sync.locked")
            : badge.state === "error" ? t(badge.retry === "stopped" ? "fidelity.b.sync.stopped" : "fidelity.b.sync.failed")
              : badge.state === "syncing" ? `${t("fidelity.b.sync.syncing")}${status.sync.progress?.total
                ? ` ${Math.floor(100 * Math.min(status.sync.progress.completed, status.sync.progress.total) / status.sync.progress.total)}%` : ""}`
                : status.sync.lastSync ? t("fidelity.b.sync.syncedAt").replace("{time}",
                    new Date(status.sync.lastSync).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }))
                  : t("fidelity.b.sync.notSynced")}
        </button></>}
      {status.mode === "unreadable" && <p role="alert" className="text-sm text-muted-foreground">{t("sync.unreadable")}</p>}
      <Card className="t3-sync-connection">
        <CardHeader>
          {phone
            ? <h2 className="fidelity-b-sync-connection-title">{t("fidelity.b.sync.connection")}</h2>
            : <CardTitle>{t("sync.title")}</CardTitle>}
          <p className="text-sm text-muted-foreground">{t(phone ? "fidelity.b.sync.connectionHint" : "sync.intro")}</p>
          {phone && <span className={`fidelity-b-pill ${connectionFailed ? "is-error" : status.mode === "ready" ? "is-positive" : ""}`}>
            {t(connectionFailed ? "fidelity.b.sync.connectionFailed" : status.mode === "disabled" ? "fidelity.b.sync.notConnected"
              : status.mode === "ready" ? "fidelity.b.sync.connected" : "fidelity.b.sync.configured")}</span>}
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            {fields.map((field) => (
              <div key={field} className={field === "endpoint" ? "relative space-y-2 sm:col-span-2" : "space-y-2"}>
                <Label htmlFor={`sync-${field}`}>{t(phone ? `fidelity.b.sync.field.${field}` : `sync.field.${field}`)}</Label>
                <Input
                  id={`sync-${field}`}
                  aria-label={t(`sync.field.${field}`)}
                  placeholder={t(`sync.placeholder.${field}`)}
                  type={field === "secretAccessKey" || field === "accessKeyId" ? "password" : "text"}
                  autoComplete="off"
                  disabled={!!busy}
                  aria-invalid={configurationInvalid.has(field)}
                  value={form[field]}
                  onChange={(event) => updateField(field, event.target.value)}
                />
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="sync-path-style">{t("sync.pathStyle")}</Label>
            <Switch id="sync-path-style" checked={form.pathStyle} disabled={!!busy}
              onCheckedChange={(checked) => {
                setForm((current) => syncFormWithPathStyle(current, checked));
                setUnsavedPathStyle(true);
              }} />
          </div>
          {unsavedPathStyle && <p role="status" className="text-sm text-muted-foreground">{t("sync.categories.unsaved")}</p>}
          <div className="flex flex-wrap gap-2">
            <SyncActionButton variant="outline" disabled={!!busy} pending={busy === "test"}
              pendingLabel={t("sync.pending.test")} onClick={() => void testConnection()}>{t("sync.test")}</SyncActionButton>
            {status.mode === "ready" ? (
              <SyncActionButton disabled={!!busy} pending={busy === "save"}
                pendingLabel={t("sync.pending.save")} onClick={() => void enable()}>{t("sync.save")}</SyncActionButton>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Card className="t3-sync-passphrase">
        <CardHeader><CardTitle>{t(phone ? "fidelity.b.sync.passphrase" : "sync.passphrase.title")}</CardTitle>
          {phone && <p>{t("fidelity.b.sync.passphraseHint")}</p>}</CardHeader>
        <CardContent className="space-y-4">
          <div role="note" className="rounded-lg border-2 border-destructive bg-destructive/10 p-4 font-semibold text-destructive dark:border-red-400 dark:text-red-300">
            {t(status.mode === "ready" || status.mode === "locked" ? "sync.recovery.passphraseWarning" : "sync.passphrase.warning")}
          </div>
          {status.mode === "ready" ? (<>
            <p className="text-sm text-muted-foreground">{t("sync.recovery.session")}</p>
            <SyncBiometricSetting t={t} Toggle={Switch} />
          </>) : (
            <>
              <div className="space-y-2">
                <Label htmlFor="sync-passphrase">{t("sync.passphrase.label")}</Label>
                <Input id="sync-passphrase" type="password" autoComplete="new-password" value={passphrase} disabled={!!busy}
                  onChange={(event) => setPassphrase(event.target.value)} />
              </div>
              {status.mode !== "locked" && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="sync-confirm">{t("sync.passphrase.confirm")}</Label>
                    <Input id="sync-confirm" type="password" autoComplete="new-password" value={confirmation} disabled={!!busy}
                      onChange={(event) => setConfirmation(event.target.value)} />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {passphrase.length < 16 ? t("sync.passphrase.hint")
                      : new Set(passphrase.toLowerCase()).size < 8 || /(.)\1{4}/.test(passphrase)
                        ? t("sync.passphrase.predictable") : t("sync.passphrase.strong")}
                  </p>
                </>
              )}
              <SyncActionButton disabled={!!busy} pending={busy === (status.mode === "locked" ? "unlock" : "save")}
                pendingLabel={t(status.mode === "locked" ? "sync.pending.unlock" : "sync.pending.enable")}
                onClick={() => void (status.mode === "locked" ? unlock() : enable())}>
                {t(status.mode === "locked" ? "sync.unlock" : "sync.enable")}
              </SyncActionButton>
              {status.mode === "locked" && <SyncBiometricUnlock t={t} />}
              {status.mode === "locked" && <SyncRecoveryUnlock t={t} />}
            </>
          )}
        </CardContent>
      </Card>

      <SyncStatusCard status={status} busy={busy} onSyncNow={() => { void syncNow(); }} t={t} locale={locale} />

      <Card className="t3-sync-categories">
        <CardHeader>
          <CardTitle>{t(phone ? "fidelity.b.sync.categories" : "sync.categories.title")}</CardTitle>
          <p className="text-sm text-muted-foreground">{t(phone ? "fidelity.b.sync.categoriesHint" : "sync.categories.deviceLocal")}</p>
        </CardHeader>
        <CardContent className="space-y-3">
          {categories.map((category) => (
            <div key={category} className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor={`sync-category-${category}`}>{t(`sync.categories.${category}`)}</Label>
                {category === "secrets" && <p className="text-xs text-muted-foreground">{t("sync.categories.secretsWarning")}</p>}
              </div>
              <Switch id={`sync-category-${category}`} checked={form.categories[category]} disabled={!!busy}
                onCheckedChange={(checked) => {
                  setForm((current) => syncFormWithCategory(current, category, checked));
                  setUnsavedCategories(true);
                }} />
            </div>
          ))}
          {unsavedCategories && <p role="status" className="text-sm text-muted-foreground">{t("sync.categories.unsaved")}</p>}
          {status.mode === "ready" && <SyncActionButton variant="outline" disabled={!!busy}
            pending={busy === "save"} pendingLabel={t("sync.pending.save")}
            onClick={() => void enable()}>{t("sync.save")}</SyncActionButton>}
        </CardContent>
      </Card>

      {status.mode === "ready" && configConflicts.length > 0 && (
        <Card className="t3-sync-conflicts">
          <CardHeader>
            <CardTitle>{t("sync.configConflict.title")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t("sync.configConflict.description")}</p>
          </CardHeader>
          <CardContent className="space-y-3">
            {[...configConflicts].sort((a, b) => Number(b.id === "7") - Number(a.id === "7"))
              .map(({ id }) => <ConfigConflictChoices key={id} id={id} t={t} mobile
              disabled={!!busy} pending={busy === `conflict-${id}-local` ? "local" : busy === `conflict-${id}-remote` ? "remote" : undefined}
              resolve={(key, choice) => { void resolveConfigConflict(key, choice); }}
              ConfirmDialog={ConfirmDeleteDialog} />)}
          </CardContent>
        </Card>
      )}

      {(status.mode !== "disabled" || !!syncRuntime.getSettings().endpoint) && (
        <Card className="t3-sync-devices">
          <CardHeader>
            <CardTitle>{t(phone ? "fidelity.b.sync.devices" : "sync.devices.title")}</CardTitle>
            <p className="text-sm text-muted-foreground">{t(phone ? "fidelity.b.sync.devicesHint" : "sync.devices.localNames")}</p>
          </CardHeader>
          <CardContent className="space-y-3">
            {devices.length === 0 && <p className="text-sm text-muted-foreground">{t("sync.devices.empty")}</p>}
            {devices.map((device) => (
              <div key={device.id} className="sync-device-row grid items-center gap-2 sm:grid-cols-[1fr_auto]">
                <div className="space-y-1">
                  <Input aria-label={t("sync.devices.name").replace("{device}", device.id.slice(0, 8))}
                    defaultValue={device.name} maxLength={60} disabled={!!busy}
                    onBlur={(event) => {
                      if (event.target.value === device.name) return;
                      const name = event.target.value;
                      void run(`rename-${device.id}`, async () => {
                        await syncRuntime.renameDevice(device.id, name);
                        setDevices((current) => current.map((item) => item.id === device.id
                          ? { ...item, name: name.trim() || device.id.slice(0, 8) } : item));
                        success(t("sync.devices.renamed"), false, "sync.toast.settingsSaved");
                      }, "sync.devices.renameFailed");
                    }} />
                  {device.current && <span className="text-xs text-muted-foreground">{t("sync.devices.current")}</span>}
                </div>
                <span className="sync-device-last-upload text-xs text-muted-foreground">
                  {device.lastUpload
                    ? t("sync.devices.lastUpload").replace("{time}", new Date(device.lastUpload).toLocaleString(locale === "zh" ? "zh-CN" : "en-US"))
                    : t("sync.devices.never")}
                </span>
              </div>
            ))}
            <div className="sync-device-actions flex flex-wrap gap-2 pt-2">
              {status.mode !== "disabled" && <>
                {phone ? <ConfirmDeleteDialog
                  trigger={<SyncActionButton variant="outline" disabled={!!busy}
                    pending={busy === "disable"} pendingLabel={t("sync.pending.disable")}>{t("sync.disable")}</SyncActionButton>}
                  title={t("fidelity.b.sync.disableQuestion")}
                  description={t("fidelity.b.sync.disableDescription")}
                  cancelLabel={t("common.cancel")}
                  contentClassName="fidelity-b-sync-disable-sheet"
                  actions={[{ label: t("sync.disable"), onClick: () => { void disable(); } }]}>
                  <ul className="fidelity-b-sync-confirm-list">
                    <li>{t("fidelity.b.sync.disableOtherDevices")}</li>
                    <li>{t("fidelity.b.sync.disableReturn")}</li>
                  </ul>
                </ConfirmDeleteDialog> : <SyncActionButton variant="outline" disabled={!!busy}
                  pending={busy === "disable"} pendingLabel={t("sync.pending.disable")}
                  onClick={() => void disable()}>{t("sync.disable")}</SyncActionButton>}
              </>}
              <ConfirmDeleteDialog
                trigger={<Button variant="destructive" disabled={!!busy}>{t("sync.forget")}</Button>}
                open={forgetOpen}
                onOpenChange={(open) => { setForgetOpen(open); if (!open) setForgetText(""); }}
                title={t("sync.forget")}
                description={t("sync.forgetWarning")}
                cancelLabel={t("common.cancel")}
                actions={[{ label: busy === "forget" ? t("sync.pending.forget") : t("sync.forget"),
                  disabled: forgetText !== "FORGET" || !!busy, pending: busy === "forget",
                  keepOpen: true, onClick: () => { void forget(); } }]}
              >
                <div className="space-y-3">
                  <Label htmlFor="sync-forget-confirm">{t("sync.forgetType")}</Label>
                  <Input id="sync-forget-confirm" value={forgetText} disabled={!!busy}
                    onChange={(event) => setForgetText(event.target.value)} />
                </div>
              </ConfirmDeleteDialog>
            </div>
          </CardContent>
        </Card>
      )}
      {statusMessage && <p role="status" className="text-sm text-foreground">{statusMessage}</p>}
    </div>
  );
}
