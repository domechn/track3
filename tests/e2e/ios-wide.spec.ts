import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { installTauriBridge } from "./fidelity-scenes";

const iPhoneUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

test("regular width can refresh a configured source before its first snapshot", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 834, height: 1112 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { emptyPortfolio: true, firstRunBinance: true,
      fidelityBinance: { apiKey: "demo-key", secret: "demo-secret", balances: {}, prices: {} } });
    await page.goto("/#/overview");
    await expect(page.locator(".app-layout")).toHaveAttribute("data-width-class", "regular");
    await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(page.getByRole("button", { name: "Source status" })).toHaveAttribute("data-tone", "ok", { timeout: 30_000 });
  } finally {
    await context.close();
  }
});

test("opening an empty portfolio does not erase the last selected range", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.addInitScript(() => localStorage.setItem("track3-current-date-range", '{"from":"2026-10-08","to":"2026-10-24"}'));
    await installTauriBridge(page, { emptyPortfolio: true });
    await page.goto("/#/overview");
    await expect(page.getByRole("heading", { name: "Add your first source" })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("track3-current-date-range"))).toBe('{"from":"2026-10-08","to":"2026-10-24"}');
  } finally {
    await context.close();
  }
});

test("regular width uses the live mobile sidebar", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 744, height: 1133 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/overview");
    await expect(page.locator(".app-layout")).toHaveAttribute("data-width-class", "regular");
    await expect(page.locator(".mobile-sidebar")).toBeVisible();
    await expect(page.locator(".mobile-tab-bar")).toBeHidden();
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(page.locator(".app-layout")).toHaveAttribute("data-sidebar-collapsed", "true");
    await page.setViewportSize({ width: 507, height: 1024 });
    await expect(page.locator(".app-layout")).toHaveAttribute("data-width-class", "compact");
    await expect(page.locator(".mobile-sidebar")).toBeHidden();
    await expect(page.locator(".mobile-tab-bar")).toBeVisible();
    await page.setViewportSize({ width: 1133, height: 744 });
    await expect(page.locator(".app-layout")).toHaveAttribute("data-width-class", "wide");
    await expect(page.locator(".mobile-sidebar")).toBeVisible();
    await expect(page.locator(".app-layout")).toHaveAttribute("data-sidebar-collapsed", "true");
  } finally {
    await context.close();
  }
});

test("resizing keeps the selected history snapshot", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1133, height: 744 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/history");
    await page.locator(".history-mobile-snapshot-button").first().click();
    const detail = page.getByRole("region", { name: "Snapshot details" });
    await expect(detail.locator(".history-mobile-asset")).toHaveCount(7);
    await page.setViewportSize({ width: 507, height: 1024 });
    await expect(page.locator(".app-layout")).toHaveAttribute("data-width-class", "compact");
    await expect(page.getByRole("dialog", { name: "Snapshot details" }).locator(".fidelity-history-detail-asset")).toHaveCount(7);
    await page.setViewportSize({ width: 1133, height: 744 });
    await expect(page.locator(".app-layout")).toHaveAttribute("data-width-class", "wide");
    await expect(detail.locator(".history-mobile-asset")).toHaveCount(7);
    await expect(page).toHaveURL(/#\/history$/);
  } finally {
    await context.close();
  }
});

test("wide history keeps a later snapshot detail in view", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/history");
    await expect(page.locator(".history-mobile-snapshot-button")).toHaveCount(20);
    await page.locator(".history-mobile-snapshot-button").nth(17).click();
    const detail = page.getByRole("region", { name: "Snapshot details" });
    await expect(detail.locator(".history-mobile-asset")).toHaveCount(7);
    const bounds = await detail.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(834);
    mkdirSync("test-results/mobile", { recursive: true });
    await page.screenshot({ path: "test-results/mobile/ipad-history-scrolled-detail.png" });
  } finally {
    await context.close();
  }
});

test("wide history marks the open snapshot in the list", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/history");
    const rows = page.locator(".history-mobile-snapshot-button");
    await expect(rows).toHaveCount(20);
    await expect(page.locator(".history-mobile-snapshot-button[aria-current]")).toHaveCount(0);
    const unselectedColor = await rows.nth(1).evaluate((row) => getComputedStyle(row).backgroundColor);
    await rows.nth(1).click();
    await expect(rows.nth(1)).toHaveAttribute("aria-current", "true");
    const selectedColor = await rows.nth(1).evaluate((row) => getComputedStyle(row).backgroundColor);
    expect(selectedColor).not.toBe(unselectedColor);
    await rows.nth(2).click();
    await expect(rows.nth(2)).toHaveAttribute("aria-current", "true");
    await expect(rows.nth(1)).not.toHaveAttribute("aria-current");
  } finally {
    await context.close();
  }
});

