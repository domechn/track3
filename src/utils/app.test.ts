import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  fetchMock,
  getClientIDConfigurationMock,
  getVersionMock,
  getTauriVersionMock,
} = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  getClientIDConfigurationMock: vi.fn(),
  getVersionMock: vi.fn(),
  getTauriVersionMock: vi.fn(),
}));

vi.mock("@/middlelayers/configuration", () => ({
  getClientIDConfiguration: getClientIDConfigurationMock,
}));

vi.mock("@tauri-apps/plugin-http", () => ({
  fetch: fetchMock,
}));

vi.mock("@tauri-apps/api", () => ({
  app: {
    getVersion: getVersionMock,
    getTauriVersion: getTauriVersionMock,
  },
}));

vi.mock("@tauri-apps/plugin-fs", () => ({
  exists: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn((path: string) => path),
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: vi.fn(),
}));

import { trackEventWithClientID } from "@/utils/app";
import { analyticsOptInStorageKey } from "@/middlelayers/privacy-preferences";

describe("trackEventWithClientID", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_TRACK3_IOS_READY_PROBE", undefined);
    vi.clearAllMocks();
    getClientIDConfigurationMock.mockResolvedValue("client-123");
    getVersionMock.mockResolvedValue("0.6.1");
    getTauriVersionMock.mockResolvedValue("2.10.1");
    fetchMock.mockResolvedValue({
      status: 202,
      text: vi.fn().mockResolvedValue(""),
    });
    // The tests below describe an install that opted in to analytics.
    localStorage.setItem(analyticsOptInStorageKey, "true");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  it("sends nothing and does not read the install ID until the user opts in", async () => {
    localStorage.removeItem(analyticsOptInStorageKey);

    await trackEventWithClientID("app_started");
    await trackEventWithClientID("data_refreshed", { source: "manual" });

    expect(getClientIDConfigurationMock).not.toHaveBeenCalled();
    expect(getVersionMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops sending as soon as the user opts out again", async () => {
    await trackEventWithClientID("app_started");
    localStorage.removeItem(analyticsOptInStorageKey);
    await trackEventWithClientID("app_started");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not read the client ID or send telemetry in an iOS readiness-probe build", async () => {
    vi.stubEnv("VITE_TRACK3_IOS_READY_PROBE", "1");

    await trackEventWithClientID("app_started");

    expect(getClientIDConfigurationMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends Aptabase events with client metadata through the Tauri HTTP plugin", async () => {
    await trackEventWithClientID("app_started", {
      screen: "overview",
      count: 3,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe("https://eu.aptabase.com/api/v0/events");
    expect(request).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({
        "App-Key": "A-EU-6972874637",
        "Content-Type": "application/json",
      }),
    });

    const [event] = JSON.parse(request.body);
    expect(event).toMatchObject({
      eventName: "app_started",
      props: {
        clientID: "client-123",
        screen: "overview",
        count: 3,
      },
      systemProps: expect.objectContaining({
        appVersion: "0.6.1",
        engineName: "Tauri",
        engineVersion: "2.10.1",
      }),
    });
    expect(event.sessionId).toEqual(expect.any(String));
    expect(event.timestamp).toEqual(expect.any(String));
  });

  it("reports Aptabase transport failures instead of silently accepting them", async () => {
    const debugSpy = vi.spyOn(console, "debug").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce({
      status: 500,
      text: vi.fn().mockResolvedValue("server error"),
    });

    await trackEventWithClientID("app_started");

    expect(debugSpy).toHaveBeenCalledWith("track event failed");

    errorSpy.mockRestore();
  });
});
