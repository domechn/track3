# Contributing to Track3

Thanks for helping. This page covers setup, running the app, tests, and pull requests.

## Requirements

- Node.js 24 or newer, with Corepack (Yarn 4 comes from `packageManager` in `package.json`)
- Rust 1.94.1 or newer (`rust-toolchain.toml` pins the toolchain)
- macOS: Xcode command line tools
- Linux: `libwebkit2gtk-4.0-dev`, `libappindicator3-dev` and the other Tauri system libraries
- Windows: the MSVC toolchain

## Set up

```bash
git clone https://github.com/domechn/track3.git
cd track3
corepack enable
corepack yarn install
```

## Run

```bash
corepack yarn tauri dev   # desktop app (Vite on port 1420 + Tauri)
corepack yarn dev         # frontend only, in a browser
corepack yarn build       # type check and production frontend build
corepack yarn tauri build # desktop installer for your OS
```

iOS build steps are in [docs/ios/RELEASE.md](docs/ios/RELEASE.md).

## Test

Run these from the repository root:

```bash
corepack yarn tsc --noEmit
corepack yarn vitest run
corepack yarn playwright test --project=desktop
corepack yarn playwright test --project=mobile
```

Playwright needs Chromium once: `corepack yarn playwright install --with-deps chromium`.

Run the Rust tests from `src-tauri/`:

```bash
cargo test --locked -p track3-pure-tests --lib
```

See [docs/testing.md](docs/testing.md) for what each suite covers.

## Pull requests

- Branch from `master` and keep each pull request to one change.
- Write the failing test first, then the fix (the project follows TDD). Put tests next to the code as `*.test.ts` or `*.test.tsx`.
- Run the checks above before you open the pull request. CI runs them too.
- Keep TypeScript strict. Fix types instead of suppressing them.
- New user-facing text goes through `t()`, with the same key in `src/i18n/locales/en.json` and `zh.json`.
- If you change a state machine, update its page in [docs/state-machines/](docs/state-machines/README.md).
- Never put real API keys, wallet secrets or passphrases in code, tests, logs, issues or screenshots.
- Describe what changed and how you tested it.

[AGENTS.md](AGENTS.md) has the full architecture notes and conventions.

Report security problems privately. See [SECURITY.md](SECURITY.md).