test("iPad History without saved data shows the first-source action", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent,
    viewport: { width: 744, height: 1133 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { emptyPortfolio: true });
    await page.goto("/#/history");
    await expect(page.getByRole("button", { name: "Add your first source" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("wide coin detail shows a compact source allocation row", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1194, height: 834 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/coins/BTC");
    const allocation = page.locator(".d2-coin .analyze-source-list");
    await expect(allocation.locator("li")).toHaveCount(1);
    await expect(page.getByTestId("wallet-treemap-container")).toHaveCount(0);
    expect(await allocation.evaluate((node) => node.getBoundingClientRect().height)).toBeLessThanOrEqual(300);
  } finally {
    await context.close();
  }
});

test("mobile Summary shows attribution once", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 744, height: 1133 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/summary");
    await page.locator(".d2-summary .analyze-profit-card").getByRole("radio", { name: "Attribution" }).click();
    await expect(page.locator(".d2-summary .attribution-totals")).toHaveCount(1);
    await expect(page.locator(".d2-summary .analyze-attribution-section")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("iPad Summary uses one card gap between Portfolio history and Returns", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 744, height: 1133 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/summary");
    await expect(page.locator(".d2-summary > .summary-stack")).toHaveCSS("opacity", "1");
    const history = (await page.locator(".d2-summary .ath-card").boundingBox())!;
    const returns = (await page.locator(".d2-summary .profit-summary-card").boundingBox())!;
    expect(returns.y - history.y - history.height).toBeLessThanOrEqual(25);
  } finally {
    await context.close();
  }
});

test("iPad portrait Summary keeps Profit and attribution amounts on one line", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  try {
    await page.clock.setFixedTime(new Date("2026-12-15T12:00:00Z"));
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/summary");
    await expect(page.locator(".d2-summary")).toBeVisible();
    for (const width of [744, 768, 834, 1024, 1032]) {
      await page.setViewportSize({ width, height: 1024 });
      const amounts = page.locator(".d2-summary .analyze-profit-card .profit-mobile-list .ios-money");
      await expect(amounts.first()).toBeVisible();
      const lines = await amounts.evaluateAll((nodes) => nodes.map((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length;
      }));
      expect(lines.length, `${width} has Profit amounts`).toBeGreaterThan(0);
      expect(lines, `${width} Profit amount lines`).toEqual(lines.map(() => 1));
      await page.locator(".d2-summary .analyze-profit-card").getByRole("radio", { name: "Attribution" }).click();
      const totals = page.locator(".d2-summary .analyze-profit-card .attribution-total");
      await expect(totals.first()).toBeVisible();
      const wrappedTotals = await totals.evaluateAll((nodes) => nodes
        .filter((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getClientRects().length !== 1;
        })
        .map((node) => node.textContent));
      expect(wrappedTotals, `${width} wrapped attribution totals`).toEqual([]);
      const attributionLayout = await page.locator(".d2-summary .analyze-profit-card").evaluate((card) => {
        const grid = card.querySelector<HTMLElement>(".attribution-totals")!;
        const values = [...card.querySelectorAll<HTMLElement>(".attribution-total")];
        return {
          cardWidth: card.getBoundingClientRect().width,
          columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
          overflowing: values.filter((value) => {
            const range = document.createRange();
            range.selectNodeContents(value);
            return range.getBoundingClientRect().right > value.parentElement!.getBoundingClientRect().right + 1;
          }).map((value) => value.textContent),
        };
      });
      if (attributionLayout.cardWidth < 560) expect(attributionLayout.columns, `${width} attribution columns`).toBe(2);
      expect(attributionLayout.overflowing, `${width} overflowing attribution totals`).toEqual([]);
      await page.locator(".d2-summary .analyze-profit-card").getByRole("radio", { name: "Summary" }).click();
      const overlap = await page.locator(".d2-summary .analyze-profit-card .mobile-movers-total").evaluate((node) => {
        const value = node.querySelector(".ios-money")!.getBoundingClientRect();
        const pill = node.querySelector(".mobile-delta-pill")!.getBoundingClientRect();
        return Math.min(value.right, pill.right) - Math.max(value.left, pill.left) > 1 &&
          Math.min(value.bottom, pill.bottom) - Math.max(value.top, pill.top) > 1;
      });
      expect(overlap, `${width} Profit total and percentage overlap`).toBe(false);
      if (width === 744 || width === 834) {
        await expect(page.locator(".d2-summary > .summary-stack")).toHaveCSS("opacity", "1");
        mkdirSync("test-results/mobile", { recursive: true });
        await page.screenshot({ path: `test-results/mobile/summary-portrait-${width}.png`, fullPage: true });
      }
    }
  } finally {
    await context.close();
  }
});

test("iPad portrait Summary shows full Profit symbols", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.clock.setFixedTime(new Date("2026-12-15T12:00:00Z"));
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/summary");
    await expect(page.locator(".d2-summary")).toBeVisible();
    for (const width of [744, 768, 834, 1024, 1032]) {
      await page.setViewportSize({ width, height: 1024 });
      const symbols = page.locator(".d2-summary .analyze-profit-card .profit-mobile-list .truncate");
      await expect(symbols.first()).toBeVisible();
      const clippedSymbols = await symbols.evaluateAll((nodes) => nodes
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent));
      expect(clippedSymbols, `${width} clipped Profit symbols`).toEqual([]);
    }
  } finally {
    await context.close();
  }
});

test("iPad portrait Summary truncates an overlong Profit symbol within its value row", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 744, height: 1024 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/summary");
    const row = page.locator(".d2-summary .analyze-profit-card .profit-mobile-list .mobile-list-row").first();
    const symbol = row.locator(".mobile-list-label .truncate");
    await expect(symbol).toBeVisible();
    await symbol.evaluate((node) => { node.textContent = "EXTRAORDINARILYLONGTOKENSYMBOL".repeat(8); });
    const layout = await row.evaluate((node) => {
      const label = node.querySelector<HTMLElement>(".mobile-list-label .truncate")!;
      const value = node.querySelector<HTMLElement>(".mobile-list-value")!;
      return {
        clipped: label.scrollWidth > label.clientWidth + 1,
        ellipsis: getComputedStyle(label).textOverflow,
        labelRight: label.getBoundingClientRect().right,
        valueLeft: value.getBoundingClientRect().left,
      };
    });
    expect(layout.clipped).toBe(true);
    expect(layout.ellipsis).toBe("ellipsis");
    expect(layout.labelRight).toBeLessThanOrEqual(layout.valueLeft + 1);
  } finally {
    await context.close();
  }
});

