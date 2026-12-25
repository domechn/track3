import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { installTauriBridge } from "./fidelity-scenes";

// Screenshots of the generated PNG; set SHARE_SHOTS_DIR to keep them somewhere else.
const output = process.env.SHARE_SHOTS_DIR ?? "/tmp/track3-share-card";
// Wallet names, addresses and exchange accounts seeded by the fidelity sample.
const sourceStrings = ["Ledger cold wallet", "bc1qfidelityledgerwallet", "0x4f", "Binance", "OKX", "Interactive Brokers", "wallet"];
const money = /[$¥€£₩]\s?\d/;

async function recordCanvasText(page: Page) {
  await page.addInitScript(() => {
    const texts: string[] = [];
    (window as any).__shareTexts = texts;
    const original = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text: string, ...rest: [number, number, number?]) {
      texts.push(String(text));
      return original.call(this, text, ...rest);
    };
  });
}

const drawnTexts = (page: Page) => page.evaluate(() => [...new Set((window as any).__shareTexts as string[])]);
const clearTexts = (page: Page) => page.evaluate(() => { ((window as any).__shareTexts as string[]).length = 0; });

async function choose(page: Page, group: string, option: string) {
  await page.getByRole("radiogroup", { name: group }).getByRole("radio", { name: option, exact: true }).click();
}

test("Sidebar share image keeps money off by default, hides sources and exports a PNG", async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  test.skip(testInfo.project.name !== "desktop");
  mkdirSync(output, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: "dark", reducedMotion: "reduce", timezoneId: "UTC" });
  try {
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date("2026-10-31T09:41:00Z"));
    await page.addInitScript(() => localStorage.setItem("track3-ui-theme", "dark"));
    await recordCanvasText(page);
    const bridge = await installTauriBridge(page, { fidelitySample: "full" });
    await page.goto("/#/overview");
    await expect(page.locator(".t3-hero-value")).toContainText("$", { timeout: 30_000 });
    await expect(page.locator("[aria-busy='true']")).toHaveCount(0, { timeout: 30_000 });
    await page.locator("aside.t3-desktop-rail").getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Share image" });
    const layout = dialog.locator(".t3-share-layout");
    await expect(layout).toHaveAttribute("data-state", "ready", { timeout: 30_000 });

    // Defaults: allocation and return on, every money option off.
    for (const name of ["Total value", "Profit/loss amount", "Per-coin amount and price"]) {
      await expect(dialog.getByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
    }
    await expect(dialog.getByRole("switch", { name: "Allocation percentages" })).toHaveAttribute("aria-checked", "true");
    await expect(dialog.getByRole("switch", { name: "Return %" })).toHaveAttribute("aria-checked", "true");
    const canvas = dialog.getByTestId("share-card-canvas");
    await expect(canvas).toHaveAttribute("aria-label", /Return · 30D: (?:[+−]\d|—)/);
    const hiddenAlt = await canvas.getAttribute("aria-label");
    expect(hiddenAlt).not.toMatch(money);
    for (const text of sourceStrings) expect(hiddenAlt).not.toContain(text);
    await expect.poll(async () => (await drawnTexts(page)).some((text) => text === "track3.dev")).toBe(true);
    const hiddenTexts = await drawnTexts(page);
    expect(hiddenTexts).toContain("Track3 · Built by AckaLabs");
    for (const text of hiddenTexts) {
      expect(text).not.toMatch(money);
      for (const source of sourceStrings) expect(text).not.toContain(source);
    }

    const capture = async (name: string) => {
      await dialog.getByRole("button", { name: "Save PNG" }).click();
      await expect(layout).toHaveAttribute("data-action", "exported");
      const png = bridge.lastPng();
      expect(png?.path).toMatch(/\/track3-share-\d{4}-\d{2}-\d{2}\.png$/);
      expect(png!.bytes.subarray(1, 4).toString("ascii")).toBe("PNG");
      writeFileSync(`${output}/${name}.png`, png!.bytes);
    };
    for (const theme of ["Dark", "Light"]) {
      await choose(page, "Theme", theme);
      for (const orientation of ["Portrait", "Landscape"]) {
        await choose(page, "Orientation", orientation);
        await capture(`desktop-${theme.toLowerCase()}-${orientation.toLowerCase()}-money-hidden`);
      }
    }

    // Money shown: all three switches plus bars and the top 10 list.
    for (const name of ["Total value", "Profit/loss amount", "Per-coin amount and price"]) await dialog.getByRole("switch", { name }).click();
    await choose(page, "Holdings", "Top 10");
    await choose(page, "Chart", "Bars");
    await clearTexts(page);
    await expect(canvas).toHaveAttribute("aria-label", /Total value: \$[\d,]+\.\d\d/);
    for (const text of sourceStrings) expect(await canvas.getAttribute("aria-label")).not.toContain(text);
    for (const theme of ["Dark", "Light"]) {
      await choose(page, "Theme", theme);
      for (const orientation of ["Portrait", "Landscape"]) {
        await choose(page, "Orientation", orientation);
        await capture(`desktop-${theme.toLowerCase()}-${orientation.toLowerCase()}-money-shown`);
      }
    }
    for (const text of await drawnTexts(page)) for (const source of sourceStrings) expect(text).not.toContain(source);
    await choose(page, "Chart", "Pie");
    for (const [theme, orientation] of [["Dark", "Portrait"], ["Light", "Landscape"]]) {
      await choose(page, "Theme", theme);
      await choose(page, "Orientation", orientation);
      await capture(`desktop-${theme.toLowerCase()}-${orientation.toLowerCase()}-money-shown-pie`);
    }

    // Hand-picked coins, including the sample's losing positions, merge the rest into Others.
    await choose(page, "Holdings", "Pick");
    const picker = dialog.getByRole("group", { name: "Coins on the card" });
    const chips = picker.getByRole("button");
    const count = await chips.count();
    expect(count).toBeGreaterThan(3);
    for (let index = 0; index < count; index++) {
      if (await chips.nth(index).getAttribute("aria-pressed") === "true") await chips.nth(index).click();
    }
    await chips.nth(count - 1).click();
    await chips.nth(count - 2).click();
    await expect(canvas).toHaveAttribute("aria-label", /Others \(\d+\)/);
    await choose(page, "Range", "All");
    await expect(canvas).toHaveAttribute("aria-label", /Return · All: (?:[+−]\d|—)/);
    await capture("desktop-light-landscape-picked");
    await choose(page, "Orientation", "Portrait");
    await capture("desktop-light-portrait-picked");

    // Reopening resets every money option to off.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.locator("aside.t3-desktop-rail").getByRole("button", { name: "Share", exact: true }).click();
    await expect(layout).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    for (const name of ["Total value", "Profit/loss amount", "Per-coin amount and price"]) {
      await expect(dialog.getByRole("switch", { name })).toHaveAttribute("aria-checked", "false");
    }
    await page.screenshot({ path: `${output}/desktop-dialog.png` });
  } finally {
    await context.close();
  }
});

