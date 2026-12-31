# Project Guidelines

## Project Overview

Track3 is a privacy-focused desktop cryptocurrency portfolio tracker built with **Tauri v2** (Rust backend + React frontend). It aggregates balances from centralized exchanges (CEX) and web3 wallets, storing portfolio data locally in SQLite and encrypting sensitive configuration and chat content.

## Architecture

### Desktop and iOS split

- `src/main.tsx` selects the desktop `src/App.tsx` or lazy-loaded `src/mobile/App.tsx` once at startup. Keep mobile imports behind this boundary.
- `src/components/` is the desktop presentation. `src/mobile/components/` holds the iPhone presentation and mobile component tests. Share unchanged components by importing from `src/components/`; keep portfolio and persistence logic in `src/middlelayers/` once.
- `src/style.css` and desktop Tailwind settings are desktop defaults. Mobile styles load from `src/mobile/ios-style.css` and `src/mobile/components/mobile/mobile.css`.
- Existing translation keys retain desktop wording in `src/i18n/locales/`. The mobile provider uses `src/mobile/en.json` and `src/mobile/zh.json` for mobile copy.
- iOS Rust and native code goes behind `cfg(target_os = "ios")` or `cfg(mobile)`. Put iOS configuration in `src-tauri/tauri.ios.conf.json` and permissions in `src-tauri/capabilities/mobile.json`; keep desktop config and permissions stable.
- Run `corepack yarn tsc --noEmit`, `corepack yarn vitest run`, `corepack yarn playwright test --project=desktop`, and `corepack yarn playwright test --project=mobile` from the repository root. Run `cargo test --locked -p track3-pure-tests --lib` from `src-tauri/`. macOS CI also builds and launches the iOS simulator app.

### Two-Layer Structure

- **`src/`** — React/TypeScript frontend (Vite, Tailwind CSS, shadcn/ui)
- **`src-tauri/`** — Rust backend (Tauri v2, SQLite via sqlx)

### Frontend Layers (`src/`)

1. **Components** (`src/components/`) — React UI. Uses shadcn/ui primitives in `ui/`, feature components at top level (overview, analytics, configuration, etc.)
2. **Middlelayers** (`src/middlelayers/`) — Core business logic:
   - `datafetch/coins/cex/` — CEX exchange integrations (Binance, OKX, Gate, Kraken, Bybit, Bitget, Coinbase, HTX, MEXC, plus catch-all `others.ts`)
   - `datafetch/coins/` — Blockchain fetchers (BTC, ETH/ERC20, SOL, DOGE, TRC20, TON, SUI) plus `stable.ts` stablecoin mapper, `price.ts` price aggregation, and catch-all `others.ts`
   - `datafetch/coins/stock/` — Stock asset data fetching (IBKR broker via `ibkr.ts`, `stock-analyzer.ts`)
   - `datafetch/utils/` — HTTP client, caching, async helpers
   - `database.ts` — SQLite abstraction layer
   - `configuration.ts` — Encrypted config management
   - `types.d.ts` — Core TypeScript type definitions
3. **Utils** (`src/utils/`) — Pure utility functions
4. **i18n** (`src/i18n/`) — Lightweight in-house i18n system (English + Simplified Chinese)

Additional wiring:

- Frontend UI lives in `src/components/`; domain/data orchestration lives in `src/middlelayers/`.
- App shell uses `ThemeProvider` and `ChartResizeContext` in `src/App.tsx`.
- Navigation is `react-router-dom` with `HashRouter`/`Routes` in `src/components/index/index.tsx`.
- Rebalance page is lazy loaded at `#/rebalance`; navigation entries are in `src/components/index/main-nav.tsx` and `src/components/sidebar/index.tsx`. Targets, portfolio loading, CSV formatting, and the pure calculator live in `src/middlelayers/rebalance.ts`.
- History list pages use `queryHistoricalPage()` in `src/middlelayers/charts-history.ts`: SQL returns a count, one page of snapshot totals, the next snapshot for change, asset counts, and seven logo previews. `queryHistoricalDetail()` loads one snapshot's assets and transactions when its dialog opens. Keep the list page size and detail table window bounded; preserve `DataChangedContext` reloads and the optimistic delete/undo flow.
- Large time-series queries in `src/middlelayers/charts-timeseries.ts` aggregate in SQL. Chart components keep the returned full series for totals and tooltips, and use `downsampleIndices()` in `src/middlelayers/chart-downsample.ts` to bound plotted points by chart width while retaining endpoints and extremes.
- Tauri backend commands/plugins are wired in `src-tauri/src/app.rs`, which desktop `main.rs` and the iOS library entry use; frontend calls via `invoke()` and Tauri plugins.
- CEX fetchers follow the `Exchanger` pattern in `src/middlelayers/datafetch/coins/cex/cex.ts`.
- State machines are documented in `docs/state-machines/` (one mermaid diagram and one transition table per machine, indexed in its `README.md`); update the matching file when a state or transition changes. Frontend machines (updater, Pro checkout, key rotation dialog, sources auto-save, alert rules, background auto backup) are in `app.md`, which also holds the UI conventions: the phase is exposed as `data-state` on the element that represents the machine, a failed step is its own state, and tests wait on the marker instead of sleeping or matching copy. `src/test/state-machine-docs.test.ts` checks that each frontend page is linked from the README and names every state value in the code.