test("iPad portrait attribution shows full contributor names", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 744, height: 1133 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/summary");
    await page.locator(".d2-summary .analyze-profit-card").getByRole("radio", { name: "Attribution" }).click();
    for (const width of [744, 834]) {
      await page.setViewportSize({ width, height: 1133 });
      const names = page.locator(".d2-summary .analyze-profit-card .attribution-rank-button .truncate");
      await expect(names.first()).toBeVisible();
      const clipped = await names.evaluateAll((nodes) => nodes
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.textContent));
      expect(clipped, `${width} clipped contributor names`).toEqual([]);
    }
  } finally {
    await context.close();
  }
});

test("iPad Cost basis keeps secondary metrics aligned", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.clock.setFixedTime(new Date("2026-10-31T09:41:00Z"));
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/cost-basis");
    const metrics = page.locator(".d2-cost .cost-dashboard-secondary > div");
    await expect(metrics).toHaveCount(3);
    const positions = await metrics.evaluateAll((nodes) => nodes.map((node) => ({
      x: node.getBoundingClientRect().x,
      y: node.getBoundingClientRect().y,
    })));
    expect(positions[2].y).toBe(positions[0].y);
    expect(positions[1].x).toBeGreaterThan(positions[0].x);
    expect(positions[2].x).toBeGreaterThan(positions[1].x);
  } finally {
    await context.close();
  }
});

test("spanned Analytics gives its tile hub enough width", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1114, height: 705 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/summary");
    const master = page.locator(".analytics-split > .mobile-split-master");
    expect(await master.evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThanOrEqual(350);
  } finally {
    await context.close();
  }
});

test("wide Assistant aligns insight actions with their text", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1376, height: 1032 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/assistant");
    const insight = page.locator(".ios-d3-chat .assistant-insights-card [id^='insight-']").first();
    await expect(insight).toBeVisible();
    const offset = await insight.evaluate((node) => {
      const text = node.getBoundingClientRect();
      const actions = node.nextElementSibling!.getBoundingClientRect();
      return Math.abs((text.top + text.bottom) / 2 - (actions.top + actions.bottom) / 2);
    });
    expect(offset).toBeLessThanOrEqual(5);
  } finally {
    await context.close();
  }
});

test("compact Summary keeps its cards behind an open Top coins sheet", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await page.clock.setFixedTime(new Date("2026-10-31T12:00:00Z"));
    await installTauriBridge(page, { fidelitySample: "full" });
    await page.goto("/#/summary");
    await expect(page.locator(".fd-summary")).toHaveAttribute("aria-busy", "false");
    await page.locator(".fd-top-dialog-trigger").click();
    await expect(page.getByRole("dialog", { name: "Top coins" })).toBeVisible();
    await expect(page.locator(".fd-summary > .fd-card")).toHaveCount(6);
  } finally {
    await context.close();
  }
});

for (const [name, width, height] of [["ipad-mini", 744, 1133], ["iphone-landscape", 932, 430]] as const) {
  test(`${name} opens Analytics profit in a centered sheet`, async ({ browser }) => {
    const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    try {
      await installTauriBridge(page, { richPortfolio: true });
      await page.goto("/#/summary");
      await page.locator(".analytics-tile").getByText("Returns", { exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Returns" });
      await expect(dialog).toBeVisible();
      const geometry = await dialog.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom };
      });
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(width);
      expect(geometry.top).toBeGreaterThanOrEqual(0);
      expect(geometry.bottom).toBeLessThanOrEqual(height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      mkdirSync("test-results/mobile", { recursive: true });
      await page.screenshot({ path: `test-results/mobile/${name}-analytics-profit.png` });
    } finally {
      await context.close();
    }
  });
}

test("regular and wide Overview charts keep their date labels inside the card", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 744, height: 1133 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    for (const [width, height] of [[744, 1133], [1376, 1032]]) {
      await page.setViewportSize({ width, height });
      await page.goto("/#/overview");
      await expect(page.locator(".mobile-hero-dates")).toBeVisible();
      const bounds = await page.evaluate(() => {
        const card = document.querySelector(".mobile-hero-card")!.getBoundingClientRect();
        const plot = document.querySelector(".mobile-hero-chart")!.getBoundingClientRect();
        const dates = document.querySelector(".mobile-hero-dates")!.getBoundingClientRect();
        return { plotBottom: plot.bottom, datesBottom: dates.bottom, cardBottom: card.bottom, plotHeight: plot.height };
      });
      expect(bounds.plotHeight).toBeGreaterThanOrEqual(160);
      expect(bounds.plotBottom).toBeLessThanOrEqual(bounds.cardBottom);
      expect(bounds.datesBottom).toBeLessThanOrEqual(bounds.cardBottom);
    }
  } finally {
    await context.close();
  }
});

test("wide hubs show empty details and mark the selected item", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1376, height: 1032 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/history");
    await expect(page.locator(".history-split .mobile-split-detail")).toContainText("Choose a snapshot");
    await page.goto("/#/settings");
    await expect(page.locator(".ios-d3-settings .mobile-split-detail")).toContainText("Choose a setting");
    await page.goto("/#/settings/appearance?section=theme");
    await expect(page.locator(".ios-d3-settings .mobile-list-row[aria-current='page']")).toContainText("Appearance");
    await page.goto("/#/summary");
    await page.locator(".analytics-tile").getByText("Allocation", { exact: true }).click();
    await expect(page.locator(".analytics-tile[aria-current='true']")).toContainText("Allocation");
    await page.locator(".analytics-tile").getByText("Returns", { exact: true }).click();
    await expect(page.getByRole("region", { name: "Returns" })).toHaveCount(1);
    await expect(page.locator(".d2-summary .profit-summary-card")).toBeHidden();
  } finally {
    await context.close();
  }
});

