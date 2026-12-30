import { beforeEach, describe, expect, it, vi } from "vitest";
import { getRebalanceProfile, saveRebalanceProfile } from "./rebalance";
import { executeWrite, getDatabase } from "./database";

vi.mock("./database", () => ({
  executeWrite: vi.fn(),
  getDatabase: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("saved rebalance profile", () => {
  it("roundtrips canonical asset symbols through the database", async () => {
    let stored: { targets: string; tolerance_percent: number } | undefined;
    vi.mocked(getDatabase).mockResolvedValue({
      select: async () => stored ? [stored] : [],
    } as never);
    vi.mocked(executeWrite).mockImplementation(async (_sql, values) => {
      stored = { targets: values![0] as string, tolerance_percent: values![1] as number };
      return { rowsAffected: 1 };
    });
    await saveRebalanceProfile({
      targets: [{ kind: "asset", assetType: "crypto", symbol: "btc", percent: 100 }],
      tolerancePercent: 5,
    });
    expect(await getRebalanceProfile()).toEqual({
      targets: [{ kind: "asset", assetType: "crypto", symbol: "BTC", percent: 100 }],
      tolerancePercent: 5,
    });
  });

  it("stores a fiat target as the stock row 0.9.32 accepts and reads it back as fiat", async () => {
    let stored: { targets: string; tolerance_percent: number } | undefined;
    vi.mocked(getDatabase).mockResolvedValue({
      select: async () => stored ? [stored] : [],
    } as never);
    vi.mocked(executeWrite).mockImplementation(async (_sql, values) => {
      stored = { targets: values![0] as string, tolerance_percent: values![1] as number };
      return { rowsAffected: 1 };
    });
    const targets = [
      { kind: "asset" as const, assetType: "fiat" as const, symbol: "cad", percent: 40 },
      { kind: "asset" as const, assetType: "crypto" as const, symbol: "CAD", percent: 60 },
    ];
    await saveRebalanceProfile({ targets, tolerancePercent: 0 });
    expect(JSON.parse(stored!.targets)).toEqual([
      { kind: "asset", assetType: "stock", symbol: "CAD..FIAT", percent: 40 },
      { kind: "asset", assetType: "crypto", symbol: "CAD", percent: 60 },
    ]);
    // The stored JSON uses only crypto/stock, which the 0.9.32 validator requires.
    expect(stored!.targets).not.toContain("fiat\"");
    expect(await getRebalanceProfile()).toEqual({
      targets: [{ ...targets[0], symbol: "CAD" }, targets[1]], tolerancePercent: 0,
    });
  });
});
