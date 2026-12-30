<p align="center">
    <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/brand/app-icon-dark.svg">
        <source media="(prefers-color-scheme: light)" srcset="docs/brand/app-icon-light.svg">
        <img src="images/app-icon.png" width="150" alt="Track3">
    </picture>
</p>

<h1 align="center">Track3</h1>

<div align="center">

### Track crypto and stock assets across exchanges, brokers and wallets

Built by [AckaLabs](https://ackalabs.xyz)

[![built by][built-by-image]][built-by-url]
[![license][license-image]][license-url]
[![release][release-image]][release-url]
[![last commit][last-commit-image]][last-commit-url]
[![wiki][wiki-image]][wiki-url]
[![website][website-image]][website-url]

[built-by-image]: https://img.shields.io/badge/built%20by-AckaLabs-blue.svg
[built-by-url]: https://ackalabs.xyz
[license-image]: https://img.shields.io/github/license/domechn/track3?color=blue
[license-url]: https://github.com/domechn/track3/blob/main/LICENSE
[release-image]: https://img.shields.io/github/v/release/domechn/track3?color=blue
[release-url]: https://github.com/domechn/track3/releases/latest
[last-commit-image]: https://img.shields.io/github/last-commit/domechn/track3?label=last%20commit
[last-commit-url]: https://github.com/domechn/track3/commits
[wiki-image]: https://img.shields.io/badge/wiki-by%20deepwiki-green?style=flat
[wiki-url]: https://deepwiki.com/domechn/track3
[website-image]: https://img.shields.io/badge/website-track3.dev-blue.svg
[website-url]: https://track3.dev

</div>

## Features

1. **Local-first desktop app. Portfolio assets and transactions are stored in a local SQLite database by default; no Track3 account is required.**
2. Connect Binance, OKX, Bitget, Kraken, Gate.io, Coinbase, Bybit, HTX, MEXC and Backpack. **Read-only access is enough.** Track3 shows your public IP in the exchange form to help with IP allowlists. API key guides: [Track3 docs](https://track3.dev/docs/), [Binance](https://track3.dev/docs/binance.html), [OKX](https://track3.dev/docs/okx.html), [Gate.io](https://www.gate.io/help/guide/common/17521/how-to-utilize-api), [MEXC](https://www.mexc.com/user/openapi).
3. Track BTC, ETH, BNB, SOL, DOGE, TON and SUI wallets without Pro.
4. Support stock broker positions from Interactive Brokers (IBKR) through Flex Web Service imports with Query ID and Token.
5. Charts show asset allocation, wallet proportion, position changes, and profit and loss.
6. Support data backup and restore. Users can export data to local files and import them to other devices, or share them between multiple devices by cloud drive ( e.g. iCloud ).
7. A five-step first-run guide introduces local storage, sources, history, planning tools, and backups on desktop, iPhone, and iPad. Replay it from Settings.
8. Optional [end-to-end encrypted multi-device sync](docs/sync.md) needs an S3-compatible bucket you own (for example, Cloudflare R2, MinIO, or AWS S3) and a sync passphrase. Goals and alerts stay on each device.
9. Goals and alerts, rebalance trade suggestions, cost basis and realized P&L, P&L attribution, and a Pro AI assistant using a model endpoint you configure.

### Automatic backup format

Automatic backups use `<autoBackupDir>/track3-backup/<clientID>/`. Each client has its own `metadata.json` and a `data/` directory with one JSON part per UTC month (`YYYY-MM.<hash8>.json`). Metadata lists each part's record count, UTF-8 byte length, and SHA-256 hash of the exact part text. Its `metaHash` is SHA-256 of the JSON without `metaHash`, with object keys sorted. Track3 writes changed parts first and replaces metadata last; imports verify hashes before loading each part.

Manual exports remain single JSON files. Upgraded installations still import the older `track3-auto-backup.json` when its client has no valid v2 backup. This sharing is one-way: older installations must upgrade to receive new automatic backups.

## Supported Sources

- Centralized exchanges: Binance, OKX, Bitget, Kraken, Gate.io, Coinbase, Bybit, HTX, MEXC, Backpack
- Wallets: BTC, ETH, BNB, SOL, DOGE, TON, SUI; TRON/TRC20 with Pro
- Stock brokers: Interactive Brokers (IBKR)

## Pro Users

Pro includes:

- 300 ERC20 wallet refreshes per month
- 300 TRON wallet refreshes per month
- Asset refreshes on supported EVM networks and for ERC20 tokens
- TRON wallet and TRC20 asset support
- Per-exchange and per-wallet Quick Look
- Real-time portfolio value in the top bar (desktop)
- Pro price source during refresh

One wallet refresh counts as one use; the app shows the reset date returned by the Pro service when available.
On desktop, open Settings → System. The single Pro card contains plan and renewal or expiry details, monthly refresh usage when available, and Manage Subscription for existing subscriptions. Subscribe in the system browser or restore a purchase with the license key from the Track3 success page.
On iOS, open Settings → Pro and license to manage an existing subscription or restore Pro with a license key. There is no purchase button in the app.

## iOS app (iPhone and iPad)

Track3 for iPhone and iPad is not on the App Store yet; build it from source.
It uses the same portfolio, sync, assistant, and encrypted configuration logic
as the desktop app. Its interface uses Overview, History, Analytics, and More
tabs on narrow windows and a collapsible sidebar on iPad and other wide
windows. Touch charts and iOS Files support import and export. Desktop releases
keep their existing interface.

See the [iOS feature inventory](docs/ios/FEATURE_PARITY.md),
[build instructions](docs/ios/RELEASE.md), and
[platform split](docs/ios/PLATFORM_SPLIT.md).

| Overview | History | Analytics |
| --- | --- | --- |
| <img src="docs/ios/screens/overview-dark.png" width="180" alt="iPhone overview, dark theme"> | <img src="docs/ios/screens/history-dark.png" width="180" alt="iPhone history, dark theme"> | <img src="docs/ios/screens/analytics-dark.png" width="180" alt="iPhone analytics, dark theme"> |

## Installation

Download the desktop app from [track3.dev/download.html](https://track3.dev/download.html) or the [GitHub releases page](https://github.com/domechn/track3/releases/latest).

| OS | File |
| --- | --- |
| macOS, Apple silicon (M1 and later) | `track3_<version>_aarch64.dmg` |
| macOS, Intel | `track3_<version>_x64.dmg` |
| Windows | `track3_<version>_x64-setup.exe` (or the `.msi` installer) |
| Linux, Debian and Ubuntu | `track3_<version>_amd64.deb` |
| Linux, Fedora and other RPM distributions | `track3-<version>-1.x86_64.rpm` |
| Linux, any distribution | `track3_<version>_amd64.AppImage` |

The `.sig`, `.app.tar.gz` and `latest.json` files are used by the built-in updater. You do not need to download them.

### macOS first launch

The macOS build is ad-hoc signed but not notarized by Apple (no paid developer account yet), so macOS Gatekeeper asks you to confirm the first launch:

- Open `track3.app` once (double-click). If macOS says it cannot verify the developer, open **System Settings → Privacy & Security**, scroll to the message about `track3` and click **Open Anyway**. You can also right-click the app and choose **Open**.
- If the following error occurs instead, run `xattr -cr /Applications/track3.app/` once to clear the download quarantine flag and open the app again.

```text
“track3” is damaged and can’t be opened. You should move it to the Trash.
```

## Questions and bugs

Ask questions and report bugs in [GitHub Issues](https://github.com/domechn/track3/issues). Do not post API keys, wallet secrets or passphrases there.

Report security problems privately as described in [SECURITY.md](SECURITY.md). To contribute code, read [CONTRIBUTING.md](CONTRIBUTING.md).

## Screenshots

![Track3 desktop overview](./images/demo/sc1.jpg)
![Track3 desktop profit summary](./images/demo/sc2.jpg)
![Track3 desktop wallets](./images/demo/sc3.jpg)
![Track3 desktop cost basis](./images/demo/sc4.jpg)
![Track3 desktop history](./images/demo/sc5.jpg)
![Track3 desktop rebalance](./images/demo/sc6.jpg)
![Track3 desktop goals](./images/demo/sc7.jpg)

### Notice

**Privacy and storage:** Track3 stores portfolio assets and transactions locally in a standard SQLite database; these records are not encrypted by the application. Sensitive configuration values, including exchange credentials and wallet addresses, and chat message content are encrypted by the application before storage. On desktop the key is a random key created for each device and kept in the app data folder (`.ent-key`); see [docs/device-key.md](docs/device-key.md). Track3 does not automatically sync configuration data to a Track3 cloud service. Backups, exports, and requests to user-configured services leave the device only when you choose or configure those features.

### Network requests and analytics

**Usage analytics are off by default.** You can turn them on in **Settings → About → Privacy and updates → Share usage analytics** (desktop and iPhone). Until you do, Track3 sends no analytics events and does not read its install ID for analytics. When it is on, Track3 sends these events to Aptabase (`eu.aptabase.com`):

- `app_started`: at launch.
- `data_refreshed`: after each refresh, with the refresh outcome and the IDs of failed or partial sources (for example `cex:0`).
- `subscription_*`: Pro checkout and subscription screen actions.

Each event carries the app and Tauri version, OS name and user agent, locale, a random per-session ID and a random install ID. Balances, amounts, addresses and keys are never included. The choice is stored on the device only.

Requests that run without any configuration:

| Destination | When | What is sent |
|---|---|---|
| `github.com/domechn/track3/releases` (desktop only) | at launch, update check | a plain GET. By default an available update downloads and installs 30 seconds after it is found unless you dismiss it. Turn off **Install updates automatically** in **Settings → About** to only be told about it. |
| `api.track3.dev/api/coins/listStableCoins` | each refresh | a GET with a fresh random ID per request in `x-track3-client-id` (not the install ID). A built-in list is used if it fails. |
| `currency-rate-api.track3.dev` | rate refresh | a GET for the day's rates with a fresh random ID per request in `x-track3-client-id` (not the install ID). |
| CoinGecko API (called from the Rust side) | each refresh without a Pro licence, and assistant price lookups | the CoinGecko IDs of the coins you hold. |
| `api.ipify.org`, fallback `1.1.1.1` | when a screen shows your public IP for exchange allow-lists | a plain GET. |

Requests that only happen after you configure a feature: exchange, broker and wallet APIs for the sources you add; `api.track3.dev` stock prices (stock symbols and install ID) when you hold stocks; Pro licence, price and balance APIs (licence key, install ID, held symbols and Pro wallet addresses) when you add a licence; your own AI endpoint; your own S3 endpoint when sync is on.

## Sponsor

- Use this [referral link](https://accounts.binance.com/register?ref=123810997) to register on Binance, both you and i will get 20% discount on trading fees or reward.
- Use this [referral link](https://www.okx.com/join/7161626) to register on OKX, both you and i will get mystery boxes.
- Use this [referral link](https://www.gate.io/signup/UAdFU18N?ref_type=103) to register on Gate.io, you will get 10% discount on trading fees or reward.

## Thanks

Thanks for these platform who provide powerful APIs without API Key. Fuck API Key.

- https://blockchain.info
- https://blockcypher.com
- https://ankr.com
- https://helius-rpc.com
- https://coingecko.com
- https://solana.com
- https://jup.ag
