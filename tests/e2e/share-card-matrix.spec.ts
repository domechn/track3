import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

// Owner report: with every option off the card was six coin names and a third of blank card.
// Renders every option combination that changes the layout with the real canvas and checks
// that no card body has a large empty area. SHARE_MATRIX_DIR keeps the PNGs for review.
const output = process.env.SHARE_MATRIX_DIR;

type Combo = { topN: 3 | 5 | 10; allocation: "off" | "pie" | "bars"; ret: boolean; money: boolean; orientation: "portrait" | "landscape" };
const combos: Combo[] = [];
for (const orientation of ["portrait", "landscape"] as const)
  for (const topN of [3, 5, 10] as const)
    for (const allocation of ["off", "pie", "bars"] as const)
      for (const ret of [false, true])
        for (const money of [false, true]) combos.push({ topN, allocation, ret, money, orientation });

export const comboName = (combo: Combo) =>
  `${combo.orientation}-top${combo.topN}-alloc_${combo.allocation}-ret_${combo.ret ? "on" : "off"}-money_${combo.money ? "on" : "off"}`;

test("share card has no large blank area for any option combination", async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  test.skip(testInfo.project.name !== "desktop");
  // Any static file: the modules are imported from the dev server, the app is not booted.
  await page.goto("/track3.png");
  const results = await page.evaluate(async (list) => {
    await import("/node_modules/@fontsource-variable/public-sans/index.css" as string);
    const render = await import("/src/components/share-card/render.ts" as string);
    await (await import("/src/components/share-card/export.ts" as string)).waitForCardFonts();
    const model = await import("/src/components/share-card/model.ts" as string);
    const en = (await import("/src/i18n/locales/en.json" as string)).default as Record<string, string>;
    const t = (key: string) => en[key] ?? key;
    const symbols = ["BTC", "ETH", "SOL", "BNB", "USDT", "AAPL", "NVDA", "DOGE", "XRP", "ADA", "TON", "LINK", "DOT"];
    const weights = [38, 21, 11, 7, 5, 4, 3.5, 2.8, 2.2, 1.8, 1.4, 1.2, 1.1];
    const total = 128_456.78;
    const holdings = symbols.map((symbol, index) => ({
      key: `crypto:${symbol}`, symbol, assetType: "crypto", amount: (index + 1) * 1.234, value: total * weights[index] / 100, percentage: weights[index],
    }));
    const coins = Object.fromEntries(holdings.map((holding, index) => [holding.key, { percentage: (index % 3 === 0 ? -1 : 1) * (3.1 + index * 1.7), value: (index % 3 === 0 ? -1 : 1) * (412.5 + index * 97) }]));
    const input = { holdings, totalValue: total, partial: false, asOf: new Date(2026, 9, 31), returns: { status: "ok", percentage: 4.82, pnl: 5_903.11, coins } };
    const out: { name: string; png: string; blank: number }[] = [];
    for (const combo of list) {
      const options = {
        ...model.defaultShareOptions(combo.index % 2 ? "dark" : "light", combo.orientation),
        topN: combo.topN,
        showAllocation: combo.allocation !== "off",
        allocationStyle: combo.allocation === "bars" ? "bars" : "pie",
        showReturn: combo.ret,
        showTotal: combo.money, showPnl: combo.money, showCoinDetails: combo.money,
      };
      const card = model.buildShareCardModel({ input, options, currency: { currency: "USD", alias: "USD", symbol: "$", rate: 1 }, quoteColor: "green-up-red-down", t, locale: "en" });
      const { width, height } = render.shareCardSize(card);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      render.drawShareCard(ctx, card);
      // Largest empty rectangle in the body (below the title, above the footer rule, inside
      // the side padding), on a 16 px grid, as a share of the body area.
      const cell = 16;
      const top = 250, bottom = height - 72 - 34 - 24, left = 72, right = width - 72;
      const data = ctx.getImageData(0, 0, width, height).data;
      const bg = [data[(20 * width + 20) * 4], data[(20 * width + 20) * 4 + 1], data[(20 * width + 20) * 4 + 2]];
      const cols = Math.floor((right - left) / cell), rows = Math.floor((bottom - top) / cell);
      const heights = new Array(cols).fill(0);
      let best = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          let blank = true;
          for (let y = top + r * cell; blank && y < top + (r + 1) * cell; y += 2)
            for (let x = left + c * cell; x < left + (c + 1) * cell; x += 2) {
              const i = (y * width + x) * 4;
              if (Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]) > 12) { blank = false; break; }
            }
          heights[c] = blank ? heights[c] + 1 : 0;
        }
        const stack: number[] = [];
        for (let c = 0; c <= cols; c++) {
          const h = c === cols ? 0 : heights[c];
          while (stack.length && heights[stack[stack.length - 1]] >= h) {
            const top = heights[stack.pop()!];
            const from = stack.length ? stack[stack.length - 1] + 1 : 0;
            best = Math.max(best, top * (c - from));
          }
          stack.push(c);
        }
      }
      out.push({ name: combo.name, png: canvas.toDataURL("image/png"), blank: best / (cols * rows) });
    }
    return out;
  }, combos.map((combo, index) => ({ ...combo, index, name: comboName(combo) })));

  if (output) mkdirSync(output, { recursive: true });
  const report = results.map(({ name, blank }) => `${name}\t${(blank * 100).toFixed(1)}%`).join("\n");
  if (output) {
    for (const { name, png } of results) writeFileSync(`${output}/${name}.png`, Buffer.from(png.split(",")[1], "base64"));
    writeFileSync(`${output}/blank.tsv`, report + "\n");
  }
  const worst = results.filter(({ blank }) => blank > 0.15).map(({ name, blank }) => `${name} ${(blank * 100).toFixed(1)}%`);
  expect(worst, report).toEqual([]);
});
