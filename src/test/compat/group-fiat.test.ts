// Cross-version check for the display-only "Combine fiat into USD" setting (configs.groupFiat),
// run by `node scripts/compat/run-group-fiat.mjs` against app-v0.9.33 and app-v0.9.32.
// produce (this checkout): a full settings save, then the switch turned on; the configuration
//   rows go to tests/compat/forward/group-fiat.
// consume (copied into the release worktree): the released code loads the configuration, then
//   saves it the way its settings page does (configurationToForm -> configurationFromForm ->
//   saveConfiguration). The rows after each step are written back.
// verify (this checkout): what the release read, and what this build reads after its save.
// Every import resolves to the checkout the file runs in, so in consume mode this is the
// released configuration and settings-form code, unchanged. The file is self-contained
// because the release has no shared test helpers for it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import initSqlJs, { type Database } from "sql.js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mode = process.env.TRACK3_COMPAT_SUITE === "group-fiat" ? process.env.TRACK3_COMPAT_MODE : undefined;
const directory = resolve("tests/compat/forward/group-fiat");
const read = <T,>(name: string) => JSON.parse(readFileSync(resolve(directory, name), "utf8")) as T;
const write = (name: string, value: unknown) => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, name), JSON.stringify(value, null, 2));
};

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ db: undefined as unknown as Database, nonce: 0 }));

function rows(sql: string, values: unknown[] = []): Row[] {
  const statement = state.db.prepare(sql);
  statement.bind(values as (string | number | null)[]);
  const result: Row[] = [];
  while (statement.step()) result.push(statement.getAsObject());
  statement.free();
  return result;
}

vi.mock("@tauri-apps/plugin-sql", () => ({
  default: {
    load: async () => ({
      select: async (sql: string, values?: unknown[]) => rows(sql, values ?? []),
      execute: async (sql: string, values?: unknown[]) => {
        state.db.run(sql, values as never);
        return { rowsAffected: state.db.getRowsModified() };
      },
    }),
  },
}));
// Plain-text stand-ins for the Rust encrypt/decrypt commands; like the real payloads, the same
// text encrypts to different bytes each time.
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    if (command === "get_database_url") return "sqlite:compat.db";
    if (command === "encrypt") return `!ent:compat:${++state.nonce}:${args.data}`;
    if (command === "decrypt") return String(args.data).replace(/^!ent:compat:\d+:/, "");
    throw new Error(`Unexpected command: ${command}`);
  },
}));

import { getConfiguration, saveConfiguration } from "@/middlelayers/configuration";
import * as configuration from "@/middlelayers/configuration";
import { configurationFromForm, configurationToForm } from "@/middlelayers/ui-state/config-form";

const INIT = ["configuration", "assets_v2", "currency_rates", "asset_prices", "transactions", "chat_sessions",
  "cloud_sync", "rebalance_profiles", "alerts", "history_snapshots", "sync_state", "sync_manifest_cache",
  "sync_snapshot_state", "snapshot_edit_log", "snapshot_partial"];

async function freshDb(configRows: Row[] = []) {
  state.db?.close();
  const SQL = await initSqlJs();
  state.db = new SQL.Database();
  for (const name of INIT) {
    const path = resolve(`src-tauri/migrations/init/${name}_up.sql`);
    if (existsSync(path)) state.db.run(readFileSync(path, "utf8"));
  }
  for (const row of configRows) state.db.run("INSERT INTO configuration (id, data) VALUES (?, ?)", [row.id, row.data] as never);
}

const configRows = () => rows("SELECT id, data FROM configuration ORDER BY id");
const general = (stored: Row[]) => String(stored.find((row) => row.id === 12)?.data ?? "");

// A configuration with a fiat Others entry, an exchange and a wallet, as the settings page saves it.
const form = {
  exchanges: [{ type: "binance", alias: "main", apiKey: "k", secret: "s", active: true }],
  stockBrokers: [],
  wallets: [{ type: "btc", address: "bc1qcompat", active: true }],
  groupUSD: true,
  hideInactive: false,
  others: [{ symbol: "EUR", amount: 1000, kind: "fiat", kindSymbol: "EUR" }, { symbol: "BTC", amount: 0.5 }],
};

beforeEach(() => { state.nonce = 0; });

describe.skipIf(!mode)("Combine fiat into USD across releases", () => {
  it.skipIf(mode !== "produce")("the new build stores the setting in configs next to groupUSD", async () => {
    await freshDb();
    await saveConfiguration(configurationFromForm(form as never));
    const before = configRows();
    await (configuration as unknown as { saveGroupFiat(on: boolean): Promise<void> }).saveGroupFiat(true);
    const after = configRows();
    // Only row 12 changes, and only by the one key.
    expect(after.filter((row) => row.id !== 12)).toEqual(before.filter((row) => row.id !== 12));
    expect(general(after)).toContain("groupFiat: true");
    expect(general(after).replace("  groupFiat: true\n", "")).toBe(general(before));
    write("new-build.json", { before, after, config: await getConfiguration() });
  });

  it.skipIf(mode !== "consume")("the release loads and saves a configuration that has the setting", async () => {
    const { after } = read<{ after: Row[] }>("new-build.json");
    await freshDb(after);
    const loaded = await getConfiguration();
    const afterLoad = configRows();
    const loadedForm = configurationToForm(loaded!);
    await saveConfiguration(configurationFromForm(loadedForm));
    write("release.json", { loaded, loadedForm, afterLoad, afterSave: configRows(), saved: await getConfiguration() });
  });

  it.skipIf(mode !== "verify")("the release ignores the setting on load and drops it on save, keeping everything else", async () => {
    const produced = read<{ before: Row[]; after: Row[]; config: Row }>("new-build.json");
    const release = read<{ loaded: { configs: Row }; loadedForm: Row; afterLoad: Row[]; afterSave: Row[]; saved: Row }>("release.json");
    // Loading writes nothing; the parsed configs still carry the key, but the form never reads it.
    expect(release.afterLoad).toEqual(produced.after);
    expect(release.loaded.configs).toEqual({ groupUSD: true, hideInactive: false, groupFiat: true });
    expect(release.loadedForm).not.toHaveProperty("groupFiat");
    // Saving rebuilds configs from the form: the key is gone, everything else is as before.
    expect(general(release.afterSave)).not.toContain("groupFiat");
    const { configs: _configs, ...rest } = produced.config as { configs: Row };
    expect(release.saved).toEqual({ ...rest, configs: { groupUSD: true, hideInactive: false } });

    // Back on the new build: the setting reads as off and the rest of the configuration loads.
    await freshDb(release.afterSave);
    expect(await (configuration as unknown as { getGroupFiat(): Promise<boolean> }).getGroupFiat()).toBe(false);
    expect(configurationToForm((await getConfiguration())!).groupFiat).toBe(false);
  });
});
