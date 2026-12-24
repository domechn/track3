import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { useTranslation } from "@/i18n";
import {
  getUpdateInstallMode,
  isAnalyticsEnabled,
  privacyPreferencesChangedEvent,
  setAnalyticsEnabled,
  setUpdateInstallMode,
  type UpdateInstallMode,
} from "@/middlelayers/privacy-preferences";

export function usePrivacyPreferences() {
  const [analytics, setAnalytics] = useState(isAnalyticsEnabled);
  const [updateMode, setUpdateMode] = useState<UpdateInstallMode>(getUpdateInstallMode);
  useEffect(() => {
    const sync = () => { setAnalytics(isAnalyticsEnabled()); setUpdateMode(getUpdateInstallMode()); };
    window.addEventListener(privacyPreferencesChangedEvent, sync);
    return () => window.removeEventListener(privacyPreferencesChangedEvent, sync);
  }, []);
  return {
    analytics,
    setAnalytics: (enabled: boolean) => setAnalyticsEnabled(enabled),
    updateMode,
    setUpdateMode: (mode: UpdateInstallMode) => setUpdateInstallMode(mode),
  };
}

// Desktop About card: analytics opt-in and the update install mode.
export function PrivacyPreferencesCard() {
  const { t } = useTranslation();
  const { analytics, setAnalytics, updateMode, setUpdateMode } = usePrivacyPreferences();
  return <section className="t3-b-card t3-b-about-privacy" data-testid="privacy-preferences">
    <div className="t3-b-card-head"><div><h3>{t("privacy.settings.title")}</h3><p>{t("privacy.settings.description")}</p></div></div>
    <div className="t3-b-about-link-row">
      <div><b><label htmlFor="privacy-analytics-switch">{t("privacy.analytics.label")}</label></b>
        <small id="privacy-analytics-desc">{t("privacy.analytics.description")}</small></div>
      <Switch id="privacy-analytics-switch" data-testid="privacy-analytics-switch" aria-describedby="privacy-analytics-desc"
        checked={analytics} onCheckedChange={setAnalytics} />
    </div>
    <div className="t3-b-about-link-row">
      <div><b><label htmlFor="privacy-auto-update-switch">{t("privacy.updates.label")}</label></b>
        <small id="privacy-auto-update-desc">{t("privacy.updates.description")}</small></div>
      <Switch id="privacy-auto-update-switch" data-testid="privacy-auto-update-switch" aria-describedby="privacy-auto-update-desc"
        checked={updateMode === "automatic"} onCheckedChange={(on) => setUpdateMode(on ? "automatic" : "manual")} />
    </div>
  </section>;
}
