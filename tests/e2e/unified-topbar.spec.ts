import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { installTauriBridge } from "./fidelity-scenes";

// Every desktop route shares one top bar and one title position.
const TITLES = {
  overview: /^Overview$/, summary: /^Summary$/, wallets: /^Wallets$/, comparison: /^Comparison$/,
  rebalance: /^Rebalance$/, history: /^History$/, "cost-basis": /^Cost basis$/, goals: /^Goals & alerts$/i,
  "goals/kinds": /^Rule kinds$/, assistant: /^Assistant$/, settings: /^Data sources$/, "coins/BTC": /^BTC\b/,
} as const;
const ROUTES = Object.keys(TITLES) as (keyof typeof TITLES)[];
const shotDir = process.env.TOPBAR_SHOT_DIR;

type Box = { x: number; y: number; width: number; height: number };
type Metrics = { bar: Box; left: Box; right: Box; title: Box; titleTag: string; titleFont: string };

function sourceStatuses() {
  return ["Binance", "OKX", "Ledger cold wallet"].map((label, index) => ({
    sourceId: `source:${index}`, label, kind: index < 2 ? "exchange" : "wallet",
    provider: index < 2 ? ["binance", "okx"][index] : "wallet", status: "ok",
    startedAt: "2026-10-31T09:40:57.000Z", finishedAt: "2026-10-31T09:41:00.000Z",
    lastSuccessAt: "2026-10-31T09:41:00.000Z",
  }));
}

async function open(page: Page, width: number, theme: "dark" | "light") {
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(new Date("2026-10-31T09:42:00Z"));
  await page.addInitScript(({ rows, theme }) => {
    localStorage.setItem("track3-ui-theme", theme);
    localStorage.setItem("track3-ui-locale", "en");
    localStorage.setItem("track3-refresh-source-statuses", JSON.stringify(rows));
  }, { rows: sourceStatuses(), theme });
  await installTauriBridge(page, { fidelitySample: "full", seedLockedSync: true });
}

async function measure(page: Page, route: keyof typeof TITLES): Promise<Metrics> {
  await page.goto(`/#/${route}`);
  const title = page.locator("#app-main-content .t3-page-title:visible");
  await expect(title).toHaveCount(1, { timeout: 30_000 });
  await expect(title).toHaveText(TITLES[route], { timeout: 30_000 });
  if (route === "summary") await expect(page.locator(".t3-fidelity-stamp")).toContainText("Updated", { timeout: 30_000 });
  await expect(page.locator("[aria-busy='true']")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator(".t3-topbar .t3-refresh-source-trigger")).toBeVisible();
  await expect(page.locator(".t3-topbar .t3-topbar-sync-button")).toBeVisible();
  const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
  return {
    bar: await box("[data-testid='desktop-topbar']"),
    left: await box("[data-testid='desktop-topbar-left']"),
    right: await box("[data-testid='desktop-topbar-right']"),
    title: (await title.boundingBox())!,
    titleTag: await title.evaluate((node) => node.tagName),
    titleFont: await title.evaluate((node) => {
      const style = getComputedStyle(node);
      return `${style.fontFamily} ${style.fontSize}/${style.lineHeight} ${style.fontWeight} ${style.letterSpacing}`;
    }),
  };
}

test.describe("unified desktop top bar", () => {
  test.beforeEach(({}, testInfo) => { test.skip(testInfo.project.name !== "desktop"); });
  test.use({ reducedMotion: "reduce", timezoneId: "UTC" });

  for (const { width, theme, expanded } of [
    { width: 1280, theme: "dark", expanded: false },
    { width: 1600, theme: "dark", expanded: false },
    { width: 1280, theme: "light", expanded: true },
    { width: 1600, theme: "light", expanded: true },
  ] as const) {
    test(`bar, clusters and title line up on every route at ${width}px (${theme}, sidebar ${expanded ? "expanded" : "collapsed"})`, async ({ page }) => {
      test.setTimeout(240_000);
      await open(page, width, theme);
      const results: Record<string, Metrics> = {};
      for (const route of ROUTES) {
        if (expanded && route === ROUTES[0]) {
          // Overview opens the locked-sync prompt at wide widths, so expand the rail from another route.
          await page.goto("/#/history");
          const skip = page.getByRole("button", { name: "Skip for now" });
          await expect(page.getByRole("heading", { name: "History", exact: true })).toBeVisible({ timeout: 30_000 });
          if (await skip.isVisible()) await skip.click();
          await page.getByRole("button", { name: "Expand sidebar" }).click();
          await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
          await page.waitForTimeout(400);
        }
        results[route] = await measure(page, route);
        if (shotDir) {
          mkdirSync(shotDir, { recursive: true });
          await page.waitForTimeout(300);
          await page.screenshot({ path: `${shotDir}/${route.replace(/\//g, "-")}-${width}-${theme}${expanded ? "-expanded" : ""}.png` });
        }
      }
      const base = results.overview;
      expect(base.bar.height).toBe(48);
      expect(base.bar.y).toBe(0);
      for (const route of ROUTES) {
        const m = results[route];
        expect.soft({ route, bar: m.bar }).toEqual({ route, bar: base.bar });
        expect.soft({ route, left: [m.left.x, m.left.y] }).toEqual({ route, left: [base.left.x, base.left.y] });
        expect.soft({ route, right: [m.right.x, m.right.y, m.right.x + m.right.width] })
          .toEqual({ route, right: [base.right.x, base.right.y, base.right.x + base.right.width] });
        expect.soft({ route, title: [m.title.x, m.title.y] }).toEqual({ route, title: [base.title.x, base.title.y] });
        expect.soft({ route, font: m.titleFont }).toEqual({ route, font: base.titleFont });
        // Settings keeps its sr-only "Settings" h1; the visible section title is its page title.
        expect.soft({ route, tag: m.titleTag }).toEqual({ route, tag: route === "settings" ? "H2" : "H1" });
      }
      // Right cluster order: sync status, Refresh, alerts.
      const order = await page.locator("[data-testid='desktop-topbar-right'] > *").evaluateAll((nodes) =>
        nodes.map((node) => node.classList.contains("t3-topbar-sync") ? "sync"
          : node.querySelector(".t3-refresh-button, .t3-refresh-progress-pill") ? "refresh"
          : node.classList.contains("t3-topbar-bell") ? "bell" : node.className));
      expect(order).toEqual(["sync", "refresh", "bell"]);
    });
  }
});
