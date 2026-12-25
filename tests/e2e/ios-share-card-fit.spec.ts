import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { installTauriBridge } from "./fidelity-scenes";

test.beforeEach(({}, info) => test.skip(info.project.name !== "mobile"));

const output = process.env.SHARE_SHOTS_DIR ?? "/tmp/track3-share-card";
const userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

async function choose(page: Page, group: string, option: string) {
  await page.getByRole("radiogroup", { name: group }).getByRole("radio", { name: option, exact: true }).click();
}

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 430, height: 932 }]) {
  test(`phone share sheet shows the whole zh CNY preview at ${viewport.width}x${viewport.height}`, async ({ browser }) => {
    test.setTimeout(120_000);
    mkdirSync(output, { recursive: true });
    const context = await browser.newContext({ viewport, userAgent, isMobile: true, hasTouch: true, colorScheme: "light", reducedMotion: "reduce", timezoneId: "UTC" });
    try {
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date("2026-10-31T12:00:00Z"));
      await page.addInitScript(() => { localStorage.setItem("track3-ui-theme", "light"); localStorage.setItem("track3-ui-locale", "zh"); });
      await installTauriBridge(page, { fidelitySample: "full" });
      await page.goto("/#/overview");
      await page.evaluate(async () => {
        const run = (query: string, values: unknown[] = []) => (window as any).__e2eInvoke("plugin:sql|execute", { query, values });
        await run("DELETE FROM currency_rates WHERE currency = 'CNY'");
        await run("INSERT INTO currency_rates (currency, alias, symbol, rate, priority, updatedAt) VALUES ('CNY', 'CNY', '¥', 10.48, 2, '2099-01-01T00:00:00.000Z')");
        await run("INSERT OR REPLACE INTO configuration (id, data) VALUES (7, 'CNY')");
      });
      await page.reload();
      await page.locator(".fd-overview-head").getByRole("button", { name: "分享" }).click();
      const sheet = page.getByRole("dialog", { name: "分享图片" });
      const layout = sheet.locator(".t3-share-layout");
      await expect(layout).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
      await expect(sheet.getByTestId("share-card-canvas")).toHaveAttribute("aria-label", /收益率/);
      for (const name of ["总价值", "盈亏金额", "每个币种的数量和价格"]) await sheet.getByRole("switch", { name }).click();
      for (const orientation of ["横版", "竖版"]) {
        await choose(page, "方向", orientation);
        await expect(sheet.getByTestId("share-card-canvas")).toHaveAttribute("aria-label", /总价值: ¥[\d,]+\.\d\d/);
        await expect(sheet.locator(".t3-share-preview")).toHaveAttribute("data-orientation", orientation === "横版" ? "landscape" : "portrait");
        await sheet.getByTestId("share-card-canvas").scrollIntoViewIfNeeded();
        const boxes = await page.evaluate(() => {
          const rect = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
          return { canvas: rect("[data-testid='share-card-canvas']"), preview: rect(".t3-share-preview"), viewport: { width: innerWidth, height: innerHeight } };
        });
        await page.screenshot({ path: `${output}/phone-sheet-${viewport.width}-${orientation === "横版" ? "landscape" : "portrait"}.png` });
        expect(boxes.canvas.left).toBeGreaterThanOrEqual(boxes.preview.left - 0.5);
        expect(boxes.canvas.right).toBeLessThanOrEqual(boxes.preview.right + 0.5);
        expect(boxes.canvas.left).toBeGreaterThanOrEqual(-0.5);
        expect(boxes.canvas.right).toBeLessThanOrEqual(boxes.viewport.width + 0.5);
        const ratio = orientation === "横版" ? 1600 / 900 : 1080 / 1350;
        expect(Math.abs(boxes.canvas.width / boxes.canvas.height - ratio)).toBeLessThan(0.02);
      }
    } finally {
      await context.close();
    }
  });
}