### Rust Backend (`src-tauri/`)

Exposes Tauri commands to frontend via `invoke()`:

- `query_coins_prices` — CoinGecko price queries
- `encrypt` / `decrypt` — Config encryption via magic-crypt

Key files: `main.rs` (desktop entry), `app.rs` (shared commands and setup), `info.rs` (CoinGecko), `migration.rs` (DB versioning), `ent.rs` (encryption), `lib.rs` (module declarations), `types.rs` (shared Rust structs)

### Database

SQLite with versioned migrations in `src-tauri/migrations/` (`init`, `v01t02`, `v02t03`, `v03t04`, `v04t05`, `v06t07`, `v07t08`, `v08t09`, `v094t095`). Key tables: `assets_v2`, `asset_prices`, `configuration`, `currency_rates`, `transactions`, `chat_sessions`, `rebalance_profiles`, `alert_rules`/`alert_history`, `history_snapshots`, `snapshot_partial`, `sync_state`, `sync_applied_objects`, and `sync_manifest_cache`. All 0.9.0 SQL (rebalance, alerts, history snapshots, sync state) lives in `v08t09` and runs inside the single 0.9.0 migration and repair step. The sync manifest cache and snapshot partial SQL live in `v094t095` with `init` copies; startup also repairs the tables for app versions at least 0.9.0 so existing 0.9.4 databases work before the next version bump. Fresh installs create the same tables from `init/` (`INITIALIZATION_SCRIPTS` in `database_path.rs`), so every new table's SQL must exist in BOTH `init/` and the versioned directory; a pure-tests assertion keeps the copies identical. The `v08t09` migration stores one validated target profile in `rebalance_profiles`; the calculator keeps any unspent amount in a `CASH` reserve row so signed trade values sum to injected cash at 0.01 base-currency precision.

## Code Style

- App TSX uses the project Radix Select instead of native `<select>`; any required exception needs a same-line `// native-select-ok: <reason>` comment.

- TypeScript is strict (`tsconfig.json`); fix types instead of suppressing.
- Use path alias `@/*` for local imports (`tsconfig.json`, `vite.config.ts`).
- Keep existing file naming: kebab-case component files in `src/components/`.
- Follow local style per file: TSX often uses semicolons, middlelayers frequently omit them—match nearby code.
- Rust code in `src-tauri/src/` follows `rustfmt` defaults.

## Key Patterns

- **Path alias:** `@/*` maps to `./src/*` (configured in tsconfig + vite)
- **Hash-based routing:** Required for Tauri's `file://` protocol
- **State management:** React Context API (no Redux); `use-chat.ts` for assistant state
- **CEX Analyzer pattern:** Each exchange implements an `Analyzer` interface in `datafetch/coins/cex/`
- **Caching:** Memory + localStorage with TTL in `datafetch/utils/`
- **Async:** Bluebird promises for parallel data fetching with progress callbacks
- **Pro license:** JWT-based, unlocks additional EVM chain support
- **Repo-local skill:** `.agents/skills/version-upgrade/SKILL.md` documents the standard Track3 version bump workflow

## Development Methodology

This project follows **Test-Driven Development (TDD)**. All new features and bug fixes must be written in this order:

1. **Write a failing test** first that defines the expected behavior.
2. **Write the minimal implementation** to make the test pass.
3. **Refactor** the code while keeping tests green.

Tests live alongside the code they test (co-located `*.test.tsx` / `*.test.ts` files under `src/`). Use Vitest as the test runner.

## Build and Test

```bash
corepack yarn install          # Install frontend dependencies
corepack yarn dev              # Frontend dev (Vite)
corepack yarn tauri dev        # Desktop dev (starts Vite on port 1420 + Tauri)
corepack yarn build            # TypeScript compile + Vite production build (frontend only)
corepack yarn preview          # Preview Vite production build
corepack yarn tauri build      # Build distributable desktop app
corepack yarn update-release   # Release metadata
```

