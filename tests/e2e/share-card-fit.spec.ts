import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { installTauriBridge } from "./fidelity-scenes";

const output = process.env.SHARE_SHOTS_DIR ?? "/tmp/track3-share-card";

async function choose(page: Page, group: string, option: string) {
  await page.getByRole("radiogroup", { name: group }).getByRole("radio", { name: option, exact: true }).click();
}

async function useCny(page: Page) {
  await page.evaluate(async () => {
    const run = (query: string, values: unknown[] = []) => (window as any).__e2eInvoke("plugin:sql|execute", { query, values });
    await run("DELETE FROM currency_rates WHERE currency = 'CNY'");
    await run("INSERT INTO currency_rates (currency, alias, symbol, rate, priority, updatedAt) VALUES ('CNY', 'CNY', '¥', 10.48, 2, '2099-01-01T00:00:00.000Z')");
    await run("INSERT OR REPLACE INTO configuration (id, data) VALUES (7, 'CNY')");
  });
}

// Owner report: zh, CNY, landscape; the preview was cut off on the right. Every option on.
for (const [width, height] of [[1024, 768], [1180, 820], [1280, 800], [1280, 600], [1600, 900]]) {
  test(`desktop share dialog shows the whole zh CNY preview at ${width}x${height}`, async ({ browser }, testInfo) => {
    test.setTimeout(120_000);
    test.skip(testInfo.project.name !== "desktop");
    mkdirSync(output, { recursive: true });
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: "light", reducedMotion: "reduce", timezoneId: "UTC" });
    try {
      const page = await context.newPage();
      await page.clock.setFixedTime(new Date("2026-10-31T09:41:00Z"));
      await page.addInitScript(() => { localStorage.setItem("track3-ui-theme", "light"); localStorage.setItem("track3-ui-locale", "zh"); });
      const bridge = await installTauriBridge(page, { fidelitySample: "full" });
      await page.goto("/#/overview");
      await useCny(page);
      await page.reload();
      await expect(page.locator(".t3-hero-value")).toContainText("¥", { timeout: 30_000 });
      await page.locator("aside.t3-desktop-rail").getByRole("button", { name: "分享", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "分享图片" });
      const layout = dialog.locator(".t3-share-layout");
      await expect(layout).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
      for (const name of ["总价值", "盈亏金额", "每个币种的数量和价格"]) await dialog.getByRole("switch", { name }).click();
      await choose(page, "持仓", "前 10");
      await choose(page, "图表", "条形");
      const canvas = dialog.getByTestId("share-card-canvas");
      await expect(canvas).toHaveAttribute("aria-label", /总价值: ¥[\d,]+\.\d\d/);
      for (const orientation of ["横版", "竖版"]) {
        await choose(page, "方向", orientation);
        await expect(dialog.locator(".t3-share-preview")).toHaveAttribute("data-orientation", orientation === "横版" ? "landscape" : "portrait");
        const boxes = await page.evaluate(() => {
          const rect = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
          return { canvas: rect("[data-testid='share-card-canvas']"), preview: rect(".t3-share-preview"), dialog: rect(".t3-share-dialog"), viewport: { width: innerWidth, height: innerHeight } };
        });
        const name = `${width}x${height}-${orientation === "横版" ? "landscape" : "portrait"}`;
        await page.screenshot({ path: `${output}/dialog-${name}.png` });
        await dialog.getByRole("button", { name: "保存 PNG" }).click();
        await expect(layout).toHaveAttribute("data-action", "exported");
        writeFileSync(`${output}/dialog-export-${name}.png`, bridge.lastPng()!.bytes);
        // Scaled, not cropped: the shown box keeps the card's aspect ratio.
        const ratio = orientation === "横版" ? 1600 / 900 : 1080 / 1350;
        const shown = { width: boxes.canvas.right - boxes.canvas.left, height: boxes.canvas.bottom - boxes.canvas.top };
        expect(Math.abs(shown.width / shown.height - ratio)).toBeLessThan(0.02);
        expect(shown.width).toBeGreaterThan(150);
        const tolerance = 0.5;
        expect(boxes.canvas.left).toBeGreaterThanOrEqual(boxes.preview.left - tolerance);
        expect(boxes.canvas.right).toBeLessThanOrEqual(boxes.preview.right + tolerance);
        expect(boxes.canvas.top).toBeGreaterThanOrEqual(boxes.preview.top - tolerance);
        expect(boxes.canvas.bottom).toBeLessThanOrEqual(boxes.preview.bottom + tolerance);
        expect(boxes.preview.right).toBeLessThanOrEqual(boxes.dialog.right + tolerance);
        expect(boxes.preview.bottom).toBeLessThanOrEqual(boxes.dialog.bottom + tolerance);
        expect(boxes.dialog.left).toBeGreaterThanOrEqual(-tolerance);
        expect(boxes.dialog.right).toBeLessThanOrEqual(boxes.viewport.width + tolerance);
        expect(boxes.dialog.bottom).toBeLessThanOrEqual(boxes.viewport.height + tolerance);
      }
    } finally {
      await context.close();
    }
  });
}

