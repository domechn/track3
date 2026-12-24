import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import yaml from "yaml";
import { getDatabase, executeWrite, executeWriteWork } from "./database";
import {
  getPortfolioInputGeneration,
  cleanLicense,
  getConfiguration,
  importRawConfiguration,
  parseRawConfiguration,
  exportConfigurationString,
  getCostBasisMethod,
  saveCostBasisMethod,
  saveConfiguration,
  saveLicense,
  saveStableCoins,
  getImportedPartHashes,
  saveImportedPartHash,
  getInitialQueryDateRange,
  savePreferCurrency,
} from "./configuration";
import { ASSET_HANDLER } from "./entities/assets";
import { GlobalConfig } from "./datafetch/types";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args: { data: string }) => {
    if (command === "encrypt") {
      return `!ent:${args.data}`;
    }
    if (command === "encrypt_export_with_passphrase") return `!ent:v3:${args.data}`;
    if (command === "decrypt_export_with_passphrase") return args.data.slice("!ent:v3:".length);
    if (command === "decrypt_with_key") return "configs:\n  groupUSD: true\n";
    if (command === "decrypt") {
      if (args.data === "!ent:v2:old-export") return "configs:\n  groupUSD: true\n";
      if (args.data === "!ent:v2:foreign-export") throw new Error("wrong device key");
      return args.data.replace(/^!ent:/, "");
    }
    if (command === "delete_configuration") return undefined;
    throw new Error(`unknown command ${command}`);
  }),
}));

vi.mock("./database", () => ({
  getDatabase: vi.fn(),
  executeWrite: vi.fn(),
  executeWriteWork: vi.fn(),
}));

/** Minimal mock that tracks every execute call in order. */
function createTracingDb() {
  const executeCalls: { sql: string; values: unknown[] }[] = [];
  const db = {
    select: vi.fn(async (_sql: string, _values?: unknown[]) => []),
    execute: vi.fn(async (sql: string, values: unknown[]) => {
      executeCalls.push({ sql, values });
      return { rowsAffected: 1 };
    }),
  };
  return { db, executeCalls };
}

let tracing: ReturnType<typeof createTracingDb>;

function makeConfig(groupUSD = true): GlobalConfig {
  return {
    configs: { groupUSD, hideInactive: false },
    exchanges: [
      {
        name: "binance",
        initParams: { apiKey: "k1", secret: "s1" },
        active: true,
      },
    ],
    erc20: { addresses: [] },
    btc: {
      addresses: [
        {
          address: "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa",
          active: true,
        },
      ],
    },
    sol: { addresses: [] },
    doge: { addresses: [] },
    trc20: { addresses: [] },
    ton: { addresses: [] },
    sui: { addresses: [] },
    others: [{ symbol: "MYTOKEN", amount: 100, alias: "My Token" }],
    stockConfig: { brokers: [] },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  tracing = createTracingDb();
  vi.mocked(getDatabase).mockResolvedValue(tracing.db as never);
  vi.mocked(executeWrite).mockImplementation(async (sql: string, values?: unknown[]) => {
    const db = await getDatabase();
    return db.execute(sql, values);
  });
  vi.mocked(executeWriteWork).mockImplementation(async (operation) =>
    operation(tracing.db as never),
  );
});

