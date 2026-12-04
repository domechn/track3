import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useProvidedTranslation } from "@/i18n";
import { externalLinks } from "@/lib/external-links";
import { biometricEnabled, biometricIdle, type BiometricState } from "@/middlelayers/sync/biometric-key";
import { syncRuntime } from "@/middlelayers/sync/runtime";

type Props = { t: (key: string) => string };

// Component tests replace the runtime with partial fakes, so the biometric methods may be absent there.
const read = (): BiometricState => syncRuntime.biometricStatus?.() ?? biometricIdle;

function statusText(state: BiometricState, t: Props["t"], locked: boolean): string {
  switch (state.phase) {
    case "ready": return locked ? "" : t("sync.biometric.status.on");
    case "storing": return t("sync.biometric.status.storing");
    case "prompting": return t("sync.biometric.status.prompting");
    case "failed": {
      const hasContext = state.step !== undefined && state.code !== undefined;
      const key = hasContext && (state.reason === "unavailable" || state.reason === "failed")
        ? `sync.biometric.reason.${state.reason}At` : `sync.biometric.reason.${state.reason}`;
      const detail = hasContext && state.reason !== "unavailable" && state.reason !== "failed"
        ? t("sync.biometric.reason.detail") : "";
      return (t(key) + detail)
        .replace("{step}", state.step ? t(`sync.biometric.step.${state.step}`) : "")
        .replace("{code}", String(state.code ?? "—"));
    }
    default: return locked ? "" : t("sync.biometric.status.off");
  }
}

function markers(state: BiometricState) {
  return {
    "data-state": state.phase,
    "data-biometric": biometricEnabled(state) ? "on" : "off",
    "data-reason": state.phase === "failed" ? state.reason : undefined,
  };
}

// Runs the callback when a biometric prompt ends with sync unlocked, whichever surface asked. The prompt's
// own surface is unmounted by then, so the status popover uses this to close like it does after a passphrase.
export function useBiometricUnlocked(onUnlocked: () => void) {
  const phase = useSyncExternalStore(syncRuntime.subscribe, read).phase;
  const previous = useRef(phase);
  useEffect(() => {
    if (previous.current === "prompting" && phase === "ready") onUnlocked();
    previous.current = phase;
  }, [phase]);
}

// The switch on the Sync settings page. It is rendered only while sync is unlocked, and only where the
// platform reports biometric hardware (macOS and iOS/iPadOS).
export function SyncBiometricSetting({ t, Toggle = Switch, className = "" }: Props & { Toggle?: typeof Switch; className?: string }) {
  const state = useSyncExternalStore(syncRuntime.subscribe, read);
  const id = useId();
  if (state.phase === "idle" || state.phase === "unavailable") return null;
  const busy = state.phase === "storing" || state.phase === "prompting";
  // The macOS build without the keychain entitlement: the weaker storage is named where the switch is.
  const mode = syncRuntime.biometricMode?.() ?? "strong";
  return <div className={`sync-biometric space-y-2 ${className}`} {...markers(state)} data-keychain={mode}>
    <div className="flex items-center justify-between gap-4">
      <div>
        <Label htmlFor={id}>{t("sync.biometric.switch")}</Label>
        <p className="text-xs text-muted-foreground">{t("sync.biometric.help")}</p>
        {mode === "app-gated" && <p className="text-xs text-muted-foreground">
          {t("sync.biometric.app-gated.warning")}{" "}
          <a className="underline" href={`${externalLinks.github}/blob/master/docs/sync-biometric-unlock.md`}
            target="_blank" rel="noreferrer">{t("sync.biometric.app-gated.learn-more")}</a>
        </p>}
      </div>
      <Toggle id={id} checked={biometricEnabled(state) || state.phase === "storing"} disabled={busy}
        aria-describedby={`${id}-status`}
        onCheckedChange={(checked) => {
          void (checked ? syncRuntime.enableBiometricUnlock() : syncRuntime.disableBiometricUnlock());
        }} />
    </div>
    <p id={`${id}-status`} role="status" aria-live="polite"
      className={state.phase === "failed" ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
      {statusText(state, t, false)}
    </p>
  </div>;
}

// Shown next to the passphrase field while sync is locked. It asks once per session by itself; every
// failure leaves the passphrase field as it was and says why in plain words.
export function SyncBiometricUnlock({ t }: Props) {
  const state = useSyncExternalStore(syncRuntime.subscribe, read);
  const locale = useProvidedTranslation()?.locale ?? "en";
  useEffect(() => {
    if (state.phase === "ready" && syncRuntime.claimBiometricPrompt?.()) void syncRuntime.tryBiometricUnlock(locale);
  }, [state.phase]);
  if (!biometricEnabled(state) && state.phase !== "failed") return null;
  const text = statusText(state, t, true);
  return <div className="sync-biometric space-y-2" {...markers(state)}>
    {biometricEnabled(state) && <Button variant="outline" disabled={state.phase === "prompting"}
      aria-busy={state.phase === "prompting"}
      onClick={() => void syncRuntime.tryBiometricUnlock(locale)}>{t("sync.biometric.unlock")}</Button>}
    <p role="status" aria-live="polite"
      className={state.phase === "failed" ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{text}</p>
  </div>;
}
