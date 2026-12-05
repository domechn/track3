import { expect, test, type Browser, type Page } from "@playwright/test";
import { FakeS3 } from "../../src/middlelayers/sync/object-store";
import { installTauriBridge } from "./tauri-bridge";

const passphrase = "correct horse battery staple";
const item = /^[A-Za-z0-9+/]{43}=$/;

// Biometric sync unlock against the mocked Tauri bridge: the fake keychain stands in for macOS and iOS.
export function registerSyncBiometricScenes(platform: "desktop" | "mobile") {
  const mobile = platform === "mobile";
  const settings = ".sync-settings-page";
  const machine = `${settings} .sync-biometric`;
  // On the phone a locked session opens the sync sheet over the page; the sheet holds the same block.
  const lockedBlock = (page: Page) => mobile ? page.getByRole("dialog").locator(".sync-biometric") : page.locator(machine);

  async function open(browser: Browser, biometric?: "ready" | "not-enrolled" | "app-gated") {
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      ...(mobile ? {
        isMobile: true, hasTouch: true,
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      } : {}),
    });
    const page = await context.newPage();
    const bridge = await installTauriBridge(page, { s3: new FakeS3(), biometric });
    await page.goto("/#/settings/sync");
    for (const [field, value] of Object.entries({
      endpoint: "https://s3.example.test", region: "us-east-1", bucket: "track3", accessKeyId: "key", secretAccessKey: "secret",
    })) await page.locator(`#sync-${field}`).fill(value);
    await page.locator("#sync-passphrase").fill(passphrase);
    await page.locator("#sync-confirm").fill(passphrase);
    await page.getByRole("button", { name: "Enable sync" }).click();
    await expect(page.locator(settings)).toHaveAttribute("data-mode", "ready", { timeout: 30_000 });
    return { context, page, bridge };
  }

  // A new app session: the page reloads, sync is locked again, the database, bucket and keychain stay.
  async function relaunch(page: Page) {
    await page.reload();
    await expect(page.locator(settings)).not.toHaveAttribute("data-mode", "loading", { timeout: 30_000 });
  }

  async function turnOn(page: Page) {
    const toggle = page.locator(machine).getByRole("switch");
    await expect(page.locator(machine)).toHaveAttribute("data-state", "off");
    await toggle.click();
    await expect(page.locator(machine)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  }

  async function unlockWithPassphrase(page: Page) {
    const surface = mobile ? page.getByRole("dialog") : page.locator(settings);
    const field = surface.getByLabel("Sync passphrase");
    await expect(field).toBeEnabled();
    await field.fill(passphrase);
    await surface.getByRole("button", { name: mobile ? "Unlock" : "Unlock sync", exact: true }).click();
    await expect(page.locator(settings)).toHaveAttribute("data-mode", "ready", { timeout: 30_000 });
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }

  test(`${platform} hides biometric unlock where the platform has none`, async ({ browser }) => {
    const { context, page, bridge } = await open(browser);
    try {
      await expect(page.locator(".sync-biometric")).toHaveCount(0);
      await relaunch(page);
      await expect(page.locator(settings)).toHaveAttribute("data-mode", "locked");
      await expect(page.locator(".sync-biometric")).toHaveCount(0);
      expect(bridge.biometricPrompts()).toEqual([]);
      expect(bridge.syncSettings().biometricUnlock).toBeUndefined();
    } finally {
      await context.close();
    }
  });

  test(`${platform} biometric unlock is off by default, unlocks the next session and deletes the key when turned off`, async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page, bridge } = await open(browser, "ready");
    try {
      const block = page.locator(machine);
      const toggle = block.getByRole("switch");
      await expect(block).toHaveAttribute("data-state", "off");
      await expect(block).toHaveAttribute("data-biometric", "off");
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(block.getByRole("status")).toHaveAttribute("aria-live", "polite");
      await expect(block).toContainText("Turning this off removes the stored key.");
      await expect(block).toContainText(mobile ? "knows the device passcode" : "knows the device password");
      // The system keychain enforces the check: no weaker-storage note.
      await expect(block).toHaveAttribute("data-keychain", "strong");
      await expect(block).not.toContainText("login keychain");
      await expect(block.getByRole("link")).toHaveCount(0);
      expect(bridge.biometricItem()).toBeUndefined();
      expect(bridge.syncSettings().biometricUnlock).toBeUndefined();

      await turnOn(page);
      await expect(block.getByRole("status")).toContainText("unlock is on for this device.");
      expect(bridge.biometricItem()).toMatch(item);
      expect(bridge.syncSettings()).toMatchObject({ enabled: true, biometricUnlock: true });
      expect(bridge.biometricPrompts()).toEqual([]);

      // The block stays inside its card and the page does not scroll sideways. On desktop it sits in the
      // full-width Devices card, so it stays short and the two top cards keep the heights they had.
      const card = (await page.locator(`${settings} ${mobile ? ".t3-sync-passphrase" : ".t3-sync-devices"}`).boundingBox())!;
      const box = (await block.boundingBox())!;
      if (!mobile) {
        expect(box.width).toBeGreaterThan(450);
        expect(box.height).toBeLessThan(150);
        await expect(page.locator(`${settings} .t3-sync-top-right .sync-biometric`)).toHaveCount(0);
      }
      expect(box.x).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
      expect(box.y + box.height).toBeLessThanOrEqual(card.y + card.height + 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      const control = (await toggle.boundingBox())!;
      expect(control.x + control.width).toBeLessThanOrEqual(card.x + card.width);

      // Next session: the prompt runs once by itself and sync is ready without the passphrase.
      bridge.pauseBiometricLoad();
      await relaunch(page);
      await expect(page.locator(settings)).toHaveAttribute("data-mode", "locked");
      await expect(page.locator(machine)).toHaveAttribute("data-state", "prompting");
      await expect(page.locator("#sync-status-passphrase")).toHaveCount(0);
      expect(bridge.biometricPrompts()).toEqual(["en"]);
      bridge.releaseBiometricLoad();
      await expect(page.locator(settings)).toHaveAttribute("data-mode", "ready", { timeout: 30_000 });
      expect(bridge.biometricPrompts()).toEqual(["en"]);
      // The locked sheet or popover closes by itself, as after a passphrase unlock.
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(page.locator("#sync-status-passphrase")).toHaveCount(0);
      await expect(page.locator(machine)).toHaveAttribute("data-state", "ready");
      await expect(page.locator(machine).getByRole("switch")).toHaveAttribute("aria-checked", "true");

      await page.locator(machine).getByRole("switch").click();
      await expect(page.locator(machine)).toHaveAttribute("data-state", "off");
      expect(bridge.biometricItem()).toBeUndefined();
      expect(bridge.syncSettings().biometricUnlock).toBeUndefined();
      expect(bridge.syncSettings().enabled).toBe(true);

      // With the switch off the next session asks for the passphrase and shows no prompt.
      await relaunch(page);
      await expect(page.locator(settings)).toHaveAttribute("data-mode", "locked");
      await expect(page.locator("#sync-status-passphrase")).toBeVisible();
      await expect(page.locator(".sync-biometric")).toHaveCount(0);
      expect(bridge.biometricPrompts()).toEqual(["en"]);
    } finally {
      bridge.releaseBiometricLoad();
      await context.close();
    }
  });

  test(`${platform} a cancelled prompt leaves the passphrase field and the button asks again`, async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page, bridge } = await open(browser, "ready");
    try {
      await turnOn(page);
      bridge.setBiometricLoadError("user_cancelled");
      bridge.pauseBiometricLoad();
      await relaunch(page);
      await expect(page.locator(machine)).toHaveAttribute("data-state", "prompting");
      await expect(page.locator("#sync-status-passphrase")).toHaveCount(0);
      bridge.releaseBiometricLoad();
      const block = lockedBlock(page);
      await expect(block).toHaveAttribute("data-state", "failed");
      await expect(block).toHaveAttribute("data-reason", "cancelled");
      await expect(block).toHaveAttribute("data-biometric", "on");
      await expect(block.getByRole("status")).toContainText("was cancelled. Enter the passphrase, or try again.");
      await expect(page.locator(settings)).toHaveAttribute("data-mode", "locked");
      await expect(page.locator("#sync-status-passphrase")).toBeVisible();
      await expect(page.locator(`${settings} #sync-passphrase`)).toBeEnabled();
      if (mobile) {
        // The sheet shows the reason between the passphrase field and its buttons, inside the screen.
        const sheet = page.getByRole("dialog");
        await expect(sheet.getByLabel("Sync passphrase")).toBeVisible();
        const reason = (await block.getByRole("status").boundingBox())!;
        expect(reason.x).toBeGreaterThanOrEqual(0);
        expect(reason.x + reason.width).toBeLessThanOrEqual(390);
        const unlock = (await sheet.getByRole("button", { name: "Unlock", exact: true }).boundingBox())!;
        expect(reason.y + reason.height).toBeLessThanOrEqual(unlock.y);
      }
      expect(bridge.biometricPrompts()).toHaveLength(1);
      expect(bridge.biometricItem()).toMatch(item);

      bridge.setBiometricLoadError("lockout");
      const button = block.getByRole("button", { name: /^Unlock with (Touch ID \/ Face ID|Face ID \/ Touch ID)$/ });
      await button.click();
      await expect(block).toHaveAttribute("data-reason", "lockout");
      await expect(block.getByRole("status")).toContainText("too many failed attempts");
      bridge.setBiometricLoadError("failed:-25308");
      await button.click();
      await expect(block.getByRole("status")).toContainText("(code -25308)");
      expect(bridge.syncSettings().biometricUnlock).toBe(true);

      bridge.setBiometricLoadError(undefined);
      await button.click();
      await expect(page.locator(settings)).toHaveAttribute("data-mode", "ready", { timeout: 30_000 });
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(bridge.biometricPrompts()).toHaveLength(4);
      await expect(page.locator(machine)).toHaveAttribute("data-state", "ready");
    } finally {
      bridge.releaseBiometricLoad();
      await context.close();
    }
  });

  test(`${platform} a missing or rejected key turns the switch off and the passphrase still unlocks`, async ({ browser }) => {
    test.setTimeout(180_000);
    const { context, page, bridge } = await open(browser, "ready");
    try {
      await turnOn(page);
      bridge.setBiometricItem(undefined);
      await relaunch(page);
      const block = lockedBlock(page);
      await expect(block).toHaveAttribute("data-reason", "missing");
      await expect(block).toHaveAttribute("data-biometric", "off");
      await expect(block.getByRole("button")).toHaveCount(0);
      await expect(block.getByRole("status")).toContainText("no longer on this device");
      expect(bridge.syncSettings().biometricUnlock).toBeUndefined();
      await unlockWithPassphrase(page);
      await expect(page.locator(machine)).toHaveAttribute("data-state", "off");

      // A key that the bucket header rejects is deleted from the keychain; the bucket is left alone.
      await turnOn(page);
      bridge.setBiometricItem(Buffer.alloc(32, 7).toString("base64"));
      await relaunch(page);
      await expect(lockedBlock(page)).toHaveAttribute("data-reason", "mismatch");
      await expect(lockedBlock(page).getByRole("status")).toContainText("does not match this bucket any more");
      expect(bridge.biometricItem()).toBeUndefined();
      expect(bridge.syncSettings().biometricUnlock).toBeUndefined();
      await expect(page.locator(settings)).toHaveAttribute("data-mode", "locked");
      await unlockWithPassphrase(page);
    } finally {
      await context.close();
    }
  });

  // The ad-hoc signed macOS build: the key is in the login keychain and Track3 asks for Touch ID itself.
  if (!mobile) test("desktop names the login keychain storage and keeps the key when macOS blocks it after an update", async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page, bridge } = await open(browser, "app-gated");
    try {
      const block = page.locator(machine);
      await expect(block).toHaveAttribute("data-keychain", "app-gated");
      await expect(block).toContainText("On this Mac the key is stored in the login keychain and the Touch ID check is enforced by Track3 itself, not by macOS.");
      await expect(block).toContainText("Other software running as your user could still read the key.");
      await expect(block.getByRole("link", { name: "Learn more" })).toHaveAttribute(
        "href", "https://github.com/domechn/track3/blob/master/docs/sync-biometric-unlock.md");
      await turnOn(page);
      await expect(block).toContainText("On this Mac the key is stored in the login keychain");

      // The note is longer than the usual row; it still stays inside the Devices card and the page width.
      const card = (await page.locator(`${settings} .t3-sync-devices`).boundingBox())!;
      const box = (await block.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
      expect(box.y + box.height).toBeLessThanOrEqual(card.y + card.height + 0.5);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

      // After an update macOS does not hand the key over: nothing is deleted and the passphrase unlocks.
      const stored = bridge.biometricItem();
      bridge.setBiometricLoadError("unreadable");
      await relaunch(page);
      await expect(page.locator(machine)).toHaveAttribute("data-reason", "unreadable");
      await expect(page.locator(machine)).toHaveAttribute("data-biometric", "on");
      await expect(page.locator(machine).getByRole("status")).toContainText(
        "macOS blocked access to the stored key after an update. Type the passphrase; turn the option off and on again to store it again.");
      await expect(page.locator(settings)).toHaveAttribute("data-mode", "locked");
      expect(bridge.biometricItem()).toBe(stored);
      expect(bridge.syncSettings().biometricUnlock).toBe(true);
      await unlockWithPassphrase(page);

      // Off and on again stores the key again.
      const toggle = page.locator(machine).getByRole("switch");
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await toggle.click();
      await expect(page.locator(machine)).toHaveAttribute("data-state", "off");
      expect(bridge.biometricItem()).toBeUndefined();
      await turnOn(page);
      expect(bridge.biometricItem()).toMatch(item);
    } finally {
      await context.close();
    }
  });

  test(`${platform} biometric unlock stays off when no biometrics are enrolled`, async ({ browser }) => {
    const { context, page, bridge } = await open(browser, "not-enrolled");
    try {
      const block = page.locator(machine);
      await block.getByRole("switch").click();
      await expect(block).toHaveAttribute("data-state", "failed");
      await expect(block).toHaveAttribute("data-reason", "not-enrolled");
      await expect(block.getByRole("switch")).toHaveAttribute("aria-checked", "false");
      await expect(block.getByRole("status")).toContainText("is not set up on this device");
      expect(bridge.biometricItem()).toBeUndefined();
      expect(bridge.syncSettings().biometricUnlock).toBeUndefined();
      await expect(page.locator(settings)).toHaveAttribute("data-mode", "ready");
    } finally {
      await context.close();
    }
  });

  test(`${platform} shows a failed store step and code and lets the switch retry`, async ({ browser }) => {
    const { context, page, bridge } = await open(browser, "ready");
    try {
      const block = page.locator(machine);
      const toggle = block.getByRole("switch");
      bridge.setBiometricStoreError("not_available:store:-25291");
      await toggle.click();
      await expect(block).toHaveAttribute("data-state", "failed");
      await expect(block).toHaveAttribute("data-reason", "unavailable");
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(block.getByRole("status")).toContainText(
        `${mobile ? "Face ID / Touch ID" : "Touch ID / Face ID"} unlock is not available (store step, code -25291).`,
      );
      expect(bridge.syncSettings().biometricUnlock).toBeUndefined();
      bridge.setBiometricStoreError(undefined);
      await toggle.click();
      await expect(block).toHaveAttribute("data-state", "ready");
      await expect(toggle).toHaveAttribute("aria-checked", "true");
    } finally {
      await context.close();
    }
  });
}
