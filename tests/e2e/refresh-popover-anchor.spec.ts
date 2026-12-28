import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { installTauriBridge } from "./fidelity-scenes";

// The source status popover opens under the trigger that opened it, not at the far right.
const MARGIN = 16;
const shotDir = process.env.POPOVER_SHOT_DIR;
const shotName = process.env.POPOVER_SHOT_NAME ?? "after";

function sourceStatuses() {
  return ["Binance", "OKX", "Ledger cold wallet"].map((label, index) => ({
    sourceId: `source:${index}`, label, kind: index < 2 ? "exchange" : "wallet",
    provider: index < 2 ? ["binance", "okx"][index] : "wallet",
    status: index === 1 ? "failed" : "ok", category: index === 1 ? "network" : undefined,
    detail: index === 1 ? "Source timed out" : undefined,
    startedAt: "2026-10-31T09:40:57.000Z", finishedAt: "2026-10-31T09:41:00.000Z",
    lastSuccessAt: "2026-10-30T21:14:00.000Z",
  }));
}

function tenSourceStatuses() {
  return Array.from({ length: 10 }, (_, index) => ({
    sourceId: `source:${index}`, label: `Source ${index + 1}`, kind: "exchange", provider: "binance",
    status: "ok", category: undefined, detail: undefined,
    startedAt: "2026-10-31T09:40:57.000Z", finishedAt: "2026-10-31T09:41:00.000Z",
    lastSuccessAt: "2026-10-30T21:14:00.000Z",
  }));
}

