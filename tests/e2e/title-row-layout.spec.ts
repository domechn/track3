import { expect, test, type Page } from "@playwright/test";
import { installTauriBridge } from "./fidelity-scenes";

// The page title row (title, subtitle and the controls that sit beside it) never overlaps itself,
// and its right-most control ends under the top bar's bell, whatever the scrollbar takes.
const ROUTES = ["overview", "summary", "wallets", "comparison", "rebalance", "history", "cost-basis", "goals",
  "goals/kinds", "assistant", "settings", "settings/configuration", "settings/sync", "coins/BTC"] as const;

type Row = { route: string; overlaps: string[]; rightEdge: number | null; bellRight: number };

async function titleRow(page: Page, route: string): Promise<Row> {
  await page.goto(`/#/${route}`);
  await expect(page.locator("#app-main-content .t3-page-title:visible")).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator("[aria-busy='true']")).toHaveCount(0, { timeout: 30_000 });
  // Let the route transition and late-loading controls settle before measuring.
  await page.waitForTimeout(600);
  return page.evaluate((route) => {
    const head = Array.from(document.querySelectorAll<HTMLElement>("#app-main-content .t3-page-head"))
      .find((node) => node.getClientRects().length > 0)!;
    const band = head.getBoundingClientRect();
    const visible = (node: Element) => {
      const box = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return box.width > 2 && box.height > 2 && style.visibility !== "hidden" && Number(style.opacity) > 0
        && !node.closest(".sr-only, [aria-hidden='true']");
    };
    const selector = "button, a[href], input:not([type='hidden']), [role='switch'], [role='combobox'], .t3-fidelity-stamp, "
      + ".t3-wallet-status-stamp, .t3-page-title, .t3-page-head p";
    const items = Array.from(document.querySelectorAll("#app-main-content " + selector.split(", ").join(", #app-main-content ")))
      .filter(visible)
      .map((node) => ({ node, box: node.getBoundingClientRect() }))
      .filter(({ box }) => box.bottom > band.top + 0.5 && box.top < band.bottom - 0.5);
    const name = (node: Element) => `${node.tagName.toLowerCase()}${node.className && typeof node.className === "string"
      ? "." + node.className.trim().split(/\s+/).slice(0, 2).join(".") : ""}"${(node.textContent ?? "").trim().slice(0, 24)}"`;
    const overlaps: string[] = [];
    for (let i = 0; i < items.length; i += 1) for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i], b = items[j];
      if (a.node.contains(b.node) || b.node.contains(a.node)) continue;
      const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      if (x > 0.5 && y > 0.5) overlaps.push(`${route}: ${name(a.node)} × ${name(b.node)}`);
    }
    const controls = items.filter(({ node, box }) => !node.matches(".t3-page-title, .t3-page-head p")
      && box.left + box.width / 2 > band.left + band.width / 2);
    const rightEdge = controls.length ? Math.max(...controls.map(({ box }) => box.right)) : null;
    const bellRight = document.querySelector(".t3-topbar-bell")!.getBoundingClientRect().right;
    return { route, overlaps, rightEdge, bellRight };
  }, route);
}

test.describe("desktop title row", () => {
  test.beforeEach(({}, testInfo) => { test.skip(testInfo.project.name !== "desktop"); });
  test.use({ reducedMotion: "reduce", timezoneId: "UTC" });

  for (const width of [1024, 1280, 1600]) {
    for (const { theme, expanded } of [{ theme: "dark", expanded: false }, { theme: "light", expanded: true }] as const) {
      test(`controls do not overlap and end under the bell at ${width}px (${theme}, sidebar ${expanded ? "expanded" : "collapsed"})`, async ({ page }) => {
        test.setTimeout(240_000);
        await page.setViewportSize({ width, height: 900 });
        await page.clock.setFixedTime(new Date("2026-10-31T09:42:00Z"));
        await page.addInitScript((theme) => {
          localStorage.setItem("track3-ui-theme", theme);
          localStorage.setItem("track3-ui-locale", "en");
        }, theme);
        await installTauriBridge(page, { fidelitySample: "full" });
        if (expanded) {
          await page.goto("/#/history");
          await page.getByRole("button", { name: "Expand sidebar" }).click();
          await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeVisible();
        }
        const rows: Row[] = [];
        for (const route of ROUTES) rows.push(await titleRow(page, route));
        expect(rows.flatMap((row) => row.overlaps)).toEqual([]);
        for (const row of rows) {
          if (row.rightEdge === null) continue;
          expect.soft({ route: row.route, right: Math.round(row.rightEdge) })
            .toEqual({ route: row.route, right: Math.round(row.bellRight) });
        }
      });
    }
  }
});