test("wide More keeps its menu beside Goals and Rebalance, then gives Settings and Assistant more room", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1376, height: 1032 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true, seedRebalanceProfile: true });
    await page.goto("/#/more");
    await expect(page.locator(".more-split > .mobile-split-master")).toBeVisible();
    await expect(page.locator(".more-split > .mobile-split-detail")).toContainText("Choose a page");
    for (const route of ["goals", "rebalance", "assistant", "settings"]) {
      await page.goto(`/#/${route}`);
      if (route === "assistant" || route === "settings") {
        await expect(page.locator(".more-split > .mobile-split-master")).toBeHidden();
      } else {
        await expect(page.locator(".more-split > .mobile-split-master")).toBeVisible();
      }
      await expect(page.locator(".more-split > .mobile-split-detail")).toBeVisible();
      await expect(page.locator(`.more-split .mobile-list-row[href='#/${route}'][aria-current='page']`)).toHaveCount(1);
      await expect(page.locator(".mobile-header-back")).toBeHidden();
      if (route === "assistant") await expect(page.locator("#app-top-bar")).toBeHidden();
    }
    const panes = await page.evaluate(() => ({
      settings: document.querySelector(".ios-d3-settings .mobile-split-detail")!.getBoundingClientRect().width,
      appearanceLabel: document.querySelector(".ios-d3-settings a[href='#/settings/appearance?section=theme'] .mobile-list-label")!.getBoundingClientRect().height,
    }));
    expect(panes.settings).toBeGreaterThanOrEqual(560);
    expect(panes.appearanceLabel).toBeLessThanOrEqual(34);
    await page.goto("/#/settings/appearance?section=theme");
    await expect(page.locator(".ios-d3-settings-page")).toBeVisible();
    await expect(page.locator(".more-split > .mobile-split-master")).toBeHidden();
  } finally {
    await context.close();
  }
});

test("nested Settings and Assistant splits keep readable detail at 1032px", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1032, height: 1376 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    for (const route of ["settings/appearance?section=theme", "assistant"]) {
      await page.goto(`/#/${route}`);
      await expect(page.locator(".more-split > .mobile-split-master")).toBeHidden();
      const detailWidth = await page.locator(route === "assistant" ? ".ios-chat-split > .mobile-split-detail" : ".ios-d3-settings .mobile-split-detail")
        .evaluate((node) => node.getBoundingClientRect().width);
      expect(detailWidth, route).toBeGreaterThanOrEqual(375);
      if (route.startsWith("settings")) {
        await expect(page.locator(".ios-d3-settings .mobile-list-value").first()).toBeVisible();
        const labelHeight = await page.locator(".ios-d3-settings a[href='#/settings/data?section=backup'] .mobile-list-label")
          .evaluate((node) => node.getBoundingClientRect().height);
        expect(labelHeight).toBeLessThanOrEqual(34);
      }
      await expect(page.locator(".mobile-header-back")).toBeHidden();
      if (route === "assistant") await expect(page.locator("#app-top-bar")).toBeHidden();
      mkdirSync("test-results/mobile", { recursive: true });
      await page.screenshot({ path: `test-results/mobile/ipad-13-portrait-${route.startsWith("settings") ? "settings" : "assistant"}.png` });
    }
  } finally {
    await context.close();
  }
});

test("wallet sort labels remain fully visible on tablet and landscape widths", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 834, height: 1194 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    for (const width of [834, 932, 1032, 1114, 1376]) {
      await page.setViewportSize({ width, height: 834 });
      await page.goto("/#/wallets");
      await expect(page.locator(".d2-wallets")).toHaveAttribute("aria-busy", "false");
      const segment = page.locator(".d2-wallets .wallet-change-controls .mobile-segment").last();
      await expect(segment).toBeVisible();
      expect(await segment.evaluate((node) => node.scrollWidth - node.clientWidth), `at ${width}px`).toBeLessThanOrEqual(1);
      if (width === 834) {
        mkdirSync("test-results/mobile", { recursive: true });
        await page.screenshot({ path: "test-results/mobile/ipad-11-portrait-wallets.png", fullPage: true });
      }
    }
  } finally {
    await context.close();
  }
});

test("wide Analytics detail follows the summary cards", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1376, height: 1032 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/summary");
    await page.locator(".analytics-tile").getByText("Returns", { exact: true }).click();
    const gap = await page.evaluate(() => {
      const detail = document.querySelector(".mobile-analytics-hub")!.getBoundingClientRect();
      const summary = document.querySelector(".d2-summary")!.getBoundingClientRect();
      return detail.top - summary.bottom;
    });
    expect(gap).toBeGreaterThanOrEqual(16);
    await expect(page.locator(".d2-summary .profit-summary-card")).toBeHidden();
  } finally {
    await context.close();
  }
});

test("regular touch windows keep pull to refresh and edge swipe back", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 834, height: 1194 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    const bridge = await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/history");
    const before = bridge.localQueries();
    await page.getByTestId("pull-to-refresh").evaluate((element) => {
      const touch = (y: number) => new Touch({ identifier: 1, target: element, clientX: 150, clientY: y });
      const start = touch(120);
      const end = touch(230);
      element.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [start], changedTouches: [start] }));
      element.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, touches: [end], changedTouches: [end] }));
      element.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [], changedTouches: [end] }));
    });
    await expect.poll(() => bridge.localQueries()).toBeGreaterThan(before);
    await page.goto("/#/more");
    await page.locator("#app-main-content").getByRole("link", { name: "Settings" }).click();
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Language" }).click();
    const edge = await page.locator("#app-main-content").evaluate((node) => node.getBoundingClientRect().left + 20);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: edge, y: 250 }] });
    for (const x of [20, 60, 100, 140]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: edge + x, y: 250 }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page).toHaveURL(/#\/settings$/);
  } finally {
    await context.close();
  }
});