test("Share card renderer lays out edge cases: eleven rows, Chinese labels and missing returns", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(testInfo.project.name !== "desktop");
  mkdirSync(output, { recursive: true });
  await page.goto("/");
  const cases = await page.evaluate(async () => {
    const model = await import("/src/components/share-card/model.ts" as string);
    const exporter = await import("/src/components/share-card/export.ts" as string);
    const en = (await import("/src/i18n/locales/en.json" as string)).default;
    const zh = (await import("/src/i18n/locales/zh.json" as string)).default;
    const symbols = ["BTC", "ETH", "SOL", "BNB", "USDT", "AAPL", "NVDA", "DOGE", "LUNA", "XRP", "ADA", "TRX", "VERYLONGTOKENNAME"];
    const holdings = symbols.map((symbol, index) => ({ key: `crypto:${symbol}`, symbol, assetType: "crypto", amount: 1234.5678 / (index + 1),
      value: 100_000 / (index + 1), percentage: 100 / (index + 1) / 3.18 }));
    const coins = Object.fromEntries(symbols.map((symbol, index) => [`crypto:${symbol}`, { percentage: index % 3 === 1 ? -12.34 * index : 3.21 * index, value: (index % 3 === 1 ? -1 : 1) * 987.65 * index }]));
    const base = { holdings, totalValue: 318_000, partial: false, asOf: new Date(2026, 11, 23) };
    const variants = [
      { name: "edge-dark-landscape-eleven-rows-money", locale: "en", input: { ...base, returns: { status: "ok", percentage: -3.21, pnl: -10_234.56, coins } },
        options: { theme: "dark", orientation: "landscape", topN: 10, showTotal: true, showPnl: true, showCoinDetails: true, allocationStyle: "bars" } },
      { name: "edge-light-portrait-eleven-rows-money", locale: "en", input: { ...base, returns: { status: "ok", percentage: -3.21, pnl: -10_234.56, coins } },
        options: { theme: "light", orientation: "portrait", topN: 10, showTotal: true, showPnl: true, showCoinDetails: true } },
      { name: "edge-dark-portrait-zh-history-missing", locale: "zh", input: { ...base, partial: true, returns: { status: "unavailable", reason: "history" } },
        options: { theme: "dark", orientation: "portrait", range: "1Y", showPnl: true } },
      { name: "edge-light-landscape-zh-cost-basis-missing", locale: "zh", input: { ...base, returns: { status: "unavailable", reason: "costBasis", coins, pnl: null } },
        options: { theme: "light", orientation: "landscape", topN: 3, allocationStyle: "bars" } },
      { name: "edge-light-portrait-nothing-but-holdings", locale: "en", input: { ...base, returns: { status: "loading" } },
        options: { theme: "light", orientation: "portrait", showReturn: false, showAllocation: false } },
    ];
    const out: { name: string; data: string; alt: string }[] = [];
    for (const variant of variants) {
      const dict = variant.locale === "zh" ? zh : en;
      const card = model.buildShareCardModel({
        input: variant.input, options: { ...model.defaultShareOptions("dark", "portrait"), ...variant.options },
        currency: { currency: "USD", alias: "USD", symbol: "$", rate: 1 }, quoteColor: "green-up-red-down", t: (key: string) => dict[key] ?? key, locale: variant.locale,
      });
      const blob: Blob = await exporter.renderShareCardBlob(card);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      out.push({ name: variant.name, data: btoa(binary), alt: card.altText });
    }
    return out;
  });
  for (const item of cases) writeFileSync(`${output}/${item.name}.png`, Buffer.from(item.data, "base64"));
  expect(cases.find((item) => item.name.includes("history-missing"))!.alt).toContain("收益率 · 1年: — (此区间历史数据不足)");
  expect(cases.find((item) => item.name.includes("cost-basis"))!.alt).toContain("收益率 · 30天: — (部分币种缺少成本)");
  for (const item of cases.filter((entry) => !entry.name.includes("money"))) expect(item.alt).not.toMatch(money);
});

