import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DesktopIndicator from "./sync-status-indicator";
import { SyncStatusIndicatorView } from "./sync-status-indicator";
import MobileIndicator from "@/mobile/components/sync-status-indicator";
import mobileEn from "@/mobile/en.json";
import en from "@/i18n/locales/en.json";
import { I18nProvider } from "@/i18n";
import { syncRuntime, type RuntimeStatus } from "@/middlelayers/sync/runtime";
import type { SyncReport } from "@/middlelayers/sync/engine";
import type { BiometricState } from "@/middlelayers/sync/biometric-key";

const state = vi.hoisted(() => ({
  current: { mode: "ready", sync: { phase: "idle" } } as RuntimeStatus,
  listeners: new Set<() => void>(),
  prompted: false,
  biometric: { phase: "off" } as BiometricState,
  biometricPrompted: false,
}));

vi.mock("@/middlelayers/sync/runtime", () => ({
  syncRuntime: {
    status: () => state.current,
    subscribe: (listener: () => void) => {
      state.listeners.add(listener);
      return () => { state.listeners.delete(listener); };
    },
    claimLockedPrompt: vi.fn(() => {
      if (state.current.mode !== "locked" || state.prompted) return false;
      state.prompted = true;
      return true;
    }),
    biometricStatus: () => state.biometric,
    claimBiometricPrompt: vi.fn(() => {
      if (state.current.mode !== "locked" || state.biometric.phase !== "ready" || state.biometricPrompted) return false;
      state.biometricPrompted = true;
      return true;
    }),
    tryBiometricUnlock: vi.fn(async (_locale: string) => {
      publishBiometric({ phase: "prompting" });
      return state.biometric;
    }),
    skip: vi.fn(() => publish({ mode: "locked", skipped: true, sync: { phase: "idle" } })),
    disable: vi.fn(async () => publish({ mode: "disabled", sync: { phase: "idle" } })),
    unlock: vi.fn(async () => "ok"),
    syncNow: vi.fn(),
    getSettings: vi.fn(() => state.current.mode === "disabled"
      ? { endpoint: "", bucket: "" }
      : { endpoint: "https://fixture.r2.cloudflarestorage.com", bucket: "sync-fixture" }),
  },
}));

function publish(next: RuntimeStatus) {
  act(() => {
    state.current = next;
    for (const listener of state.listeners) listener();
  });
}

function publishBiometric(next: BiometricState) {
  act(() => {
    state.biometric = next;
    for (const listener of state.listeners) listener();
  });
}

const zeroReport: SyncReport = { pulled: 0, pushed: 0, tombstonesApplied: 0, configChanges: 0, conflicts: [], errors: [] };
const previous = Date.parse("2026-10-28T12:00:00Z");

beforeEach(() => {
  state.current = { mode: "ready", sync: { phase: "idle" } };
  state.prompted = false;
  state.biometric = { phase: "off" };
  state.biometricPrompted = false;
  vi.clearAllMocks();
});
afterEach(() => { window.location.hash = ""; });