test("wide detail pages ignore the edge back swipe when they have no back button", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1376, height: 1032 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true, seedRebalanceProfile: true });
    const cdp = await context.newCDPSession(page);
    for (const route of ["settings/appearance?section=theme", "goals", "rebalance", "assistant"]) {
      await page.goto(`/#/${route}`);
      await expect(page.locator(".mobile-header-back")).toBeHidden();
      const edge = await page.locator("#app-main-content").evaluate((node) => node.getBoundingClientRect().left + 12);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: edge, y: 250 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: edge + 120, y: 250 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect(page).toHaveURL(new RegExp(`#/${route.replace(/[?]/g, "\\?")}$`));
    }
  } finally {
    await context.close();
  }
});

test("regular windows keep the snapshot sheet rounded and scrollable", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 932, height: 430 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    for (const [width, height] of [[932, 430], [744, 1133]]) {
      await page.setViewportSize({ width, height });
      await page.goto("/#/history");
      if (height < 500) await expect(page.locator(".app-layout")).toHaveAttribute("data-sidebar-collapsed", "true");
      await page.locator(".history-mobile-snapshot-button").first().click();
      const sheet = page.getByRole("dialog", { name: "Snapshot details" });
      await expect(sheet).toBeVisible();
      const geometry = await sheet.evaluate((node) => {
        const box = node.getBoundingClientRect();
        const body = node.querySelector<HTMLElement>(".mobile-sheet-body")!;
        const style = getComputedStyle(node);
        return { top: box.top, bottom: box.bottom, radius: style.borderBottomLeftRadius, overflow: style.overflow,
          scrollable: body.scrollHeight > body.clientHeight };
      });
      expect(geometry.top).toBeGreaterThanOrEqual(height < 500 ? 8 : 0);
      expect(geometry.bottom).toBeLessThanOrEqual(height - (height < 500 ? 8 : 0));
      expect(geometry.radius).not.toBe("0px");
      expect(geometry.overflow).toBe("hidden");
      if (height < 500) expect(geometry.scrollable).toBe(true);
      if (height < 500) {
        mkdirSync("test-results/mobile", { recursive: true });
        await page.screenshot({ path: "test-results/mobile/iphone-landscape-history-sheet.png" });
      }
      await sheet.getByRole("button", { name: "Close" }).click();
    }
  } finally {
    await context.close();
  }
});

test("regular width history rows align with their month card", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 932, height: 430 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/history");
    await expect(page.locator(".history-month-rows")).toBeVisible();
    const edges = await page.evaluate(() => {
      const card = document.querySelector(".history-month-rows")!.getBoundingClientRect();
      const row = document.querySelector(".history-mobile-snapshot-button")!.getBoundingClientRect();
      return { cardRight: card.right, rowRight: row.right };
    });
    expect(edges.rowRight).toBeGreaterThanOrEqual(edges.cardRight - 1);
  } finally {
    await context.close();
  }
});

test("wide history, settings, and analytics keep split views while Assistant switches views", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent, viewport: { width: 1376, height: 1032 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  try {
    await installTauriBridge(page, { richPortfolio: true });
    mkdirSync("test-results/mobile", { recursive: true });
    await page.goto("/#/history");
    await expect(page.locator(".history-mobile-snapshot")).toHaveCount(20);
    await page.locator(".history-mobile-snapshot-button").first().click();
    await expect(page.getByRole("region", { name: "Snapshot details" }).locator(".history-mobile-asset")).toHaveCount(7);
    await expect(page.locator(".d2-history .mobile-split-view .mobile-split-master")).toBeVisible();
    await expect(page.locator(".d2-history .mobile-split-view .mobile-split-detail")).toBeVisible();
    await expect(page.locator(".history-mobile-list")).toBeVisible();
    expect(await page.locator(".history-mobile-snapshot-button").first().evaluate((node) =>
      node.getBoundingClientRect().height)).toBeLessThanOrEqual(72);
    await expect(page.locator(".mobile-sheet-backdrop")).toHaveCount(0);
    await page.screenshot({ path: "test-results/mobile/ipad-history-detail.png" });

    await page.goto("/#/settings/appearance?section=theme");
    await expect(page.locator(".ios-d3-settings .mobile-split-master")).toBeVisible();
    await expect(page.locator(".ios-d3-settings .mobile-split-detail")).toBeVisible();
    await page.screenshot({ path: "test-results/mobile/ipad-settings.png" });

    await page.goto("/#/summary");
    await expect(page.locator(".analytics-tile")).toHaveCount(7);
    await page.locator(".analytics-tile").getByText("Allocation", { exact: true }).click();
    await expect(page.getByRole("region", { name: "Allocation" }).locator("canvas")).toBeVisible();
    await expect(page.locator(".analytics-tile-grid")).toBeVisible();
    await page.screenshot({ path: "test-results/mobile/ipad-analytics-allocation.png" });
    for (const title of ["Top coins", "Returns", "Position changes"]) {
      await page.locator(".analytics-tile").getByText(title, { exact: true }).click();
      await expect(page.getByRole("region", { name: title })).toBeVisible();
      await expect(page.locator(".analytics-tile-grid")).toBeVisible();
      if (title === "Returns") await page.screenshot({ path: "test-results/mobile/ipad-analytics-returns.png" });
    }

    await page.goto("/#/assistant");
    await expect(page.locator(".ios-chat-split .mobile-split-detail")).toBeVisible();
    await page.getByTestId("sidebar-toggle").click();
    await expect(page.locator(".ios-chat-split .mobile-split-master")).toBeVisible();
    await expect(page.locator(".ios-chat-split .mobile-split-detail")).not.toBeVisible();
    await page.getByTestId("session-sidebar").getByRole("button", { name: "Back" }).click();
    await expect(page.locator(".ios-chat-split .mobile-split-detail")).toBeVisible();
    expect(await page.locator('[data-testid="chat-session-layout"]').evaluate((node) =>
      node.getBoundingClientRect().height)).toBeGreaterThan(400);
    await page.screenshot({ path: "test-results/mobile/ipad-assistant.png" });
  } finally {
    await context.close();
  }
});