// The Share action lives in the sidebar footer, above Settings, on every page; it is not on the Overview header.
test("desktop sidebar Share opens the same card from another page, collapsed and expanded", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(testInfo.project.name !== "desktop");
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: "light", reducedMotion: "reduce", timezoneId: "UTC" });
  try {
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date("2026-10-31T09:41:00Z"));
    await page.addInitScript(() => localStorage.setItem("track3-ui-theme", "light"));
    await installTauriBridge(page, { fidelitySample: "full" });
    await page.goto("/#/overview");
    await expect(page.locator(".t3-hero-value")).toContainText("$", { timeout: 30_000 });
    await expect(page.locator(".t3-overview-heading").getByRole("button", { name: "Share" })).toHaveCount(0);
    await page.locator("aside.t3-desktop-rail").getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Share image" });
    await expect(dialog.locator(".t3-share-layout")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    await dialog.getByRole("switch", { name: "Total value" }).click();
    const overviewAlt = await dialog.getByTestId("share-card-canvas").getAttribute("aria-label");
    expect(overviewAlt).toMatch(/Total value: \$[\d,]+\.\d\d/);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    for (const [route, expand] of [["/#/history", false], ["/#/summary", true]] as const) {
      await page.goto(route);
      await expect(page.locator("[data-boot-state='ready']")).toHaveCount(1, { timeout: 30_000 });
      const rail = page.locator("aside.t3-desktop-rail");
      if (expand) await rail.getByRole("button", { name: "Expand sidebar" }).click();
      const share = rail.getByRole("button", { name: "Share", exact: true });
      await expect(share).toHaveAttribute("data-state", "ready");
      // Footer order: Share sits directly above Settings.
      const order = await rail.locator(".t3-rail-footer").evaluate((footer) =>
        [...footer.querySelectorAll(".t3-nav-item:not([aria-hidden='true'])")].map((item) => item.getAttribute("aria-label") ?? item.textContent?.trim()));
      expect(order.slice(-2)).toEqual(["Share", "Settings"]);
      if (expand) await expect(share).toHaveText("Share");
      await share.click();
      await expect(dialog.locator(".t3-share-layout")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
      await dialog.getByRole("switch", { name: "Total value" }).click();
      await expect(dialog.getByTestId("share-card-canvas")).toHaveAttribute("aria-label", overviewAlt!);
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
    }
  } finally {
    await context.close();
  }
});

test("desktop sidebar Share is unavailable and says why when there is no data", async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(testInfo.project.name !== "desktop");
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: "reduce", timezoneId: "UTC" });
  try {
    const page = await context.newPage();
    await installTauriBridge(page, { emptyPortfolio: true });
    await page.goto("/#/settings");
    await expect(page.locator("[data-boot-state='empty']")).toHaveCount(1, { timeout: 30_000 });
    const share = page.locator("aside.t3-desktop-rail").getByRole("button", { name: "Share", exact: true });
    await expect(share).toHaveAttribute("data-state", "empty");
    await expect(share).toHaveAttribute("aria-disabled", "true");
    await expect(share).toHaveAccessibleDescription("Nothing to share yet. Add a source and refresh first.");
    await share.hover();
    await expect(page.getByRole("tooltip")).toContainText("Nothing to share yet.");
    // Playwright treats aria-disabled as disabled; force the click to prove it does nothing.
    await share.click({ force: true });
    await expect(page.getByRole("dialog", { name: "Share image" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
