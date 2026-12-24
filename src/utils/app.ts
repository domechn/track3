import * as api from "@tauri-apps/api";
import { getClientIDConfiguration } from "../middlelayers/configuration";
import { relaunch } from "@tauri-apps/plugin-process";
import { fetch } from "@tauri-apps/plugin-http";
import { isIOSReadyProbeBuild } from "@/utils/ios-ready";
import { isAnalyticsEnabled } from "@/middlelayers/privacy-preferences";

const APTABASE_APP_KEY = "A-EU-6972874637";
const APTABASE_HOSTS = {
  DEV: "http://localhost:3000",
  EU: "https://eu.aptabase.com",
  US: "https://us.aptabase.com",
} as const;

type AptabaseProps = Record<string, string | number>;

let aptabaseSessionId: string | undefined;

export async function getVersion() {
  return api.app.getVersion();
}

export async function getClientID() {
  return getClientIDConfiguration();
}

// Anonymous usage analytics (Aptabase). Nothing is sent, and the install ID is not read,
// unless the user turned on "Share usage analytics" in Settings. The event list is in README.md.
export async function trackEventWithClientID(
  event: string,
  props?: AptabaseProps,
) {
  if (isIOSReadyProbeBuild()) return;
  if (!isAnalyticsEnabled()) return;

  try {
    const [cid, appVersion, tauriVersion] = await Promise.all([
      getClientID(),
      getVersion(),
      api.app.getTauriVersion(),
    ]);

    const endpoint = getAptabaseEndpoint(APTABASE_APP_KEY);
    if (!endpoint) {
      throw new Error(`unsupported Aptabase app key: ${APTABASE_APP_KEY}`);
    }

    const payload = [
      {
        timestamp: new Date().toISOString(),
        sessionId: getAptabaseSessionId(),
        eventName: event,
        systemProps: {
          isDebug: import.meta.env.DEV,
          osName: window.navigator.platform || "unknown",
          osVersion: window.navigator.userAgent || "",
          locale: window.navigator.language || "",
          engineName: "Tauri",
          engineVersion: tauriVersion,
          appVersion,
          sdkVersion: `track3-web@${appVersion}`,
        },
        props: {
          clientID: cid || "unknown",
          ...(props ?? {}),
        },
      },
    ];

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "App-Key": APTABASE_APP_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      connectTimeout: 5000,
    } as RequestInit & { connectTimeout: number });

    if (response.status > 299) {
      // Consume body to free resources but don't echo it — response bodies
      // can contain event payload details.
      await response.text().catch(() => {});
      throw new Error(`Aptabase tracking failed with status ${response.status}`);
    }
  } catch (e) {
    console.debug("track event failed");
  }
}

export function reloadApp() {
  return relaunch();
}

function getAptabaseEndpoint(appKey: string) {
  const [, region] = appKey.split("-");
  return region in APTABASE_HOSTS
    ? `${APTABASE_HOSTS[region as keyof typeof APTABASE_HOSTS]}/api/v0/events`
    : null;
}

function getAptabaseSessionId() {
  aptabaseSessionId ??= globalThis.crypto.randomUUID();
  return aptabaseSessionId;
}