const viewports = [
  ["iphone-se", 375, 667], ["iphone-se-landscape", 667, 375], ["iphone-max", 430, 932], ["iphone-landscape", 932, 430],
  ["ipad-mini-portrait", 744, 1133], ["ipad-mini-landscape", 1133, 744],
  ["ipad-11-portrait", 834, 1194], ["ipad-11-landscape", 1194, 834],
  ["ipad-13-portrait", 1032, 1376], ["ipad-13-landscape", 1376, 1032],
  ["split-third", 375, 1024], ["split-half", 507, 1024], ["split-two-thirds", 683, 1024],
  ["fold-single", 673, 841], ["fold-spanned", 1114, 705], ["tablet-mid", 600, 960],
] as const;

const routes = [
  "overview", "history", "summary", "wallets", "comparison", "cost-basis", "coins/BTC",
  "more", "settings", "settings/configuration?section=sources", "settings/appearance?section=theme",
  "settings/data?section=backup", "settings/systemInfo", "settings/assistant", "settings/sync",
  "goals", "rebalance", "assistant",
];

test("phone landscape assistant keeps thread, actions, and composer inside side safe areas", async ({ browser }) => {
  const context = await browser.newContext({ userAgent: iPhoneUserAgent,
    viewport: { width: 667, height: 375 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await installTauriBridge(page, { richPortfolio: true });
    await page.goto("/#/assistant");
    await expect(page.getByTestId("chat-thread")).toBeVisible();
    await page.getByRole("button", { name: "Portfolio summary" }).click();
    await expect(page.getByTestId("quick-action-analysis")).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--mobile-safe-left", "44px");
      document.documentElement.style.setProperty("--mobile-safe-right", "34px");
    });
    for (const selector of ['[data-testid="chat-thread"]', ".ios-d3-quick-actions", ".ios-d3-chat-composer"]) {
      const inset = await page.locator(`.ios-d3-chat ${selector}`).evaluate((node) => {
        const style = getComputedStyle(node);
        return { left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight) };
      });
      expect(inset.left, selector).toBeGreaterThanOrEqual(44);
      expect(inset.right, selector).toBeGreaterThanOrEqual(34);
    }
  } finally {
    await context.close();
  }
});

