import { beforeEach, describe, expect, it, vi } from "vitest";
import { getClientID } from "@/utils/app";
import { sendHttpRequest } from "../utils/http";
import { RemoteStableCoinsQuery, StableCoinsQuery } from "./stable";

vi.mock("@/utils/app", () => ({
  getClientID: vi.fn(),
}));

vi.mock("../utils/http", () => ({
  sendHttpRequest: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getClientID).mockResolvedValue("client-id");
});

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("stable coin queries", () => {
  it("returns the deterministic local stable coin catalog", async () => {
    const symbols = await new StableCoinsQuery().listAllStableCoins();

    expect(symbols).toContain("USDT");
    expect(symbols).toContain("USDC");
    expect(new Set(symbols).size).toBe(symbols.length);
  });

  it("maps the remote catalog with a fresh random client ID, never the install ID", async () => {
    vi.mocked(sendHttpRequest).mockResolvedValue({
      data: [{ symbol: "USDT" }, { symbol: "USDC" }],
    });

    await expect(
      new RemoteStableCoinsQuery().listAllStableCoins(),
    ).resolves.toEqual(["USDT", "USDC"]);
    expect(sendHttpRequest).toHaveBeenCalledWith(
      "GET",
      "https://api.track3.dev/api/coins/listStableCoins",
      10000,
      { "x-track3-client-id": expect.stringMatching(UUID_RE) },
    );
    expect(getClientID).not.toHaveBeenCalled();

    await new RemoteStableCoinsQuery().listAllStableCoins();
    const ids = vi.mocked(sendHttpRequest).mock.calls.map(
      (c) => (c[3] as Record<string, string>)["x-track3-client-id"],
    );
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    expect(ids).not.toContain("client-id");
  });
});
