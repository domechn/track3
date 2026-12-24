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

async function openOverview(page: Page, width: number, locale = "en") {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(new Date("2026-10-31T09:42:00Z"));
  await page.addInitScript(({ rows, locale }) => {
    localStorage.setItem("track3-ui-theme", "dark");
    localStorage.setItem("track3-ui-locale", locale);
    localStorage.setItem("track3-refresh-source-statuses", JSON.stringify(rows));
  }, { rows: sourceStatuses(), locale });
  await installTauriBridge(page, { fidelitySample: "full" });
  await page.goto("/#/overview");
  await expect(page.locator(".t3-hero-value")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[aria-busy='true']")).toHaveCount(0, { timeout: 30_000 });
}

async function expectAnchored(page: Page, trigger: Locator, dialog: Locator) {
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("data-anchored", "");
  await expect.poll(async () => {
    const [t, d, vw] = await Promise.all([trigger.boundingBox(), dialog.boundingBox(),
      page.evaluate(() => window.innerWidth)]);
    if (!t || !d) return "missing";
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

  test("auto-opened refresh progress anchors to the progress pill", async ({ page }) => {
    await page.addInitScript(() => {
      const tauri = (window as any).__TAURI_INTERNALS__;
      const original = tauri.invoke;
      tauri.invoke = async (cmd: string, args: unknown, options: unknown) => {
        if ((window as any).__holdRefresh && cmd === "plugin:http|fetch_send") {
          await new Promise((resolve) => setTimeout(resolve, 8000));
        }
        return original(cmd, args, options);
      };
    });
    await openOverview(page, 1280);
    await page.evaluate(() => { (window as any).__holdRefresh = true; });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const pill = page.locator(".t3-refresh-progress-pill");
    await expect(pill).toBeVisible({ timeout: 30_000 });
    await expectAnchored(page, pill, page.getByRole("alertdialog"));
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
});
