import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { installTauriBridge } from "./fidelity-desktop-scenes";

// Money in the coin page metric cards must always be shown whole: no ellipsis, no clipping.
const shots = process.env.TRACK3_SHOTS_DIR ?? join(homedir(), "two_shots");
const EXPAND = /展开侧边栏/;
const COLLAPSE = /收起侧边栏/;
const SIDEBAR_TOGGLE = /展开侧边栏|收起侧边栏/;
const widths = [800, 1000, 1001, 1100, 1280, 1440, 1600];

type Scenario = { name: string; currency: [string, string, string, number]; price: number };
const scenarios: Scenario[] = [
  // Price shown in the selected currency: 123,456,789,012.34 (and larger values for holdings and totals).
  { name: "cny-huge", currency: ["CNY", "Chinese yuan", "¥", 7.124], price: 123_456_789_012.34 },
  { name: "jpy-huge", currency: ["JPY", "Japanese yen", "¥", 151.32], price: 123_456_789_012.34 },
  { name: "krw-huge", currency: ["KRW", "South Korean won", "₩", 1380.5], price: 123_456_789_012.34 },
  // A sub-cent USD price renders with eight decimals.
  { name: "krw-tiny", currency: ["KRW", "South Korean won", "₩", 1380.5], price: 0.00001234 * 1380.5 },
  { name: "cny-owner", currency: ["CNY", "Chinese yuan", "¥", 7.124], price: 315_770.12 },
];

async function seed(page: Page, { currency, price }: Scenario) {
  await page.evaluate(async ({ currency, price }) => {
    const invoke = (window as any).__e2eInvoke;
    const run = (query: string, values: unknown[] = []) => invoke("plugin:sql|execute", { query, values });
    const [row] = await invoke("plugin:sql|select", {
      query: "SELECT price FROM assets_v2 WHERE symbol = 'BTC' ORDER BY createdAt DESC LIMIT 1", values: [] });
    const factor = price / currency[3] / row.price;
    await run("UPDATE assets_v2 SET price = price * ?, value = value * ? WHERE symbol = 'BTC'", [factor, factor]);
    await run("UPDATE transactions SET price = price * ? WHERE symbol = 'BTC'", [factor]);
    await run("DELETE FROM currency_rates WHERE currency = ?", [currency[0]]);
    await run("INSERT INTO currency_rates (currency, alias, symbol, rate, priority, updatedAt) VALUES (?, ?, ?, ?, 1, '2099-01-01T00:00:00.000Z')", currency);
    await run("DELETE FROM configuration WHERE id = 7");
    await run("INSERT INTO configuration (id, data) VALUES (7, ?)", [currency[0]]);
  }, { currency, price });
}

async function clippedMoney(page: Page) {
  return page.locator(".coin-fidelity .coin-fidelity-metric").evaluateAll((metrics) => metrics.flatMap((metric) =>
    [...metric.querySelectorAll<HTMLElement>("strong, small")].flatMap((text) => {
      const style = getComputedStyle(text);
      const bounds = text.getBoundingClientRect();
      const card = metric.getBoundingClientRect();
      const clipped = text.scrollWidth > text.clientWidth || style.textOverflow === "ellipsis"
        || bounds.right > card.right + 0.5 || bounds.left < card.left - 0.5;
      return clipped ? [`${text.textContent} (${text.scrollWidth}>${text.clientWidth}, ${style.textOverflow})`] : [];
    })));
}

for (const scenario of scenarios) {
  test(`coin metric cards show ${scenario.name} money whole from 800 to 1600px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.clock.setFixedTime(new Date("2026-10-31T09:41:00Z"));
    await page.addInitScript(() => {
      localStorage.setItem("track3-ui-theme", "dark");
      localStorage.setItem("track3-ui-locale", "zh");
    });
    await installTauriBridge(page, { fidelityDesktop: "full" });
    await seed(page, scenario);
    await page.goto("/#/coins/BTC");
    const hero = page.locator(".coin-fidelity-hero");
    const symbol = scenario.currency[2];
    const priceText = scenario.name === "krw-tiny" ? /^₩0\.0170353\d$/ : `${symbol}${scenario.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    await expect(hero.locator(".coin-fidelity-metric strong.primary")).toHaveText(priceText);
    await expect(page.locator(".coin-fidelity-chart-stats strong").first()).not.toHaveText("–");
    mkdirSync(shots, { recursive: true });
    for (const sidebar of ["collapsed", "expanded"] as const) {
      const toggle = page.getByRole("button", { name: SIDEBAR_TOGGLE });
      const expanded = !EXPAND.test(await toggle.getAttribute("aria-label") ?? "");
      if ((sidebar === "expanded") !== expanded) await toggle.click();
      await expect(toggle).toHaveAttribute("aria-label", sidebar === "expanded" ? COLLAPSE : EXPAND);
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        await expect.poll(() => clippedMoney(page), { message: `${sidebar} ${width}px` }).toEqual([]);
        if (width === 800 || width === 1280 || width === 1600) {
          await page.locator("#app-main-content").evaluate((element) => { element.scrollTop = 0; });
          await hero.screenshot({ path: join(shots, `coin-${scenario.name}-${sidebar}-${width}.png`), animations: "disabled" });
        }
      }
    }
  });
}