describe.each([
  ["desktop wide", () => <SyncStatusIndicatorView t={(key) => (en as Record<string, string>)[key] ?? key} overviewFidelity />, ".t3-sync-fidelity-locked"],
  ["phone sheet", () => <SyncStatusIndicatorView t={(key) => (mobileEn as Record<string, string>)[key] ?? key} mobile />, ".fd-sync-locked"],
])("%s biometric startup", (_name, Indicator, lockedSelector) => {
  beforeEach(() => {
    window.innerWidth = 1600;
    window.location.hash = "#/overview";
  });
  afterEach(() => { window.innerWidth = 1024; });

  it("keeps the passphrase closed during biometric unlock and after success", async () => {
    localStorage.setItem("track3-ui-locale", "zh");
    state.biometric = { phase: "ready" };
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<I18nProvider><Indicator /></I18nProvider>);
    expect(document.querySelector(lockedSelector)).not.toBeInTheDocument();
    expect(document.querySelector("#sync-status-passphrase")).not.toBeInTheDocument();
    await waitFor(() => expect(syncRuntime.tryBiometricUnlock).toHaveBeenCalledOnce());
    expect(syncRuntime.tryBiometricUnlock).toHaveBeenCalledWith("zh");
    expect(document.querySelector("#sync-status-passphrase")).not.toBeInTheDocument();
    publish({ mode: "ready", sync: { phase: "idle" } });
    publishBiometric({ phase: "ready" });
    expect(document.querySelector("#sync-status-passphrase")).not.toBeInTheDocument();
    expect(syncRuntime.claimLockedPrompt).not.toHaveBeenCalled();
    expect(syncRuntime.claimBiometricPrompt).toHaveBeenCalledOnce();
    localStorage.removeItem("track3-ui-locale");
  });

  it.each([
    ["cancelled", true], ["lockout", true], ["unreadable", true], ["missing", false],
    ["mismatch", false], ["connection", true], ["unavailable", true], ["failed", true],
  ] as const)("opens the passphrase after %s", async (reason, enabled) => {
    state.biometric = { phase: "ready" };
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<Indicator />);
    await waitFor(() => expect(syncRuntime.tryBiometricUnlock).toHaveBeenCalledOnce());
    expect(document.querySelector("#sync-status-passphrase")).not.toBeInTheDocument();
    publishBiometric({ phase: "failed", reason, enabled });
    expect(await screen.findByLabelText("Sync passphrase")).toBeInTheDocument();
    expect(document.querySelector(lockedSelector)).toBeInTheDocument();
    expect(document.querySelector(`.sync-biometric[data-state="failed"][data-reason="${reason}"]`)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Unlock with/ }) !== null).toBe(enabled);
    expect(syncRuntime.claimLockedPrompt).toHaveBeenCalledOnce();
    expect(syncRuntime.tryBiometricUnlock).toHaveBeenCalledOnce();
  });

  it.each(["off", "unavailable"] as const)("opens the passphrase when biometrics are %s", async (phase) => {
    state.biometric = { phase };
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<Indicator />);
    expect(await screen.findByLabelText("Sync passphrase")).toBeInTheDocument();
    expect(document.querySelector(lockedSelector)).toBeInTheDocument();
    expect(syncRuntime.tryBiometricUnlock).not.toHaveBeenCalled();
  });

  it("waits for availability before choosing the biometric prompt", async () => {
    state.biometric = { phase: "idle" };
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<Indicator />);
    expect(document.querySelector("#sync-status-passphrase")).not.toBeInTheDocument();
    expect(syncRuntime.claimLockedPrompt).not.toHaveBeenCalled();
    publishBiometric({ phase: "ready" });
    await waitFor(() => expect(syncRuntime.tryBiometricUnlock).toHaveBeenCalledOnce());
    expect(document.querySelector("#sync-status-passphrase")).not.toBeInTheDocument();
  });

  it("falls back to the passphrase when availability stays unknown", async () => {
    vi.useFakeTimers();
    try {
      state.biometric = { phase: "idle" };
      publish({ mode: "locked", sync: { phase: "idle" } });
      render(<Indicator />);
      expect(document.querySelector("#sync-status-passphrase")).not.toBeInTheDocument();
      await act(async () => { vi.advanceTimersByTime(3000); });
      expect(screen.getByLabelText("Sync passphrase")).toBeInTheDocument();
      publishBiometric({ phase: "ready" });
      fireEvent.keyDown(document, { key: "Escape" });
      expect(syncRuntime.tryBiometricUnlock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a user open the passphrase while the biometric prompt is pending", async () => {
    state.biometric = { phase: "ready" };
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<Indicator />);
    await waitFor(() => expect(syncRuntime.tryBiometricUnlock).toHaveBeenCalledOnce());
    fireEvent.click(document.querySelector(".t3-topbar-sync-button")!);
    expect(screen.getByLabelText("Sync passphrase")).toBeInTheDocument();
    expect(syncRuntime.tryBiometricUnlock).toHaveBeenCalledOnce();
  });

  it("does not prompt again after a failed session is remounted", async () => {
    state.biometric = { phase: "ready" };
    publish({ mode: "locked", sync: { phase: "idle" } });
    const first = render(<Indicator />);
    await waitFor(() => expect(syncRuntime.tryBiometricUnlock).toHaveBeenCalledOnce());
    publishBiometric({ phase: "failed", reason: "cancelled", enabled: true });
    expect(await screen.findByLabelText("Sync passphrase")).toBeInTheDocument();
    first.unmount();
    render(<Indicator />);
    expect(syncRuntime.tryBiometricUnlock).toHaveBeenCalledOnce();
    expect(syncRuntime.claimLockedPrompt).toHaveBeenCalledTimes(2);
    expect(document.querySelector("#sync-status-passphrase")).not.toBeInTheDocument();
  });

  it("offers the passphrase if a previous lock used this session's biometric claim", async () => {
    state.biometric = { phase: "ready" };
    state.biometricPrompted = true;
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<Indicator />);
    expect(await screen.findByLabelText("Sync passphrase")).toBeInTheDocument();
    expect(syncRuntime.tryBiometricUnlock).not.toHaveBeenCalled();
  });
});