Tests run via Vitest (`corepack yarn test` or `corepack yarn test:watch` for watch mode). All new code must include co-located tests.

History performance fixtures live in `src/test/history-fixtures.ts`. The SQL and UI regressions assert row and query counts for large data without wall-clock thresholds (`charts-history-page.test.ts`, `charts-timeseries-large.test.ts`, `historical-data-performance.test.tsx`).

Assistant prompt, skill, orchestrator, provider, and chat-loop changes should run the offline golden suite in `corepack yarn test`. The optional live model check is `corepack yarn eval` with `EVAL_ENDPOINT`, `EVAL_API_KEY`, and `EVAL_MODEL`; see `docs/assistant-eval.md`.

## Build Requirements

- Node.js 24+, Yarn 4.x (via Corepack), Rust 1.94.1+
- macOS: Xcode CLI tools
- Linux: `libwebkit2gtk-4.0-dev`, `libappindicator3-dev`, and related system libs
- Windows: MSVC toolchain

## Project Conventions

- Config is YAML split across fixed IDs in `configuration` table (`10`,`11`,`12`; legacy `1`) in `src/middlelayers/configuration.ts`.
- Encrypted config values are prefixed `!ent:` and use Rust `encrypt`/`decrypt` commands.
- `saveLicense()` uses encrypted storage (ID `997`); do not treat license as plain text config.
- Wallet/exchange identities are md5-hashed (`src/middlelayers/wallet.ts`).
- Fiat Others holdings (`kind: fiat` with a matching `kindSymbol`) are `assetType: "fiat"` in the app but are never persisted with that type: rows, transactions, exports and rebalance targets store them as stock `<CODE>..FIAT` through `src/middlelayers/entities/fiat-storage.ts`, because 0.9.32 rejects any other type. Read rows through `selectFromDatabase*` or the handlers (they decode); keep sync and import reads raw. `node scripts/compat/run-fiat-0932.mjs` checks this against the release (`docs/sync.md`).
- "Combine fiat into USD" (`configs.groupFiat`, `src/middlelayers/fiat-combine.ts`) is display only: never apply it in refresh, persistence, sync, export, cost basis, rebalance, goals or the assistant, and write it with `saveGroupFiat()` (row 12 only). The combined row's change and P&L come from per-currency data. Inventory and release behaviour: `docs/group-fiat.md`; `node scripts/compat/run-group-fiat.mjs` checks 0.9.33 and 0.9.32.
- Keep HTTP calls in data fetchers on `@tauri-apps/plugin-http` wrapper (`src/middlelayers/datafetch/utils/http.ts`), not browser fetch.
- Cache fetch-heavy paths via `CacheCenter` (`src/middlelayers/datafetch/utils/cache.ts`) with explicit TTL seconds.
- Skill-related Vitest files live under `src/test/skills/`.
- Sync protocol, bucket setup, and recovery limits are documented in `docs/sync.md`.
- Sync settings live in `src/components/settings/sync.tsx`; `src/middlelayers/sync/runtime.ts` owns the in-memory passphrase and scheduler. Encrypted local configuration ID `991` holds S3 credentials and is never synced.
- Biometric sync unlock (macOS and iOS/iPadOS, off by default) keeps the sync root key in the system keychain. macOS has two modes: `strong` (data protection keychain, needs the keychain entitlement) and `app-gated` (login keychain plus Track3's own `LAContext` prompt, used by the ad-hoc signed release; weaker, and the settings row must keep saying so). Its state machine is `src/middlelayers/sync/biometric-key.ts`, the runtime owns it (`enableBiometricUnlock`, `disableBiometricUnlock`, `tryBiometricUnlock`), and the native side is `src-tauri/src/sync_biometric.rs` (pure), `macos_biometric.rs` and the `track3_ios_sync_key_*` functions in `Track3Native.swift`. Read `docs/sync-biometric-unlock.md` before changing it: the key must never be logged or put in an error, only a header mismatch deletes it, and a new `sync_biometric_*` command must be added to all four handler lists in `app.rs`.
- The app starts sync only after the user unlocks each session. A successful refresh schedules background sync; sync pulls use the existing soft refresh event. Keep delete/undo wired through `sync/delete-hook.ts`.
- Conditional S3 writes depend on both HTTP 409 and 412 conflict handling. Never retry a conditional PUT without disambiguating the outcome, and keep encryption and naming HKDF contexts separate.
- Sync state machines (scheduler, runtime mode, badge, config conflict) are documented in `docs/state-machines/sync.md` with their transition tables and the `data-mode`, `data-busy`, `data-sync-state` and `data-sync-retry` test attributes. Every sync surface derives its state from `syncBadge()` in `src/middlelayers/ui-state/sync-badge.ts`; do not derive it again in a component.

## Internationalization (i18n)

Track3 supports **English** and **Simplified Chinese** through a lightweight in-house i18n system. There is no external i18n library — the implementation lives in `src/i18n/`.

### Module layout

- `src/i18n/index.tsx` — `I18nProvider`, `useTranslation()` hook, `Locale` type, `SUPPORTED_LOCALES`, `LOCALE_LABELS`, `localeLocalStorageKey` constant.
- `src/i18n/locales/en.json` — English strings.
- `src/i18n/locales/zh.json` — Chinese strings.

Both locale files MUST have identical key sets. The provider falls back to English when a key is missing in the active locale, and to the key string itself when neither locale has it.

### Provider

`I18nProvider` is mounted at the very top of `App` in `src/App.tsx`, wrapping `ThemeProvider`. `useTranslation()` returns a fallback `{ locale: "en", setLocale: noop, t: passthroughT }` when no provider is mounted (used in unit tests that do not wrap with the provider — the passthrough returns the English string for known keys).

### Hook API

```tsx
const { t, locale, setLocale } = useTranslation();
t("nav.overview"); // plain key
t("key.with.{placeholder}", ""); // key + optional fallback
// Template values are applied with String.prototype.replace, e.g.:
t("history.showing")
  .replace("{start}", String(loadedRangeStart))
  .replace("{end}", String(loadedRangeEnd));
```

`setLocale(next)` validates against `SUPPORTED_LOCALES`, updates React state, and persists to `localStorage` under `localeLocalStorageKey` (`"track3-ui-locale"`).

### Locale detection

`detectInitialLocale()` (in `src/i18n/index.tsx`) runs at provider mount:

1. Read `localStorage[localeLocalStorageKey]`; if present and supported, use it.
2. Otherwise inspect `navigator.language`; return `"zh"` when it starts with `"zh"`, else `"en"`.
3. Final fallback: `"en"`.

`document.documentElement.lang` is synced to the active locale on change.

### Settings integration

The user-facing language switcher lives in the **Appearance** tab of Settings (`src/components/appearance.tsx`):

- A new `Card` block (third in the top row) shows the currently selected language.
- A new `Card` section at the bottom of the page renders a `RadioGroup` over `SUPPORTED_LOCALES` with `LOCALE_LABELS` as labels.
- Selecting an option calls `setLocale(locale)` immediately — no `Update Preferences` button is required because language is not persisted through `middlelayers/configuration.ts`.
- Layout and existing theme/quote-color controls are unchanged.

### i18n rules (apply to any new or modified copy)

1. **Copy only.** Translate only user-facing text. Do not change layout, spacing, colors, or behavior when adding translations.
2. **Skip numbers, amounts, dates, ticker symbols, file paths, and config IDs.** These are formatted by utilities (`prettyNumberToLocaleString`, `date-fns`, etc.) and never go through `t()`.
3. **Use the existing key catalog.** Add new keys in a hierarchical, feature-prefixed form (e.g. `feature.section.label`) rather than generic names. Use lowercase dot-separated paths, never nested objects.
4. **Keep `en.json` and `zh.json` in lock-step.** Every key in one must exist in the other. CI/visual QA catches parity breaks because the provider falls back to English silently.
5. **String interpolation goes through `.replace("{name}", value)`.** Do not split a phrase across multiple `t()` calls or concatenate translated fragments.
6. **Render-time keys are OK, but key sets are static.** Keys are looked up at call time, so `t("section.title")` with a dynamic suffix is fine; do not change the JSON shape to support pluralization — keep keys flat.
7. **For dialog/destructive actions, the button label still translates.** The component primitives (`AlertDialogCancel`, `AlertDialogAction`, `Button`) accept a `children` prop, so pass `t("common.cancel")`, `t("common.delete")`, etc. There is no special handling for destructive vs. confirmatory buttons.
8. **Toast descriptions and alert dialog descriptions are translatable.** `useToast({ description: t("...") })` and `<AlertDialogDescription>{t("...")}</AlertDialogDescription>` are the standard patterns.
9. **Developer-only error strings (e.g. `throw new Error("...")`) are not translated.** They are surfaced to logs/devtools, not the UI.
10. **Asset type labels (e.g. `"stock"`, `"crypto"`) are protocol values, not i18n strings.** They come from `AssetType` and must remain stable across locales.

### Testing

- Unit tests render components without wrapping in `I18nProvider`. The `passthroughT` fallback keeps the existing assertions (which check for English strings) green. Do not change those assertions to translated values; instead, add new keys when adding new copy.
- For new tests that need a specific locale, wrap with `<I18nProvider>` and either rely on the initial-locale detection or mock `localStorage`.

### Adding a new language

1. Append the locale code to `SUPPORTED_LOCALES` and `LOCALE_LABELS` in `src/i18n/index.tsx`.
2. Update `detectInitialLocale()` with a detection rule for the new language.
3. Add `src/i18n/locales/<code>.json` containing every key from `en.json` translated.
4. Update the Appearance tab if you want to surface a custom label.

## Integration Points

- CoinGecko price integration uses Rust (`query_coins_prices`); exchange integrations, including Binance, use TypeScript adapters.
- Data persistence uses SQLite through `@tauri-apps/plugin-sql` in `src/middlelayers/database.ts`.
- File import/export uses `@tauri-apps/plugin-fs` in `src/middlelayers/datamanager.ts`.
- CI and release behavior are defined in `.github/workflows/`. Both pull request workflows start with a `pre-check` job (types, spec loading, unit tests related to the change) that every long job needs. Playwright runs in four shards per project, and `e2e`, `web` and `ios` are aggregate jobs that keep those check names. For pull requests `test-on-pr` runs the unit tests once (with coverage) and the desktop browser project, and `ios-foundation` runs the mobile project and the iOS app legs. Nightly master runs save the caches that pull requests restore.
- Under `CI`, Vitest uses a 15 s test timeout and Playwright a 10 s expect timeout with one retry. A browser test that passes on its retry is listed as flaky in the job summary; fix it instead of relying on the retry.
- Stock data from Interactive Brokers (`@stoqey/ibkr` via `stock/ibkr.ts`).
- Chat sessions are stored in the `chat_sessions` table and managed through `src/components/assistant/use-chat-sessions.ts`.
- A transaction is split into 2 to 10 parts by `applyTransactionSplit()` / `splitTransaction()` in `src/middlelayers/charts-profit.ts`, which call the `split_local_transaction` command (`split_transaction()` in `src-tauri/src/edit_log.rs`: one SQL transaction that deletes the row, inserts the parts and writes a `transaction`/`replace` edit-log row). The part amounts must add up to the original as exact decimals; `planSplit()` and `suggestTransferSplit()` in `src/middlelayers/transaction-split.ts` hold the invariant and the transfer detection, and the shared form is `src/components/split-transaction-form.tsx` (state machine in `docs/state-machines/split-transaction.md`, user guide in `docs/cost-basis.md`). Do not change `txnCreatedAt` of a part; the same-amount sync limitation is in `docs/sync.md`.
- Assistant writes are limited to `src/middlelayers/ai/actions/`. The model may call `propose_action`, but only the chat confirmation card may claim and execute a pending action. Action blocks and audit results live in the existing encrypted session file; the session claim must be persisted before execution. Do not add assistant paths to secrets, sync, history deletion, or refresh with new credentials. Date and comparison selections use the assistant action event and local storage.

## Security

- Never log API keys, secrets, passphrases, or decrypted config payloads.
- Preserve encryption flow when touching `configuration.ts`, `src-tauri/src/ent.rs`, or `license.ts`.
- Desktop installs use a random per-device key (`t3dk1:` prefix) in `.ent-key`; startup migrates installs still on the public `LEGACY_ENCRYPTION_KEY` (`src-tauri/src/key_rotation/device_key.rs`). The legacy key is for decryption only: never rotate or reset to it. Read `docs/device-key.md` before changing key storage. While a rotation journal is pending, writes are blocked in Rust and, through `initEncryptionWriteGate()` at boot, in the frontend gate; configuration deletes go through the `delete_configuration` command, never SQL.
- Capability scopes are narrow (`src-tauri/capabilities/migrated.json`, `mobile.json`): the HTTP scope lists fixed HTTPS hosts, and user-configured endpoints go through `userEndpointFetch()` (runtime grant via `allow_user_http_endpoint`). A new fixed host must be added to both capability files; `src/test/tauri-acl.test.ts` checks this. The desktop fs scope has no `$HOME/**`; user folders come from dialogs or the saved backup folder grant. See `docs/tauri-acl-audit.md`. Avoid adding new permissions unless required.
- The webview runs under the CSP in `src-tauri/tauri.conf.json` (`app.security.csp`); iOS adds `'unsafe-eval'` in `tauri.ios.conf.json` because iOS 15 WebKit has no `'wasm-unsafe-eval'`. Do not load remote scripts, styles, images or fonts.
- Keep `PRO_API_ENDPOINT` and license verification behavior intact unless task explicitly changes licensing.