test("Share card renderer draws large CNY/JPY/VND amounts in full with real fonts", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(testInfo.project.name !== "desktop");
  mkdirSync(output, { recursive: true });
  await page.goto("/");
  const cases = await page.evaluate(async () => {
    const model = await import("/src/components/share-card/model.ts" as string);
    const exporter = await import("/src/components/share-card/export.ts" as string);
    const en = (await import("/src/i18n/locales/en.json" as string)).default;
    const zh = (await import("/src/i18n/locales/zh.json" as string)).default;
    const drawn: string[] = [];
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text: string, ...rest: [number, number, number?]) {
      drawn.push(String(text));
      return original.call(this, text, ...rest);
    };
    const symbols = ["BTC", "ETH", "SOL", "BNB", "USDT", "AAPL", "NVDA", "DOGE", "XRP", "ADA", "VERYLONGTOKENNAME"];
    const amounts = [
      { name: "cny", currency: { currency: "CNY", alias: "CNY", symbol: "¥", rate: 1 }, total: 8_003_959.12, pnl: 363_042.71 },
      { name: "huge", currency: { currency: "VND", alias: "VND", symbol: "₫", rate: 1 }, total: 123_456_789_012.34, pnl: -12_345_678_901.23 },
    ];
    const out: { name: string; data: string; missing: string[]; ellipsised: string[] }[] = [];
    for (const amount of amounts) for (const locale of ["en", "zh"]) for (const orientation of ["landscape", "portrait"]) for (const allocationStyle of ["pie", "bars"]) {
      const dict = locale === "zh" ? zh : en;
      const holdings = symbols.map((symbol, index) => ({ key: `crypto:${symbol}`, symbol, assetType: "crypto", amount: 1234.5678 / (index + 1),
        value: amount.total * 0.3 / (index + 1), percentage: 30 / (index + 1) }));
      const coins = Object.fromEntries(symbols.map((symbol, index) => [`crypto:${symbol}`, { percentage: index % 2 ? -98.76 : 1234.56, value: (index % 2 ? -1 : 1) * amount.pnl / 3 / (index + 1) }]));
      const card = model.buildShareCardModel({
        input: { holdings, totalValue: amount.total, partial: false, asOf: new Date(2026, 9, 31), returns: { status: "ok", percentage: 4.75, pnl: amount.pnl, coins } },
        options: { ...model.defaultShareOptions("light", orientation), topN: 10, showTotal: true, showPnl: true, showCoinDetails: true, allocationStyle },
        currency: amount.currency, quoteColor: "green-up-red-down", t: (key: string) => dict[key] ?? key, locale,
      });
      drawn.length = 0;
      const blob: Blob = await exporter.renderShareCardBlob(card);
      const numbers = [card.asOf, ...card.metrics.map((metric: any) => metric.value),
        ...card.rows.flatMap((row: any) => [row.share, row.returnText, row.pnlText, row.details])].filter(Boolean);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      out.push({ name: `render-${amount.name}-${locale}-${orientation}-${allocationStyle}`, data: btoa(binary),
        missing: numbers.filter((text: string) => !drawn.includes(text)), ellipsised: drawn.filter((text) => /\d/.test(text) && text.includes("…")) });
    }
    CanvasRenderingContext2D.prototype.fillText = original;
    return out;
  });
  for (const item of cases) {
    writeFileSync(`${output}/${item.name}.png`, Buffer.from(item.data, "base64"));
    expect(item.missing, item.name).toEqual([]);
    expect(item.ellipsised, item.name).toEqual([]);
  }
});