describe.each([
  ["desktop", DesktopIndicator],
  ["mobile", MobileIndicator],
])("%s sync indicator", (_platform, Indicator) => {
  it("shows no counts before the first sync", () => {
    render(<Indicator />);
    fireEvent.click(screen.getByRole("button", { name: /Not synced yet - open Backup & sync/ }));
    expect(screen.getByText("Not synced yet")).toBeInTheDocument();
    expect(screen.queryByText(/Pulled 0/)).not.toBeInTheDocument();
  });

  it("shows the running start and elapsed time while disabling only the active run", () => {
    publish({ mode: "ready", sync: { phase: "syncing", startedAt: Date.now() - 5000 } });
    render(<Indicator />);
    fireEvent.click(screen.getByRole("button", { name: /Syncing\.\.\./ }));
    expect(screen.getByText("Syncing…")).toBeInTheDocument();
    expect(screen.getByText(/Elapsed: 5s/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sync now" })).toBeDisabled();
    publish({ mode: "ready", sync: { phase: "error", error: "timeout" } });
    expect(screen.getByRole("button", { name: "Sync now" })).toBeEnabled();
  });

  it("shows determinate upload and download progress below the running time", () => {
    publish({ mode: "ready", sync: {
      phase: "syncing", startedAt: Date.now() - 5000,
      progress: { phase: "push", completed: 1240, total: 4567 },
    } });
    render(<Indicator />);
    fireEvent.click(screen.getByRole("button", { name: /Syncing\.\.\./ }));
    const upload = screen.getByText("Uploading 1,240 / 4,567");
    const started = screen.getByText(/Started:/);
    expect(started.compareDocumentPosition(upload) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1240");
    publish({ mode: "ready", sync: {
      phase: "syncing", startedAt: Date.now() - 5000,
      progress: { phase: "pull", completed: 3, total: 10 },
    } });
    expect(screen.getByText("Downloading 3 / 10")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
  });

  it("caps displayed progress when known downloads exceed the current manifest", () => {
    publish({ mode: "ready", sync: {
      phase: "syncing", progress: { phase: "pull", completed: 12, total: 10 },
    } });
    render(<Indicator />);
    fireEvent.click(screen.getByRole("button", { name: /Syncing\.\.\./ }));
    expect(screen.getByText("Downloading 10 / 10")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "10");
  });

  it("shows the error reason and last successful time without made-up counts", () => {
    publish({ mode: "ready", sync: { phase: "error", error: "bucket", lastSync: previous } });
    render(<Indicator />);
    fireEvent.click(screen.getByRole("button", { name: /Sync failed - open Backup & sync/ }));
    const reason = screen.getByText("Bucket not found. Check the bucket name and endpoint.");
    const lastSync = screen.getByText(/Last successful sync:/);
    expect(reason.compareDocumentPosition(lastSync) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/Pulled 0/)).not.toBeInTheDocument();
  });

  it("shows when an error happened before any successful sync", () => {
    publish({ mode: "ready", sync: { phase: "error", error: "bucket" } });
    render(<Indicator />);
    fireEvent.click(screen.getByRole("button", { name: /Sync failed - open Backup & sync/ }));
    expect(screen.getByText("Bucket not found. Check the bucket name and endpoint.")).toBeInTheDocument();
    expect(screen.getByText("Not synced yet")).toBeInTheDocument();
  });

  it("summarizes an unchanged successful round and shows its time", () => {
    publish({ mode: "ready", sync: { phase: "idle", report: zeroReport, lastSync: previous } });
    render(<Indicator />);
    fireEvent.click(screen.getByRole("button", { name: /Synced .* ago$/ }));
    expect(screen.getByText("Everything is up to date")).toBeInTheDocument();
    expect(screen.getByText(/Last synced:/)).toBeInTheDocument();
    expect(screen.queryByText(/Pulled 0/)).not.toBeInTheDocument();
  });

  it("shows counts when the last round changed data", () => {
    publish({ mode: "ready", sync: { phase: "idle", report: { ...zeroReport, pulled: 2, pushed: 1 }, lastSync: previous } });
    render(<Indicator />);
    fireEvent.click(screen.getByRole("button", { name: /Synced .* ago$/ }));
    expect(screen.getByText("Pulled 2, pushed 1, conflicts 0, errors 0")).toBeInTheDocument();
  });

  it("opens locked sync once, lets the user skip, and keeps a muted pill available", async () => {
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<Indicator />);
    expect(await screen.findByRole("button", { name: "Skip for now" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(screen.queryByLabelText("Sync passphrase")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sync locked - tap to unlock" })).toBeInTheDocument();
    publish({ mode: "locked", sync: { phase: "idle" } });
    expect(screen.queryByLabelText("Sync passphrase")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sync locked - unlock sync" }));
    expect(screen.getByLabelText("Sync passphrase")).toBeInTheDocument();
    expect(syncRuntime.skip).toHaveBeenCalledTimes(1);
  });

  it("closes the first locked prompt with Escape and keeps focus on the pill", async () => {
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<Indicator />);
    expect(await screen.findByLabelText("Sync passphrase")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText("Sync passphrase")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Sync locked - unlock sync" })).toHaveFocus();
    publish({ mode: "locked", sync: { phase: "idle" } });
    expect(screen.queryByLabelText("Sync passphrase")).not.toBeInTheDocument();
  });

  it("turns off sync only after confirmation and leaves cancel harmless", async () => {
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<Indicator />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn off sync on this device" }));
    expect(screen.getByText(/data already in the bucket and local data are not deleted/i)).toBeInTheDocument();
    expect(syncRuntime.disable).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(syncRuntime.disable).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Turn off sync on this device" }));
    fireEvent.click(screen.getByRole("button", { name: /^Turn off sync$/ }));
    await waitFor(() => expect(syncRuntime.disable).toHaveBeenCalledTimes(1));
    expect(syncRuntime.disable).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("button", { name: "Sync locked - unlock sync" })).not.toBeInTheDocument();
  });

  it("announces a failed turn-off separately from the passphrase field", async () => {
    publish({ mode: "locked", sync: { phase: "idle" } });
    vi.mocked(syncRuntime.disable).mockRejectedValueOnce(new Error("save failed"));
    render(<Indicator />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn off sync on this device" }));
    fireEvent.click(screen.getByRole("button", { name: /^Turn off sync$/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not disable sync. Please try again.");
    expect(screen.getByLabelText("Sync passphrase")).toHaveAttribute("aria-invalid", "false");
    expect(screen.getByLabelText("Sync passphrase")).not.toHaveAttribute("aria-describedby");
  });

  it("still unlocks from the locked prompt", async () => {
    publish({ mode: "locked", sync: { phase: "idle" } });
    render(<Indicator />);
    fireEvent.change(await screen.findByLabelText("Sync passphrase"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Unlock sync" }));
    await waitFor(() => expect(syncRuntime.unlock).toHaveBeenCalledWith("secret"));
  });
});

it("keeps focus in the open popover when a sync report becomes available", () => {
  render(<DesktopIndicator />);
  fireEvent.click(screen.getByRole("button", { name: /Not synced yet - open Backup & sync/ }));
  const syncNow = screen.getByRole("button", { name: "Sync now" });
  syncNow.focus();
  expect(syncNow).toHaveFocus();
  publish({ mode: "ready", sync: { phase: "idle", report: zeroReport } });
  expect(screen.getByRole("button", { name: "Sync now" })).toHaveFocus();
});

it("shows the phone first-sync sheet with its status and settings action", () => {
  window.location.hash = "#/settings/sync";
  publish({ mode: "ready", sync: { phase: "idle", report: { ...zeroReport,
    devices: [{ id: "remote", name: "iPhone", lastUpload: "2026-10-30T22:07:00Z" }] } } });
  render(<SyncStatusIndicatorView t={(key) => (mobileEn as Record<string, string>)[key] ?? key} mobile />);
  fireEvent.click(screen.getByRole("button", { name: /Not synced yet - open Backup & sync/ }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Never synced");
  expect(screen.getByRole("dialog")).toHaveTextContent("Nothing has been uploaded from this device yet.");
  expect(screen.getByRole("dialog").querySelector("a[href='#/settings/sync']")).toHaveTextContent("Settings");
});

it("shows phone upload progress with elapsed time and remaining items", () => {
  window.location.hash = "#/settings/sync";
  publish({ mode: "ready", sync: {
    phase: "syncing", startedAt: Date.now() - 134_000,
    progress: { phase: "push", completed: 1240, total: 4567 },
  } });
  render(<SyncStatusIndicatorView t={(key) => (mobileEn as Record<string, string>)[key] ?? key} mobile />);
  fireEvent.click(screen.getByRole("button", { name: /Syncing\.\.\./ }));
  const sheet = screen.getByRole("dialog");
  expect(sheet).toHaveTextContent("Uploading");
  expect(sheet).toHaveTextContent("Uploading 1,240 / 4,567");
  expect(sheet).toHaveTextContent("02:14");
  expect(sheet).toHaveTextContent("3,327");
  expect(sheet).toHaveTextContent("about 6 min");
  expect(sheet).not.toHaveTextContent("Started:");
  expect(sheet).not.toHaveTextContent("Settings");
});

it("shows the phone successful sheet with last upload and inline details", () => {
  window.location.hash = "#/settings/sync";
  publish({ mode: "ready", sync: { phase: "idle", report: { ...zeroReport, pushed: 312,
    devices: [{ id: "remote", name: "iPhone", lastUpload: "2026-10-28T12:00:00Z" }] }, lastSync: previous } });
  render(<SyncStatusIndicatorView t={(key) => (mobileEn as Record<string, string>)[key] ?? key} mobile />);
  expect(screen.getByRole("button", { name: /Synced .* ago$/ })).toHaveTextContent(/Synced \d\d:\d\d/);
  fireEvent.click(screen.getByRole("button", { name: /Synced .* ago$/ }));
  const sheet = screen.getByRole("dialog");
  expect(sheet).toHaveTextContent("Last upload");
  expect(sheet).toHaveTextContent("Cloudflare R2 · sync-fixture");
  expect(sheet.querySelector(".fidelity-sync-sheet-actions .t3-sync-details-toggle")).toHaveAttribute("aria-expanded", "false");
  expect(sheet.querySelector(".fidelity-sync-sheet-actions")).not.toHaveTextContent("Settings");
});

it("shows the known failure in expanded phone diagnostics", () => {
  window.location.hash = "#/settings/sync";
  publish({ mode: "ready", sync: { phase: "error", error: "bucket", report: zeroReport } });
  render(<SyncStatusIndicatorView t={(key) => (mobileEn as Record<string, string>)[key] ?? key} mobile />);
  fireEvent.click(screen.getByRole("button", { name: /Sync failed - open Backup & sync/ }));
  const details = screen.getByRole("dialog").querySelector(".t3-sync-details");
  expect(details?.querySelector(".t3-sync-details-toggle")).toHaveAttribute("aria-expanded", "true");
  expect(details).toHaveTextContent("Bucket not found");
  expect(details).not.toHaveTextContent("None");
  expect(screen.getByRole("dialog").querySelector(".fidelity-sync-sheet-actions")).toHaveTextContent("Retry now");
});