for (const [name, width, height] of viewports) {
  for (const theme of ["light", "dark"] as const) {
    test(`${name} ${theme} route matrix fits the window without clipped text`, async ({ browser }) => {
      test.setTimeout(180_000);
      const context = await browser.newContext({
        userAgent: iPhoneUserAgent, viewport: { width, height }, hasTouch: true, isMobile: true,
        colorScheme: theme, reducedMotion: "reduce",
      });
      const page = await context.newPage();
      try {
        await page.clock.setFixedTime(new Date("2026-10-31T12:00:00Z"));
        const safeLeft = height < 500 ? 44 : 24;
        const safeRight = height < 500 ? 34 : 24;
        const safeTop = 12;
        const safeBottom = 20;
        await page.addInitScript(() => localStorage.setItem("track3-ui-theme", "system"));
        await installTauriBridge(page, { richPortfolio: true, seedRebalanceProfile: true });
        for (const route of routes) {
          await page.goto(`/#/${route}`);
          const main = page.locator("#app-main-content");
          await expect(main, `${name} ${theme} ${route}`).toBeVisible({ timeout: 30_000 });
          await expect(main).toHaveAttribute("data-route", `/${route.split("?")[0]}`, { timeout: 30_000 });
          if (route === "assistant") await expect(main.locator(".ios-d3-chat")).toBeVisible({ timeout: 30_000 });
          if (route === "history") await expect(main.locator(".history-mobile-list")).toBeVisible();
          if (route === "summary") await expect(main.locator(".d2-summary")).toBeVisible();
          if (route === "wallets") await expect(main.locator(width < 700 ? ".fd-wallets" : ".d2-wallets")).toBeVisible();
          if (route === "coins/BTC") await expect(main.locator(width < 700 ? ".fd-coin" : ".d2-coin")).toBeVisible();
          if (route === "cost-basis") await expect(main.locator(width < 700
            ? ".fidelity-cost-kpis" : ".cost-dashboard-metric").first()).toBeVisible();
          if (route === "settings/sync") await expect(page.locator(".sync-settings-page")).toBeVisible();
          if (route === "assistant") await expect(page.locator('[data-testid="chat-session-layout"], [data-testid="assistant-not-configured"]')).toBeVisible();
          await expect(page.locator("#app-main-content [aria-busy='true']")).toHaveCount(0);
          await page.evaluate(({ left, right, top, bottom }) => {
            document.documentElement.style.setProperty("--mobile-safe-left", `${left}px`);
            document.documentElement.style.setProperty("--mobile-safe-right", `${right}px`);
            document.documentElement.style.setProperty("--mobile-safe-top", `${top}px`);
            document.documentElement.style.setProperty("--mobile-safe-bottom", `${bottom}px`);
          }, { left: safeLeft, right: safeRight, top: safeTop, bottom: safeBottom });
          const size = width >= 1000 ? "wide" : width >= 700 ? "regular" : "compact";
          await expect(page.locator(".app-layout")).toHaveAttribute("data-width-class", size);
          await expect(page.locator(".app-layout")).toHaveAttribute("data-height-class", height < 500 ? "compact" : "regular");
          await expect(page.locator(size === "compact" ? ".mobile-tab-bar" : ".mobile-sidebar")).toBeVisible();
          await expect(page.locator(size === "compact" ? ".mobile-sidebar" : ".mobile-tab-bar")).toBeHidden();
          const layout = await page.evaluate(() => {
            const main = document.querySelector<HTMLElement>("#app-main-content")!;
            const style = getComputedStyle(main);
            return {
              documentWidth: document.documentElement.scrollWidth,
              mainWidth: main.getBoundingClientRect().width,
              paddingLeft: parseFloat(style.paddingLeft),
              paddingRight: parseFloat(style.paddingRight),
              paddingTop: parseFloat(style.paddingTop),
              paddingBottom: parseFloat(style.paddingBottom),
            };
          });
          expect(layout.documentWidth, `${name} ${theme} ${route}`).toBeLessThanOrEqual(width + 1);
          expect(layout.mainWidth, `${name} ${theme} ${route}`).toBeGreaterThan(0);
          if (route === "assistant" && size === "compact") {
            expect(layout.paddingLeft, `${name} ${theme} ${route}`).toBeGreaterThanOrEqual(safeLeft);
            expect(layout.paddingRight, `${name} ${theme} ${route}`).toBeGreaterThanOrEqual(safeRight);
            const chatInsets = await page.locator(
              '.ios-d3-chat [data-testid="chat-thread"], .ios-d3-quick-actions, .ios-d3-chat-composer',
            ).evaluateAll((nodes) => nodes.map((node) => {
              const style = getComputedStyle(node);
              return { left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight) };
            }));
            expect(chatInsets.length, `${name} ${theme} assistant content`).toBeGreaterThanOrEqual(2);
            for (const inset of chatInsets) {
              expect(inset.left, `${name} ${theme} assistant left`).toBeGreaterThanOrEqual(safeLeft);
              expect(inset.right, `${name} ${theme} assistant right`).toBeGreaterThanOrEqual(safeRight);
            }
          } else {
            expect(layout.paddingLeft, `${name} ${theme} ${route}`).toBeGreaterThanOrEqual(safeLeft);
            expect(layout.paddingRight, `${name} ${theme} ${route}`).toBeGreaterThanOrEqual(safeRight);
          }
          expect(layout.paddingTop, `${name} ${theme} ${route}`).toBeGreaterThanOrEqual(safeTop);
          expect(layout.paddingBottom, `${name} ${theme} ${route}`).toBeGreaterThanOrEqual(safeBottom);
          if (route === "assistant" && width < 700) {
            const edges = await page.locator(".ios-d3-chat").evaluate((chat) => {
              const main = document.querySelector("#app-main-content")!.getBoundingClientRect();
              const content = chat.getBoundingClientRect();
              return { left: content.left - main.left, right: main.right - content.right };
            });
            expect(Math.abs(edges.left), `${name} ${theme} chat left`).toBeLessThanOrEqual(1);
            expect(Math.abs(edges.right), `${name} ${theme} chat right`).toBeLessThanOrEqual(1);
          }
          const navigation = page.locator(size === "compact" ? ".mobile-tab-bar a" : ".mobile-sidebar a");
          await expect.poll(() => navigation.evaluateAll((nodes) => nodes.map((node) => {
            const box = node.getBoundingClientRect();
            return box.width >= 44 && box.height >= 44;
          })), { message: `${name} ${theme} ${route} nav targets`, timeout: 15_000 })
            .toEqual(Array(size === "compact" ? 4 : 11).fill(true));
          const clipped = await page.evaluate(() => {
            const root = document.querySelector("#app-main-content")!;
            return [...root.querySelectorAll<HTMLElement>("*")]
              .filter((node) => node.childElementCount === 0 && node.textContent?.trim() && node.getClientRects().length)
              .filter((node) => {
                const style = getComputedStyle(node);
                return style.visibility !== "hidden" && style.textOverflow !== "ellipsis" &&
                  !node.closest(".sr-only, [aria-hidden='true']") &&
                  node.scrollWidth > node.clientWidth + 1;
              })
              .slice(0, 5).map((node) => ({
                text: node.textContent?.trim().slice(0, 60),
                className: node.className,
                over: node.scrollWidth - node.clientWidth,
              }));
          });
          expect(clipped, `${name} ${theme} ${route} clipped text`).toEqual([]);
          const smallTargets = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(
            "#app-main-content button, #app-main-content a[href]",
          )].filter((node) => {
            const box = node.getBoundingClientRect();
            const minimum = 44;
            return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== "hidden" &&
              !node.closest("[aria-hidden='true'], .sr-only") &&
              (box.width < minimum || box.height < minimum);
          }).slice(0, 5).map((node) => ({
            label: node.getAttribute("aria-label") ?? node.textContent?.trim().slice(0, 45),
            className: node.className,
            width: Math.round(node.getBoundingClientRect().width),
            height: Math.round(node.getBoundingClientRect().height),
          })));
          expect(smallTargets, `${name} ${theme} ${route} touch targets`).toEqual([]);
          if (route === "summary") {
            await expect(page.locator(".ath-card [role='progressbar'] + div, .fd-ath [role='progressbar'] + div")).toHaveCount(1);
          }
          const overlap = await page.evaluate(() => {
            for (const selector of [".t3-overview-grid", ".profit-metrics-mobile", ".analytics-tile-grid",
              ".cost-dashboard-primary", ".coin-metric-grid", ".comparison-total-grid", ".ath-card [role='progressbar'] + div",
              ".profit-period-grid", ".history-detail-tools"]) {
              const grid = document.querySelector<HTMLElement>(selector);
              if (!grid || !grid.getClientRects().length) continue;
              const boxes = [...grid.children].filter((node) => node.getClientRects().length)
                .map((node) => node.getBoundingClientRect());
              for (let a = 0; a < boxes.length; a++) for (let b = a + 1; b < boxes.length; b++) {
                const x = Math.min(boxes[a].right, boxes[b].right) - Math.max(boxes[a].left, boxes[b].left);
                const y = Math.min(boxes[a].bottom, boxes[b].bottom) - Math.max(boxes[a].top, boxes[b].top);
                if (x > 2 && y > 2) return { selector, a, b, x, y };
              }
            }
            return null;
          });
          expect(overlap, `${name} ${theme} ${route}`).toBeNull();
          if (route === "overview" && size === "wide") {
            const columns = await page.locator(".t3-overview-grid").evaluate((node) =>
              getComputedStyle(node).gridTemplateColumns.split(" ").length);
            expect(columns).toBe(12);
            const holdings = page.locator(".t3-grid-holdings");
            await expect(holdings.locator(".t3-holdings-row").first()).toBeVisible();
            expect(await holdings.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
          }
          if (route === "overview" && size !== "compact") {
            await expect(page.locator(".mobile-hero-dates")).toBeVisible();
            const chart = await page.evaluate(() => {
              const card = document.querySelector(".mobile-hero-card")!.getBoundingClientRect();
              const plot = document.querySelector(".mobile-hero-chart")!.getBoundingClientRect();
              const dates = document.querySelector(".mobile-hero-dates")!.getBoundingClientRect();
              return { plotBottom: plot.bottom, datesBottom: dates.bottom, cardBottom: card.bottom };
            });
            expect(chart.plotBottom, `${name} ${theme} plot`).toBeLessThanOrEqual(chart.cardBottom);
            expect(chart.datesBottom, `${name} ${theme} dates`).toBeLessThanOrEqual(chart.cardBottom);
          }
          if (route === "summary") {
            await expect(page.locator(".d2-summary")).toHaveAttribute("aria-busy", "false");
            if (size === "compact") {
              const columns = await page.locator(".fd-three").evaluate((node) =>
                getComputedStyle(node).gridTemplateColumns.split(" ").length);
              expect(columns).toBe(3);
            } else {
              const columns = await page.locator(".profit-metrics-mobile").evaluate((node) =>
                getComputedStyle(node).gridTemplateColumns.split(" ").length);
              expect(columns).toBe(3);
            }
            if (size === "wide") {
              const tiles = await page.locator(".analytics-tile-grid").evaluate((node) =>
                getComputedStyle(node).gridTemplateColumns.split(" ").length);
              expect(tiles).toBe(2);
            }
          }
          if (route === "cost-basis") {
            const columns = await page.locator(size === "compact" ? ".fidelity-kpi-secondary" : ".cost-dashboard-primary").evaluate((node) =>
              getComputedStyle(node).gridTemplateColumns.split(" ").length);
            expect(columns).toBe(2);
          }
          if (route === "coins/BTC") {
            if (size === "compact") {
              const columns = await page.locator(".fd-position-grid").evaluate((node) =>
                getComputedStyle(node).gridTemplateColumns.split(" ").length);
              expect(columns).toBe(2);
              const first = await page.locator(".fd-position-grid > :first-child").boundingBox();
              const third = await page.locator(".fd-position-grid > :nth-child(3)").boundingBox();
              expect(Math.abs(first!.x - third!.x)).toBeLessThanOrEqual(1);
            } else {
              const span = await page.locator(".coin-metric-grid > :first-child").evaluate((node) =>
                getComputedStyle(node).gridColumnStart);
              expect(span).toBe("span 2");
            }
          }
          if (route === "history") {
            await page.locator(".history-mobile-snapshot-button").first().click();
            if (size === "wide") {
              await expect(page.getByRole("region", { name: "Snapshot details" })).toBeVisible();
              await expect(page.locator(".history-mobile-list")).toBeVisible();
              await page.getByRole("region", { name: "Snapshot details" }).getByRole("button", { name: "Close" }).click();
            } else if (size === "compact") {
              const detail = page.getByRole("dialog", { name: "Snapshot details" });
              await expect(detail).toBeVisible();
              await detail.getByRole("button", { name: "Back" }).click();
            } else {
              const sheet = page.getByRole("dialog", { name: "Snapshot details" });
              await expect(sheet).toBeVisible();
              await sheet.getByRole("button", { name: "Close" }).click();
            }
          }
          if (route === "settings/appearance?section=theme" && size === "wide") {
            await expect(page.locator(".ios-d3-settings .mobile-split-master")).toBeVisible();
            await expect(page.locator(".ios-d3-settings .mobile-split-detail")).toBeVisible();
          }
          if (["ipad-mini-portrait", "ipad-13-landscape", "iphone-landscape", "fold-spanned"].includes(name)
            && ["overview", "history", "summary", "settings/appearance?section=theme"].includes(route)) {
            mkdirSync("test-results/mobile", { recursive: true });
            await page.screenshot({ path: `test-results/mobile/wide-${name}-${theme}-${route.replaceAll("/", "-").replace("?", "-")}.png` });
          }
          if (route === "settings/sync" &&
            ["ipad-mini-landscape", "ipad-13-portrait", "fold-spanned"].includes(name)) {
            mkdirSync("test-results/mobile/sync-layout", { recursive: true });
            await page.screenshot({ path: `test-results/mobile/sync-layout/${name}-${theme}.png`, fullPage: true });
          }
        }
      } finally {
        await context.close();
      }
    });
  }
}
