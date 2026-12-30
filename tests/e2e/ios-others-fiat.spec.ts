import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { installTauriBridge } from "./tauri-bridge";

test.use({
  isMobile: true,
  hasTouch: true,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
});

const output = process.env.FIAT_SHOTS_DIR ?? "test-results/others-fiat";

const copy = {
  en: { tab: "Custom assets", add: "Add symbol", symbol: "Symbol", amount: "Amount", save: "Add asset", yes: "Yes", no: "No",
    editor: "Add custom asset", setAsFiat: "Set CAD as fiat currency", fiat: "Fiat", question: /Is this the fiat currency TWD \(New Taiwan dollar\)\?/i },
  zh: { tab: "自定义资产", add: "新增币种", symbol: "符号", amount: "数量", save: "添加资产", yes: "是", no: "否",
    editor: "添加自定义资产", setAsFiat: "将 CAD 设为法币", fiat: "法币", question: /这是法币 TWD（.+）吗？/ },
} as const;

async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${output}/${name}.png`, animations: "disabled" });
}

const devices = [{ name: "iphone", width: 390, height: 844 }, { name: "ipad", width: 834, height: 1194 }] as const;

for (const device of devices) for (const locale of ["en", "zh"] as const) {
  test(`adds a fiat Others entry on ${device.name} (${locale})`, async ({ page }) => {
    mkdirSync(output, { recursive: true });
    const text = copy[locale];
    await page.setViewportSize({ width: device.width, height: device.height });
    await page.addInitScript((value) => localStorage.setItem("track3-ui-locale", value), locale);
    const bridge = await installTauriBridge(page, { othersFiatFixture: true });
    await page.goto("/#/settings/configuration?section=sources");
    await page.getByRole("tab", { name: text.tab }).click();
    await expect(page.getByRole("button", { name: text.setAsFiat })).toBeVisible();
    // The saved row is stored as "HKD..FIAT"; the app only ever shows the plain code.
    await expect(page.getByText(/\.\.FIAT/)).toHaveCount(0);
    await shot(page, `${device.name}-${locale}-list`);

    await page.getByRole("button", { name: text.add, exact: true }).click();
    const editor = page.getByRole("dialog", { name: text.editor });
    await editor.getByRole("textbox", { name: text.symbol, exact: true }).fill("twd");
    await editor.getByRole("textbox", { name: text.amount, exact: true }).fill("30000");
    await editor.getByRole("button", { name: text.save, exact: true }).click();
    const question = page.locator('[data-testid="fiat-kind-question"][data-state="asking"]');
    await expect(question).toContainText(text.question);
    await shot(page, `${device.name}-${locale}-prompt`);
    expect(bridge.generalConfiguration()).not.toContain("TWD");
    await question.getByRole("button", { name: text.yes, exact: true }).click();
    await expect(question).toHaveCount(0);
    await expect(editor).toHaveCount(0);
    await expect.poll(() => bridge.generalConfiguration()).toMatch(/- symbol: TWD\n\s+amount: 30000\n(?:\s+alias: .*\n)?\s+kind: fiat\n\s+kindSymbol: TWD\n/);

    await page.getByRole("button", { name: text.setAsFiat }).click();
    await expect.poll(() => bridge.generalConfiguration()).toMatch(/- symbol: CAD\n\s+amount: 250\n(?:\s+alias: .*\n)?\s+kind: fiat\n\s+kindSymbol: CAD\n/);
    await expect(page.getByRole("button", { name: text.setAsFiat })).toHaveCount(0);
    const nova = bridge.generalConfiguration().split("- symbol: NOVA")[1].split("- symbol:")[0];
    expect(nova).toContain("kind: manual");
    expect(nova).not.toContain("kind: fiat");
    // CAD is valued from the saved rate (1.37 per USD) before any refresh; TWD has no rate and keeps the dash.
    await expect(page.locator(".fidelity-custom-row").filter({ hasText: "CAD · 250" })).toContainText("$182.48");
    await expect(page.locator(".fidelity-custom-row").filter({ hasText: "TWD · 30,000" })).toContainText(`${text.fiat} · —`);
    await shot(page, `${device.name}-${locale}-list-after`);
  });
}

test("iPhone answers No and keeps the entry a priced asset", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const bridge = await installTauriBridge(page, { othersFiatFixture: true });
  await page.goto("/#/settings/configuration?section=sources");
  await page.getByRole("tab", { name: "Custom assets" }).click();
  await page.getByRole("button", { name: "Add symbol", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Add custom asset" });
  await editor.getByRole("textbox", { name: "Symbol", exact: true }).fill("ALL");
  await editor.getByRole("textbox", { name: "Amount", exact: true }).fill("5");
  await editor.getByRole("button", { name: "Add asset", exact: true }).click();
  const question = page.locator('[data-testid="fiat-kind-question"][data-state="asking"]');
  await question.getByRole("button", { name: "No", exact: true }).click();
  await expect.poll(() => bridge.generalConfiguration()).toMatch(/- symbol: ALL\n\s+amount: 5\n(?:\s+alias: .*\n)?\s+kind: crypto/);
});