// Every HTTP request of the refresh waits, so the refresh runs for several seconds.
async function holdRefresh(page: Page, delay = 6000) {
  await page.addInitScript((delay) => {
    const tauri = (window as any).__TAURI_INTERNALS__;
    const original = tauri.invoke;
    tauri.invoke = async (cmd: string, args: unknown, options: unknown) => {
      if ((window as any).__holdRefresh && cmd === "plugin:http|fetch_send") {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      return original(cmd, args, options);
    };
  }, delay);
}

// Reads the popover and trigger rects in the page every 150 ms until the progress pill is gone.
async function sampleUntilDone(page: Page) {
  return page.evaluate(async (margin) => {
    const samples: string[] = [];
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const pill = document.querySelector(".t3-refresh-progress-pill");
      const trigger = document.querySelector(".t3-refresh-source-trigger");
      const dialog = document.querySelector("[role='alertdialog']");
      if (!pill) break;
      if (!trigger || !dialog) samples.push("missing");
      else {
        const t = trigger.getBoundingClientRect();
        const d = dialog.getBoundingClientRect();
        const left = Math.min(Math.max(t.left, margin), window.innerWidth - margin - d.width);
        samples.push(Math.abs(d.left - left) <= 1 && d.top >= t.bottom && d.top <= t.bottom + 12
          ? "ok" : `popover ${Math.round(d.left)},${Math.round(d.top)} trigger ${Math.round(t.left)},${Math.round(t.bottom)} (${pill.textContent})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return samples;
  }, MARGIN);
}

async function openOverview(page: Page, width: number, locale = "en", rows = sourceStatuses(),
  bridge: Parameters<typeof installTauriBridge>[1] = {}) {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(new Date("2026-10-31T09:42:00Z"));
  await page.addInitScript(({ rows, locale }) => {
    localStorage.setItem("track3-ui-theme", "dark");
    localStorage.setItem("track3-ui-locale", locale);
    localStorage.setItem("track3-refresh-source-statuses", JSON.stringify(rows));
  }, { rows, locale });
  await installTauriBridge(page, { fidelitySample: "full", ...bridge });
  await page.goto("/#/overview");
  await expect(page.locator(".t3-hero-value")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[aria-busy='true']")).toHaveCount(0, { timeout: 30_000 });
}

async function expectAnchored(page: Page, trigger: Locator, dialog: Locator, midRefresh = false) {
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("data-anchored", "");
  await expect.poll(async () => {
    const [t, d, vw] = await Promise.all([trigger.boundingBox(), dialog.boundingBox(),
      page.evaluate(() => window.innerWidth)]);
    if (!t || !d) return "missing";
    if (midRefresh && !await page.locator(".t3-refresh-progress-pill").isVisible()) return "refresh already finished";
    const left = Math.min(Math.max(t.x, MARGIN), vw - MARGIN - d.width);
    if (Math.abs(d.x - left) > 1) return `left ${d.x} != ${left} (trigger ${t.x})`;
    if (d.y < t.y + t.height || d.y > t.y + t.height + 12) return `top ${d.y} not just under ${t.y + t.height}`;
    if (d.x + d.width > vw - MARGIN + 1) return "overflows right";
    return "ok";
  }).toBe("ok");
}

test.describe("refresh popover anchor", () => {
  test.beforeEach(({}, testInfo) => { test.skip(testInfo.project.name !== "desktop"); });
  test.use({ colorScheme: "dark", reducedMotion: "reduce", timezoneId: "UTC" });

  for (const width of [1024, 1280, 1600]) {
    test(`source status popover opens under its trigger at ${width}px`, async ({ page }) => {
      await openOverview(page, width);
      const trigger = page.locator(".t3-refresh-source-trigger");
      await expect(trigger).toBeVisible();
      await trigger.click();
      const dialog = page.getByRole("alertdialog");
      await expectAnchored(page, trigger, dialog);
      const t = (await trigger.boundingBox())!;
      const d = (await dialog.boundingBox())!;
      if (t.x >= MARGIN && t.x + d.width <= width - MARGIN) expect(Math.abs(d.x - t.x)).toBeLessThanOrEqual(1);
      const maxHeight = await dialog.evaluate((node) => parseFloat(getComputedStyle(node).maxHeight));
      expect(d.y + maxHeight).toBeLessThanOrEqual(900 - MARGIN + 1);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });
  }

  test("popover stays under the trigger when the window resizes", async ({ page }) => {
    await openOverview(page, 1600);
    const trigger = page.locator(".t3-refresh-source-trigger");
    await trigger.click();
    const dialog = page.getByRole("alertdialog");
    await expectAnchored(page, trigger, dialog);
    await page.setViewportSize({ width: 1100, height: 700 });
    await expectAnchored(page, trigger, dialog);
  });

  // During a refresh the status trigger shows progress, and the popover must stay under it, not under the
  // progress pill that replaces Refresh on the right.
  for (const width of [1280, 1600]) {
    test(`popover opened by Refresh stays under the status trigger for the whole refresh at ${width}px`, async ({ page }) => {
      test.setTimeout(90_000);
      await holdRefresh(page);
      await openOverview(page, width, "en", tenSourceStatuses());
      await page.evaluate(() => { (window as any).__holdRefresh = true; });
      await page.getByRole("button", { name: "Refresh", exact: true }).click();
      const trigger = page.locator(".t3-refresh-source-trigger");
      const dialog = page.getByRole("alertdialog");
      await expect(page.locator(".t3-refresh-progress-pill")).toBeVisible({ timeout: 30_000 });
      await expect(dialog).toBeVisible();
      // Sample until the refresh finishes: every sample must be under the trigger.
      const samples = await sampleUntilDone(page);
      expect(samples.length).toBeGreaterThan(2);
      expect(samples.filter((sample) => sample !== "ok")).toEqual([]);
      await expect(page.locator(".t3-refresh-progress-pill")).toHaveCount(0);
      await expectAnchored(page, trigger, dialog);
    });
  }

  test("reopening mid-refresh from the status trigger or the progress pill anchors to the trigger", async ({ page }) => {
    test.setTimeout(90_000);
    await holdRefresh(page, 15_000);
    await openOverview(page, 1600, "en", tenSourceStatuses());
    await page.evaluate(() => { (window as any).__holdRefresh = true; });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const trigger = page.locator(".t3-refresh-source-trigger");
    const pill = page.locator(".t3-refresh-progress-pill");
    const dialog = page.getByRole("alertdialog");
    await expect(pill).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await trigger.click();
    await expectAnchored(page, trigger, dialog, true);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await pill.click();
    await expectAnchored(page, trigger, dialog, true);
    await page.setViewportSize({ width: 1180, height: 760 });
    await expectAnchored(page, trigger, dialog, true);
  });

  test("popover after preflight confirm anchors to the status trigger", async ({ page }) => {
    await holdRefresh(page);
    await openOverview(page, 1280, "en", tenSourceStatuses(), { preflightExhaustedFixture: true });
    await page.evaluate(() => { (window as any).__holdRefresh = true; });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const preflight = page.getByRole("alertdialog", { name: "Refresh limit" });
    await expect(preflight).toBeVisible({ timeout: 30_000 });
    await preflight.getByRole("button", { name: "Continue refresh" }).click();
    await expect(page.locator(".t3-refresh-progress-pill")).toBeVisible({ timeout: 30_000 });
    await expectAnchored(page, page.locator(".t3-refresh-source-trigger"), page.getByRole("alertdialog"), true);
  });

  test("toast Details action anchors to the status trigger", async ({ page }) => {
    await page.addInitScript(() => {
      const tauri = (window as any).__TAURI_INTERNALS__;
      const original = tauri.invoke;
      tauri.invoke = async (cmd: string, args: any, options: unknown) => {
        if ((window as any).__failRefresh && cmd === "plugin:http|fetch_send") throw new Error("offline");
        return original(cmd, args, options);
      };
    });
    await openOverview(page, 1600, "en", tenSourceStatuses());
    await page.evaluate(() => { (window as any).__failRefresh = true; });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(page.getByRole("alertdialog", { name: "Refresh finished" })).toBeVisible({ timeout: 45_000 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    const details = page.getByRole("button", { name: "Details" });
    await expect(details).toBeVisible();
    await details.click();
    await expectAnchored(page, page.locator(".t3-refresh-source-trigger"), dialog);
  });

  test("zh dark capture at 1600", async ({ page }) => {
    test.skip(!shotDir, "set POPOVER_SHOT_DIR to capture");
    mkdirSync(shotDir!, { recursive: true });
    await openOverview(page, 1600, "zh");
    await page.locator(".t3-refresh-source-trigger").click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${shotDir}/refresh-popover-1600-zh-dark-${shotName}.png`, animations: "disabled" });
  });

  test("zh dark capture at 1600 mid-refresh", async ({ page }) => {
    test.skip(!shotDir, "set POPOVER_SHOT_DIR to capture");
    mkdirSync(shotDir!, { recursive: true });
    await holdRefresh(page, 15_000);
    await openOverview(page, 1600, "zh", tenSourceStatuses());
    await page.evaluate(() => { (window as any).__holdRefresh = true; });
    await page.locator(".t3-refresh-button").click();
    await expect(page.locator(".t3-refresh-progress-pill")).toContainText("个完成", { timeout: 30_000 });
    await expectAnchored(page, page.locator(".t3-refresh-source-trigger"), page.getByRole("alertdialog"), true);
    await page.screenshot({ path: `${shotDir}/refresh-popover-1600-zh-dark-midrefresh-${shotName}.png`, animations: "disabled" });
  });
});