describe("saveConfiguration", () => {
  it("keeps the display override out of the preferred currency write and clears it on change", async () => {
    localStorage.setItem("track3-prefer-currency", "CNY");
    localStorage.setItem("track3.ui.display-currency-override", "USD");
    await savePreferCurrency("EUR");
    expect(tracing.executeCalls).toHaveLength(1);
    expect(tracing.executeCalls[0].values).toEqual(["7", "EUR"]);
    expect(localStorage.getItem("track3.ui.display-currency-override")).toBeNull();
  });

  it("keeps exchange and broker credentials in the encrypted configuration export", async () => {
    tracing.db.select.mockResolvedValue([
      { id: "10", data: yaml.stringify({ exchanges: makeConfig().exchanges }) },
      { id: "11", data: yaml.stringify({ btc: makeConfig().btc }) },
      { id: "12", data: yaml.stringify({ configs: makeConfig().configs, others: [] }) },
      { id: "20", data: yaml.stringify({ brokers: [{ type: "ibkr", token: "broker-private-token" }] }) },
    ] as never);

    await exportConfigurationString("a private export passphrase");
    expect(invoke).toHaveBeenCalledWith("encrypt_export_with_passphrase", {
      data: expect.stringContaining("apiKey: k1"),
      passphrase: "a private export passphrase",
    });
    expect(invoke).toHaveBeenCalledWith("encrypt_export_with_passphrase", {
      data: expect.stringContaining("secret: s1"),
      passphrase: "a private export passphrase",
    });
    expect(invoke).toHaveBeenCalledWith("encrypt_export_with_passphrase", {
      data: expect.stringContaining("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"),
      passphrase: "a private export passphrase",
    });
    expect(invoke).toHaveBeenCalledWith("encrypt_export_with_passphrase", {
      data: expect.stringContaining("broker-private-token"),
      passphrase: "a private export passphrase",
    });
    expect(invoke).not.toHaveBeenCalledWith("encrypt", expect.objectContaining({
      data: expect.stringContaining("broker-private-token"),
    }));
  });

  it("refuses to export configuration without a passphrase", async () => {
    await expect(exportConfigurationString()).rejects.toThrow("Export passphrase");
    expect(invoke).not.toHaveBeenCalledWith("encrypt_export_with_passphrase", expect.anything());
  });

  it("does not export secrets with a short passphrase", async () => {
    await expect(exportConfigurationString("short")).rejects.toThrow("Export passphrase");
    expect(invoke).not.toHaveBeenCalledWith("encrypt_export_with_passphrase", expect.anything());
  });

  it("gets a passphrase for v3 imports and still imports old device-key exports", async () => {
    await parseRawConfiguration("!ent:v3:payload", async () => "export passphrase");
    expect(invoke).toHaveBeenCalledWith("decrypt_export_with_passphrase", {
      data: "!ent:v3:payload", passphrase: "export passphrase",
    });
    expect((await parseRawConfiguration("!ent:v2:old-export")).configs.groupUSD).toBe(true);
    expect(invoke).toHaveBeenCalledWith("decrypt", { data: "!ent:v2:old-export" });
  });

  it("gets the original key when a legacy export cannot use the current device key", async () => {
    const request = vi.fn(async () => "old key");
    await parseRawConfiguration("!ent:v2:foreign-export", request);
    expect(request).toHaveBeenCalledWith("legacy");
    expect(invoke).toHaveBeenCalledWith("decrypt_with_key", { data: "!ent:v2:foreign-export", key: "old key" });
  });

  it("restores the cost basis method from a configuration export", async () => {
    const rows = new Map<string, string>([
      ["12", "configs:\n  groupUSD: false\nothers: []\n"],
    ]);
    tracing.db.select.mockImplementation(async (_sql, values) =>
      (values as string[])
        .filter((id) => rows.has(id)).map((id) => ({ id, data: rows.get(id)! })) as never,
    );
    tracing.db.execute.mockImplementation(async (_sql, values: unknown[]) => {
      for (let index = 0; index < values.length; index += 2) {
        rows.set(String(values[index]), String(values[index + 1]));
      }
      return { rowsAffected: values.length / 2 };
    });
    await saveCostBasisMethod("HIFO");
    const exported = await exportConfigurationString("export passphrase");
    expect((await parseRawConfiguration(exported!, async () => "export passphrase")).costBasisMethod).toBe("HIFO");
    await saveCostBasisMethod("FIFO");
    await importRawConfiguration(exported!, async () => "export passphrase");
    expect(await getCostBasisMethod()).toBe("HIFO");
  });

  it("reads all four active slots from one SQLite snapshot", async () => {
    tracing.db.select.mockImplementation(
      async () =>
        [
          { id: "10", data: "!ent:exchanges: []\n" },
          { id: "11", data: "!ent:btc:\n  addresses: []\n" },
          {
            id: "12",
            data: "configs:\n  groupUSD: true\nothers: []\n",
          },
          { id: "20", data: "!ent:brokers: []\n" },
        ] as never,
    );

    await expect(getConfiguration()).resolves.toMatchObject({
      exchanges: [],
      btc: { addresses: [] },
      configs: { groupUSD: true },
      others: [],
      stockConfig: { brokers: [] },
    });

    expect(tracing.db.select).toHaveBeenCalledOnce();
    expect(tracing.db.select).toHaveBeenCalledWith(
      expect.stringContaining("WHERE id IN (?, ?, ?, ?)"),
      ["10", "11", "12", "20"],
    );
  });

  it("persists all four active slots with one atomic SQLite statement", async () => {
    await saveConfiguration(makeConfig());

    expect(tracing.executeCalls).toHaveLength(1);
    expect(tracing.executeCalls[0].sql).toContain(
      "INSERT INTO configuration (id, data) VALUES (?, ?), (?, ?), (?, ?), (?, ?)",
    );
    expect(tracing.executeCalls[0].values.filter((_, index) => index % 2 === 0))
      .toEqual(["10", "11", "12", "20"]);
    expect(String(tracing.executeCalls[0].values[1])).toMatch(/^!ent:/);
    expect(String(tracing.executeCalls[0].values[3])).toMatch(/^!ent:/);
    expect(String(tracing.executeCalls[0].values[5])).not.toMatch(/^!ent:/);
    expect(String(tracing.executeCalls[0].values[7])).toMatch(/^!ent:/);
  });

  it.each(["11", "12", "20"])(
    "leaves every active slot unchanged and invalidates generation when slot %s fails",
    async (failedSlot) => {
      const activeRows = new Map(
        ["10", "11", "12", "20"].map((id) => [id, `old-${id}`]),
      );
      let generationAtFirstWrite: number | undefined;
      const generationBefore = getPortfolioInputGeneration();
      tracing.db.execute.mockImplementation(
        async (_sql: string, values: unknown[]) => {
          generationAtFirstWrite ??= getPortfolioInputGeneration();
          const entries = Array.from(
            { length: values.length / 2 },
            (_, index) =>
              [String(values[index * 2]), String(values[index * 2 + 1])] as const,
          );
          if (entries.some(([id]) => id === failedSlot)) {
            throw new Error(`slot ${failedSlot} failed`);
          }
          for (const [id, data] of entries) {
            activeRows.set(id, data);
          }
          return { rowsAffected: entries.length };
        },
      );

      await expect(saveConfiguration(makeConfig(false))).rejects.toThrow(
        `slot ${failedSlot} failed`,
      );

      expect(generationAtFirstWrite).toBe(generationBefore + 1);
      expect(getPortfolioInputGeneration()).toBe(generationBefore + 2);
      expect(Object.fromEntries(activeRows)).toEqual({
        "10": "old-10",
        "11": "old-11",
        "12": "old-12",
        "20": "old-20",
      });
    },
  );

  it("keeps the successful active configuration visible and generation invalidated when legacy cleanup fails", async () => {
    const rows = new Map<string, string>([
      ["1", "legacy-configuration"],
      ["10", "old-10"],
      ["11", "old-11"],
      ["12", "old-12"],
      ["20", "old-20"],
    ]);
    tracing.db.execute.mockImplementation(
      async (sql: string, values: unknown[]) => {
        if (sql.startsWith("DELETE FROM configuration")) {
          throw new Error("legacy delete failed");
        }
        for (let index = 0; index < values.length; index += 2) {
          rows.set(String(values[index]), String(values[index + 1]));
        }
        return { rowsAffected: values.length / 2 };
      },
    );
    const generationBefore = getPortfolioInputGeneration();

    await expect(
      importRawConfiguration(yaml.stringify(makeConfig(false))),
    ).rejects.toThrow("legacy delete failed");

    expect(getPortfolioInputGeneration()).toBe(generationBefore + 2);
    expect(rows.get("1")).toBe("legacy-configuration");
    expect(rows.get("10")).not.toBe("old-10");
    expect(rows.get("11")).not.toBe("old-11");
    expect(rows.get("12")).not.toBe("old-12");
    expect(rows.get("20")).not.toBe("old-20");
  });

  it("does not invalidate portfolio input generation for stablecoin cache writes", async () => {
    const generation = getPortfolioInputGeneration();

    await saveStableCoins(["USDT", "USDC"]);

    expect(getPortfolioInputGeneration()).toBe(generation);
  });

  it("invalidates portfolio input generation when the Pro license changes", async () => {
    const generation = getPortfolioInputGeneration();

    await saveLicense("license");
    expect(getPortfolioInputGeneration()).toBe(generation + 2);

    await cleanLicense();
    expect(getPortfolioInputGeneration()).toBe(generation + 4);
  });
});

