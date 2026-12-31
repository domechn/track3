# Combine fiat into USD

`configs.groupFiat` (Settings → Currency & display, next to "Group USD stablecoins" on desktop, iPad and iPhone; zh "合并法币为美元"). Default off.

## What it does

With the switch on, all fiat cash is shown as one row `USD`, labelled "Fiat cash" (法币现金). Fiat cash means fiat Others entries (stored as stock `<CODE>..FIAT`) and IBKR cash: the rows `isCashHolding()` accepts. The row's amount and value are the sum of the USD values, at price 1. Stablecoins are crypto and stay under their own switch. A crypto token or a stock with the symbol USD never merges into it.

Opening the row shows `CombinedFiatDetail` (`src/components/combined-fiat-detail.tsx`). It lists each currency of the latest complete snapshot in the range, with the amount in its own currency, units per USD and the USD value. It also shows the change since the first snapshot in the range, split into currency moved in or out (valued at the later rate) and the exchange-rate effect.

The combined row's change, return and P&L always come from the per-currency data (`combinedFiatChange()`, `combineProfitCoins()` in `src/middlelayers/fiat-combine.ts`). They are never a delta of the combined amount, because that amount is a USD figure and its delta would turn an FX move into a trade.

## Display only

Unlike `groupUSD` (applied in the refresh pipeline, `portfolio-baseline.ts`), nothing in refresh, persistence, sync, export, import, cost basis, rebalance, goals or the assistant reads `groupFiat`. Display queries take an optional `{ groupFiat: true }` argument (`groupFiatArgs()` passes none when off, so calls with the switch off are unchanged). SQL display queries use `sqlDisplayIdentity()` for the same rule on stored rows.

The switch writes only row 12 (`saveGroupFiat()`), and only the one key. It does not go through the full settings save, which re-encrypts rows 10, 11 and 20 with fresh nonces. Turning it off removes the key, so on → off leaves the database byte-identical (`group-fiat-storage.test.ts`, `tests/e2e/group-fiat.spec.ts`, `tests/e2e/ios-group-fiat.spec.ts`). The setting syncs with the other settings in row 12. After a sync pull the view rereads it through the data-changed reload.

## Older releases

`node scripts/compat/run-group-fiat.mjs` runs `src/test/compat/group-fiat.test.ts` against the real `app-v0.9.33` and `app-v0.9.32` code. Both behave the same way:

- **Load:** `getConfiguration()` parses the key and writes nothing. `configurationToForm()` never reads it, so the release shows nothing and behaves as before.
- **Save:** the settings page rebuilds `configs` from its form (`{ groupUSD, hideInactive }`), so the key is dropped and every other setting is kept. This build then reads the setting as off.

## Inventory

Every place that groups or lists holdings by symbol, and whether it combines.

| Place | Combines | Notes |
| --- | --- | --- |
| Overview holdings list (desktop `latest-assets-percentage.tsx`, mobile `latest-assets-percentage.tsx`, iPhone `overview-fidelity.tsx`) | Yes | "Fiat cash" label; 7D change is the FX effect on held currency (`holdingsWeekPriceChanges`), deposits are not a price change |
| Allocation donut / percentages (`queryLatestAssetsPercentage`) | Yes | |
| What moved / best-day contribution (`overview-panels.tsx`, iPhone overview) | Yes | Sum of per-currency value deltas (`relabelFiatRows`) |
| Overview Profit card (desktop and mobile `profit.tsx`) | Yes | `combineProfitCoins`; percentage shown as "—" |
| Trend series: top-N, percentage change, rank, top-coin sparklines (`charts-timeseries.ts`) | Yes | SQL display identity; combined price is 1 |
| Summary P&L movers, market card, attribution (desktop and mobile) | Yes | Attribution keeps each currency's FX move as a price effect, never a flow |
| Summary monthly/yearly "N up / N down" coin counts (`profit-summary.tsx`) | No | Counts each currency's P&L row; month and year totals are unaffected |
| Wallets / sources (`wallets-fidelity.tsx`, `wallet-source-changes.tsx`, iPhone `wallet-fidelity.tsx`) | Yes | Combined per source |
| Comparison (desktop and mobile) | Yes | Built from raw rows; "same amounts" uses each currency's amounts |
| Coin page for `fiat:USD` (desktop and mobile `coin-analytics.tsx`) | Yes | Opens the per-currency detail instead of a coin page |
| Share card holdings and returns (`share-card/use-share-data.ts`) | Yes | |
| Partial-refresh notice (`partial-overview.tsx`) | No | Lists what each source contributed to one partial snapshot |
| History list and snapshot detail (`charts-history.ts`, history pages) | No | Records of stored rows |
| Transactions, cost basis, split transaction | No | Transaction records per currency |
| Refresh, persistence, sync, export/import, backup | No | Stored data never changes |
| Rebalance targets and goals | No | Unchanged; rebalance already rejects fiat targets |
| Alerts | No | Evaluated on stored rows |
| Assistant tools and insights | No | Unchanged |
| Settings → Sources custom assets | No | Configuration list, one entry per currency |
| Header and live totals | n/a | Totals do not change |
