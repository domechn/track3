import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BiometricState } from "@/middlelayers/sync/biometric-key";

const runtime = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const current = { state: { phase: "idle" } as unknown, claim: true };
  return {
    current,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    biometricStatus: () => current.state,
    claimBiometricPrompt: vi.fn((): boolean => { const claimed = current.claim; current.claim = false; return claimed; }),
    enableBiometricUnlock: vi.fn(async () => current.state),
    disableBiometricUnlock: vi.fn(async () => current.state),
    tryBiometricUnlock: vi.fn(async (_locale: string) => current.state),
    set(next: unknown) { current.state = next; for (const listener of listeners) listener(); },
  };
});
vi.mock("@/middlelayers/sync/runtime", () => ({ syncRuntime: runtime }));

import en from "@/i18n/locales/en.json";
import { I18nProvider } from "@/i18n";
import { SyncBiometricSetting, SyncBiometricUnlock, useBiometricUnlocked } from "./sync-biometric";

const t = (key: string) => (en as Record<string, string>)[key] ?? key;
const set = (state: BiometricState) => act(() => runtime.set(state));

beforeEach(() => {
  runtime.current.state = { phase: "idle" };
  runtime.current.claim = true;
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("SyncBiometricSetting", () => {
  it("renders nothing before the platform check and where the platform has no biometrics", () => {
    const { container } = render(<SyncBiometricSetting t={t} />);
    expect(container).toBeEmptyDOMElement();
    set({ phase: "unavailable" });
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the switch off by default with the help text and turns it on", () => {
    runtime.current.state = { phase: "off" };
    const { container } = render(<SyncBiometricSetting t={t} />);
    const toggle = screen.getByRole("switch", { name: "Unlock sync with Touch ID / Face ID (keeps the sync key on this device)" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(/or who knows the device password, can unlock sync on this device\. Turning this off removes the stored key\./)).toBeInTheDocument();
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("Off. Sync asks for the passphrase after each restart.");
    expect(toggle).toHaveAttribute("aria-describedby", status.id);
    const machine = container.querySelector(".sync-biometric")!;
    expect([machine.getAttribute("data-state"), machine.getAttribute("data-biometric")]).toEqual(["off", "off"]);
    fireEvent.click(toggle);
    expect(runtime.enableBiometricUnlock).toHaveBeenCalledTimes(1);
    expect(runtime.disableBiometricUnlock).not.toHaveBeenCalled();
  });

  it("follows storing, ready and failed, and turns off from ready", () => {
    runtime.current.state = { phase: "storing" };
    const { container } = render(<SyncBiometricSetting t={t} />);
    const machine = container.querySelector(".sync-biometric")!;
    const toggle = screen.getByRole("switch");
    expect(toggle).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Saving the sync key on this device…");
    set({ phase: "ready" });
    expect(toggle).toBeEnabled();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Touch ID / Face ID unlock is on for this device.");
    expect([machine.getAttribute("data-state"), machine.getAttribute("data-biometric")]).toEqual(["ready", "on"]);
    fireEvent.click(toggle);
    expect(runtime.disableBiometricUnlock).toHaveBeenCalledTimes(1);
    set({ phase: "failed", reason: "not-enrolled", enabled: false });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("status")).toHaveTextContent("Touch ID or Face ID is not set up on this device.");
    expect([machine.getAttribute("data-state"), machine.getAttribute("data-reason")]).toEqual(["failed", "not-enrolled"]);
    set({ phase: "failed", reason: "failed", enabled: true, code: -25299 });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("status")).toHaveTextContent("The system keychain reported an error (code -25299).");
  });

  it("has a sentence for every failure reason in both catalogs", async () => {
    const zh = (await import("@/i18n/locales/zh.json")).default as Record<string, string>;
    const reasons = ["cancelled", "lockout", "not-enrolled", "unavailable", "missing", "mismatch", "connection", "locked", "failed"] as const;
    runtime.current.state = { phase: "off" };
    render(<SyncBiometricSetting t={t} />);
    for (const reason of reasons) {
      set({ phase: "failed", reason, enabled: false });
      expect(screen.getByRole("status").textContent).not.toContain("sync.biometric");
      expect(screen.getByRole("status").textContent!.length).toBeGreaterThan(20);
      expect(zh[`sync.biometric.reason.${reason}`]).toBeTruthy();
    }
  });
});

describe("SyncBiometricUnlock", () => {
  it("renders nothing and never prompts while the switch is off or unavailable", () => {
    for (const state of [{ phase: "idle" }, { phase: "unavailable" }, { phase: "off" }, { phase: "storing" }] as BiometricState[]) {
      runtime.current.state = state;
      const { container, unmount } = render(<SyncBiometricUnlock t={t} />);
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
    expect(runtime.claimBiometricPrompt).not.toHaveBeenCalled();
    expect(runtime.tryBiometricUnlock).not.toHaveBeenCalled();
  });

  it("asks once by itself with the app locale, and again only when the button is pressed", () => {
    localStorage.setItem("track3-ui-locale", "zh");
    runtime.current.state = { phase: "ready" };
    const first = render(<I18nProvider><SyncBiometricUnlock t={t} /></I18nProvider>);
    expect(runtime.tryBiometricUnlock).toHaveBeenCalledTimes(1);
    expect(runtime.tryBiometricUnlock).toHaveBeenLastCalledWith("zh");
    first.unmount();
    localStorage.removeItem("track3-ui-locale");
    // A second surface (settings page and popover) or a remount does not ask again.
    render(<SyncBiometricUnlock t={t} />);
    expect(runtime.tryBiometricUnlock).toHaveBeenCalledTimes(1);
    const button = screen.getByRole("button", { name: "Unlock with Touch ID / Face ID" });
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    fireEvent.click(button);
    expect(runtime.tryBiometricUnlock).toHaveBeenCalledTimes(2);
    expect(runtime.tryBiometricUnlock).toHaveBeenLastCalledWith("en");
  });

  it("shows the prompt as busy and each failure in plain words", () => {
    runtime.current.claim = false;
    runtime.current.state = { phase: "prompting" };
    const { container } = render(<SyncBiometricUnlock t={t} />);
    const machine = container.querySelector(".sync-biometric")!;
    const button = screen.getByRole("button", { name: "Unlock with Touch ID / Face ID" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for Touch ID / Face ID…");
    set({ phase: "failed", reason: "cancelled", enabled: true });
    expect(button).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("Touch ID / Face ID was cancelled. Enter the passphrase, or try again.");
    expect([machine.getAttribute("data-state"), machine.getAttribute("data-biometric"), machine.getAttribute("data-reason")])
      .toEqual(["failed", "on", "cancelled"]);
    // A cancelled prompt is not retried by itself.
    expect(runtime.tryBiometricUnlock).not.toHaveBeenCalled();
    set({ phase: "failed", reason: "mismatch", enabled: false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("The sync key does not match this bucket any more");
    expect(machine.getAttribute("data-biometric")).toBe("off");
  });
});

describe("useBiometricUnlocked", () => {
  function Probe({ onUnlocked }: { onUnlocked: () => void }) {
    useBiometricUnlocked(onUnlocked);
    return null;
  }

  it("fires only when a prompt ends ready, not for a failure, a cancel or the switch being turned on", () => {
    const onUnlocked = vi.fn();
    runtime.current.state = { phase: "off" };
    render(<Probe onUnlocked={onUnlocked} />);
    set({ phase: "storing" });
    set({ phase: "ready" });
    set({ phase: "prompting" });
    set({ phase: "failed", reason: "cancelled", enabled: true });
    set({ phase: "ready" });
    expect(onUnlocked).not.toHaveBeenCalled();
    set({ phase: "prompting" });
    set({ phase: "ready" });
    expect(onUnlocked).toHaveBeenCalledTimes(1);
  });
});