describe("auto backup part import state", () => {
  it("stores each client and month checksum as JSON without losing other entries", async () => {
    let stored: string | undefined;
    tracing.db.select.mockImplementation(async () => stored ? [{ id: "9", data: stored }] as never : []);
    vi.mocked(executeWrite).mockImplementation(async (_sql, values) => {
      expect(values?.[0]).toBe("9");
      stored = String(values?.[1]);
      return { rowsAffected: 1 } as never;
    });

    await saveImportedPartHash("client-a", "2024-01", "a".repeat(64));
    await saveImportedPartHash("client-b", "2024-01", "b".repeat(64));
    await saveImportedPartHash("client-a", "2024-02", "c".repeat(64));

    expect(JSON.parse(stored!)).toEqual({
      "client-a": { "2024-01": "a".repeat(64), "2024-02": "c".repeat(64) },
      "client-b": { "2024-01": "b".repeat(64) },
    });
    expect(await getImportedPartHashes()).toEqual(JSON.parse(stored!));
  });

  it("treats malformed saved state as empty", async () => {
    tracing.db.select.mockResolvedValue([{ id: "9", data: "{" }] as never);
    expect(await getImportedPartHashes()).toEqual({});
  });
});

describe("getInitialQueryDateRange", () => {
  it("returns an undefined range (not Invalid Date) when there is no history", async () => {
    vi.spyOn(ASSET_HANDLER, "getHasDataCreatedAtDates").mockResolvedValue([]);
    const { dr } = await getInitialQueryDateRange();
    expect(dr.from).toBeUndefined();
    expect(dr.to).toBeUndefined();
  });

  it("returns min/max dates when history exists", async () => {
    const a = new Date("2024-01-02T00:00:00Z");
    const b = new Date("2024-03-04T00:00:00Z");
    vi.spyOn(ASSET_HANDLER, "getHasDataCreatedAtDates").mockResolvedValue([b, a]);
    const { dr } = await getInitialQueryDateRange();
    expect(dr.from).toEqual(a);
    expect(dr.to).toEqual(b);
  });
});
