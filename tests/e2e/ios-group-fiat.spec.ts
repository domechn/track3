import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { installTauriBridge } from "./tauri-bridge";

// "Combine fiat into USD" on iPhone and iPad: next to the stablecoin switch, off by default,
// display only. Screenshots go to GROUP_FIAT_SHOTS_DIR.
test.use({
  isMobile: true,
  hasTouch: true,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
});

const output = process.env.GROUP_FIAT_SHOTS_DIR ?? "test-results/group-fiat";
const copy = {
  en: { label: "Combine fiat into USD", stable: "Group USD stablecoins", cash: "Fiat cash" },
  zh: { label: "合并法币为美元", stable: "合并 USD 稳定币", cash: "法币现金" },
} as const;

async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${output}/${name}.png`, animations: "disabled" });
}

// Same-document hash changes, as the app's own links do (page.goto with only a new hash can
// leave the current route mounted).
async function go(page: Page, hash: string) {
  await page.evaluate((next) => { location.hash = next; }, hash);
  await expect(page).toHaveURL(new RegExp(`${hash.replace(/[?]/g, "\\?")}$`));
}

const switchNamed = (page: Page, name: string) => page.getByRole("switch", { name, exact: true });

test("iPhone combines fiat cash into one USD row and leaves stored data unchanged", async ({ page }) => {
  mkdirSync(output, { recursive: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const bridge = await installTauriBridge(page, { groupFiatFixture: true });
  const stored = bridge.dumpDatabase([{ table: "configuration", where: "id = 12" }]);
  const general = bridge.generalConfiguration();
  const rows = page.locator(".fd-overview-holdings .fd-overview-row");
  const symbols = () => rows.locator("b").allTextContents();

  await page.goto("/#/overview");
  await expect.poll(symbols, { timeout: 30_000 }).toEqual(expect.arrayContaining(["EUR", "JPY", "GBP", "USDT", "AAPL"]));
  await shot(page, "iphone-overview-off");

  await go(page, "#/settings/configuration?section=currency");
  const control = switchNamed(page, copy.en.label);
  await expect(control).toHaveAttribute("aria-checked", "false");
  const names = await page.getByRole("switch").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? ""));
  const stableIndex = names.findIndex((name) => name.startsWith(copy.en.stable));
  expect(stableIndex).toBeGreaterThanOrEqual(0);
  expect(names[stableIndex + 1]).toBe(copy.en.label);
  await control.click();
  await expect(control).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => bridge.generalConfiguration()).toContain("groupFiat: true");
  await control.scrollIntoViewIfNeeded();
  await shot(page, "iphone-settings-on");

  await go(page, "#/overview");
  await expect.poll(symbols, { timeout: 30_000 }).toEqual(expect.arrayContaining(["BTC", "USD", "USDT", "AAPL"]));
  for (const code of ["EUR", "JPY", "GBP"]) expect(await symbols()).not.toContain(code);
  const fiatRow = rows.filter({ hasText: copy.en.cash });
  await expect(fiatRow).toHaveCount(1);
  // 1200 + 1000 + 500 + 127 USD; the 7D move is the euro rate alone (+100 on 2,727).
  await expect(fiatRow).toContainText("$2,827");
  await expect(fiatRow).toContainText("+3.7%");
  await fiatRow.scrollIntoViewIfNeeded();
  await shot(page, "iphone-overview-on");

  await fiatRow.click();
  const detail = page.getByTestId("combined-fiat-detail");
  await expect(detail).toHaveAttribute("data-state", "ready");
  await expect(detail.getByTestId("combined-fiat-part")).toHaveCount(4);
  await expect(detail.getByTestId("combined-fiat-flow")).toHaveText("$0.00");
  await expect(detail.getByTestId("combined-fiat-fx")).toHaveText("+$100.00");
  await shot(page, "iphone-detail");

  await go(page, "#/comparison");
  await expect(page.locator(".fd-comparison .fd-fiat-cash-tag")).toHaveCount(1, { timeout: 30_000 });
  await shot(page, "iphone-comparison-on");
  await go(page, "#/wallets");
  await page.waitForTimeout(1500);
  await shot(page, "iphone-wallets-on");
  await go(page, "#/summary");
  await page.waitForTimeout(1500);
  await shot(page, "iphone-summary-on");

  await go(page, "#/settings/configuration?section=currency");
  await switchNamed(page, copy.en.label).click();
  await expect(switchNamed(page, copy.en.label)).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => bridge.generalConfiguration()).toBe(general);
  expect(bridge.dumpDatabase([{ table: "configuration", where: "id = 12" }])).toBe(stored);
  await go(page, "#/overview");
  await expect.poll(symbols, { timeout: 30_000 }).toEqual(expect.arrayContaining(["EUR", "JPY", "GBP"]));
});

for (const locale of ["en", "zh"] as const) {
  test(`iPad shows the switch next to the stablecoin switch (${locale})`, async ({ page }) => {
    mkdirSync(output, { recursive: true });
    const text = copy[locale];
    await page.setViewportSize({ width: 834, height: 1194 });
    await page.addInitScript((value) => localStorage.setItem("track3-ui-locale", value), locale);
    const bridge = await installTauriBridge(page, { groupFiatFixture: true });
    await page.goto("/#/settings/configuration?section=currency");
    const control = switchNamed(page, text.label);
    await expect(control).toHaveAttribute("aria-checked", "false");
    const names = await page.getByRole("switch").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label") ?? item.id));
    const index = names.indexOf(text.label);
    expect(names[index - 1] === "groupUSD" || names[index - 1].includes(text.stable)).toBe(true);
    await control.click();
    await expect.poll(() => bridge.generalConfiguration()).toContain("groupFiat: true");
    await shot(page, `ipad-${locale}-settings-on`);
    await go(page, "#/overview");
    await expect(page.getByText(text.label, { exact: true })).toHaveCount(0);
    // One USD row is the fiat cash (labelled); the crypto token named USD stays its own row.
    const fiatRow = page.locator(".t3-holdings-row").filter({ has: page.getByTestId("combined-fiat-badge") });
    await expect(fiatRow).toHaveCount(1, { timeout: 30_000 });
    await expect(fiatRow).toContainText(text.cash);
    await expect(fiatRow).toContainText("$2,827.00");
    await expect(page.locator(".t3-holdings-row strong", { hasText: /^USD$/ })).toHaveCount(2);
    await page.waitForTimeout(1200); // let the total count-up animation settle for the screenshot
    await shot(page, `ipad-${locale}-overview-on`);
  });
}
