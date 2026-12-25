import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CurrencyRateDetail } from "@/middlelayers/types";

const carouselRender = vi.hoisted(() => vi.fn());

vi.mock("@/middlelayers/charts", () => ({
  queryLatestAssets: vi.fn(),
  queryRealTimeAssetsValue: vi.fn(),
}));

vi.mock("./ui/popover", async () => {
  const React = await import("react");
  const Wrapper = ({ children }: { children: ReactNode }) =>
    React.createElement(React.Fragment, null, children);
  const MockPopover = ({ children, onOpenChange }: { children: ReactNode; onOpenChange?: (open: boolean) => void }) =>
    React.createElement("div", { onClick: () => onOpenChange?.(true) }, children);

  return {
    Popover: MockPopover,
    PopoverContent: ({ children, className }: { children: ReactNode; className: string }) =>
      React.createElement("div", { className }, children),
    PopoverTrigger: Wrapper,
  };
});

vi.mock("./ui/carousel", async () => {
  const React = await import("react");
  const Carousel = ({
    children,
    plugins,
  }: {
    children: ReactNode;
    plugins?: unknown[];
  }) => {
    carouselRender(plugins);
    return React.createElement("div", null, children);
  };
  const Wrapper = ({ children }: { children: ReactNode }) =>
    React.createElement("div", null, children);

  return {
    Carousel,
    CarouselContent: Wrapper,
    CarouselItem: Wrapper,
  };
});

import RealtimeTotalValue from "./realtime-total-value";
import { queryLatestAssets, queryRealTimeAssetsValue } from "@/middlelayers/charts";

const currency: CurrencyRateDetail = {
  alias: "USD",
  currency: "USD",
  rate: 1,
  symbol: "$",
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("RealtimeTotalValue", () => {
  it("labels the on-demand live total control without implying a value has already loaded", () => {
    const { container } = render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    expect(screen.getByRole("button", { name: "Live total" })).toHaveAttribute(
      "aria-description", "Show real-time portfolio value");
    expect(screen.getByRole("button", { name: "Live total" })).not.toHaveTextContent("$");
    expect(container.querySelector(".t3-live-placeholder")).toBeNull();
  });
  it("collapses the amount slot until the live total is requested", () => {
    // The value loads only when the popover opens, so an idle bar keeps no blank space after the label.
    vi.mocked(queryRealTimeAssetsValue).mockImplementationOnce(() => new Promise(() => {}));
    vi.mocked(queryLatestAssets).mockResolvedValue([]);
    const { container } = render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    expect(container.querySelector(".t3-live-value")).toHaveAttribute("data-empty", "true");
    fireEvent.click(screen.getByRole("button", { name: "Live total" }));
    expect(container.querySelector(".t3-live-value")).not.toHaveAttribute("data-empty");
  });
  it("reserves the amount while connecting and reveals the first real value", async () => {
    let finish!: (value: never) => void;
    vi.mocked(queryRealTimeAssetsValue).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    vi.mocked(queryLatestAssets).mockResolvedValue([]);
    const { container } = render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    fireEvent.click(screen.getByRole("button", { name: "Live total" }));
    expect(container.querySelector(".t3-live-amount")).toHaveAttribute("data-state", "connecting");
    expect(container.querySelector(".t3-live-skeleton")).toBeInTheDocument();
    expect(container.querySelector(".t3-live-popover")).not.toHaveTextContent("0.00%");
    await act(async () => { finish([{ symbol: "BTC", value: 100 }] as never); await Promise.resolve(); });
    expect(container.querySelector(".t3-live-amount")).toHaveTextContent("$100");
    expect(container.querySelector(".t3-live-amount")).toHaveAttribute("data-first", "true");
    expect(screen.getByRole("status", { name: "Live total, Live" })).toBeInTheDocument();
  });
  it("waits for the saved snapshot before showing a percentage change", async () => {
    let finishBaseline!: (value: never) => void;
    vi.mocked(queryRealTimeAssetsValue).mockResolvedValue([{ symbol: "BTC", value: 100, price: 100 }] as never);
    vi.mocked(queryLatestAssets).mockImplementationOnce(() => new Promise((resolve) => { finishBaseline = resolve; }));
    const { container } = render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    fireEvent.click(screen.getByRole("button", { name: "Live total" }));
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector(".t3-live-popover")).not.toHaveTextContent("1000000");
    await act(async () => { finishBaseline([{ symbol: "BTC", value: 80, price: 80 }] as never); await Promise.resolve(); });
    expect(container.querySelector(".t3-live-popover")).toHaveTextContent("+25.00%");
  });
  it("hides a cash row's saved-price change and shows a stock's signed change", async () => {
    vi.mocked(queryRealTimeAssetsValue).mockResolvedValue([
      { symbol: "USD", assetType: "stock", amount: 4, value: 4, price: 1 },
      { symbol: "AAPL", assetType: "stock", amount: 1, value: 10, price: 10 },
    ]);
    vi.mocked(queryLatestAssets).mockResolvedValue([
      { symbol: "USD", assetType: "stock", amount: 4, value: 0.0742, price: 0.01855 },
      { symbol: "AAPL", assetType: "stock", amount: 1, value: 8, price: 8 },
    ]);
    const { container } = render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Live total" }));
      await Promise.resolve();
    });

    expect(container.querySelector(".t3-live-popover")).not.toHaveTextContent("+5389.00%");
    expect(container.querySelector(".t3-live-popover")).toHaveTextContent("—");
    expect(container.querySelector(".t3-live-popover")).toHaveTextContent("+25.00%");
  });
  it("shows a signed change for a stock ticker that is also a currency code", async () => {
    vi.mocked(queryRealTimeAssetsValue).mockResolvedValue([
      { symbol: "AMD", assetType: "stock", amount: 1, value: 10, price: 10 },
    ]);
    vi.mocked(queryLatestAssets).mockResolvedValue([
      { symbol: "AMD", assetType: "stock", amount: 1, value: 8, price: 8 },
    ]);
    const { container } = render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Live total" }));
      await Promise.resolve();
    });
    expect(container.querySelector(".t3-live-popover")).toHaveTextContent("+25.00%");
    expect(container.querySelector(".t3-live-popover")).not.toHaveTextContent("—");
  });
  it.each([0, Number.NaN, Number.POSITIVE_INFINITY])(
    "hides a noncash price change when the saved price is %s", async (savedPrice) => {
      vi.mocked(queryRealTimeAssetsValue).mockResolvedValue([
        { symbol: "AAPL", assetType: "stock", amount: 1, value: 10, price: 10 },
      ]);
      vi.mocked(queryLatestAssets).mockResolvedValue([
        { symbol: "AAPL", assetType: "stock", amount: 1, value: 10, price: savedPrice },
      ]);
      const { container } = render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Live total" }));
        await Promise.resolve();
      });
      expect(container.querySelector(".t3-live-popover")).toHaveTextContent("—");
      expect(container.querySelector(".t3-live-popover")).not.toHaveTextContent("Infinity%");
      expect(container.querySelector(".t3-live-popover")).not.toHaveTextContent("NaN%");
    },
  );
  it("initializes the vertical carousel with a compatible autoplay plugin", async () => {
    vi.mocked(queryRealTimeAssetsValue).mockResolvedValue([{ symbol: "BTC", value: 100, price: 100 }] as never);
    vi.mocked(queryLatestAssets).mockResolvedValue([]);
    render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Live total" }));
      await Promise.resolve();
    });
    const [plugins] = carouselRender.mock.calls.at(-1) ?? [];
    expect(plugins).toHaveLength(1);
    expect(plugins[0]).toEqual(
      expect.objectContaining({
        name: "autoplay",
        options: expect.objectContaining({ delay: 3000 }),
        init: expect.any(Function),
      }),
    );
  });

  it("shows a rate limit reason and retries immediately from the error popover", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.mocked(queryLatestAssets).mockResolvedValue([]);
    vi.mocked(queryRealTimeAssetsValue)
      .mockRejectedValueOnce(new Error("CoinGecko 429 token=private123"))
      .mockResolvedValueOnce([{ symbol: "ETH", assetType: "crypto", amount: 1, value: 120, price: 120 }]);
    const { container } = render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Live total" }));
      await Promise.resolve();
    });
    expect(container.querySelector(".t3-live-popover")).toHaveTextContent("Price service rate limited");
    expect(container.querySelector(".t3-live-popover")).not.toHaveTextContent("private123");
    const beforeRetry = vi.mocked(queryRealTimeAssetsValue).mock.calls.length;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
      await Promise.resolve();
    });
    expect(container.querySelector(".t3-live-amount")).toHaveTextContent("$120");
    expect(queryRealTimeAssetsValue).toHaveBeenCalledTimes(beforeRetry + 1);
  });

  it("lets the price query reuse its cache on each desktop poll", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.mocked(queryLatestAssets).mockResolvedValue([]);
    vi.mocked(queryRealTimeAssetsValue).mockResolvedValue([{ symbol: "ETH", value: 100, price: 100 }] as never);
    const callCount = vi.mocked(queryRealTimeAssetsValue).mock.calls.length;
    render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Live total" }));
      await Promise.resolve();
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    const calls = vi.mocked(queryRealTimeAssetsValue).mock.calls.slice(callCount);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.every((args) => args.length === 0)).toBe(true);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows a known partial amount without a misleading percentage", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.mocked(queryLatestAssets).mockResolvedValue([
      { symbol: "ETH", assetType: "crypto", amount: 1, value: 100, price: 100 },
    ]);
    const partial = Object.assign(
      [{ symbol: "ETH", assetType: "crypto" as const, amount: 1, value: 120, price: 120 }],
      { partial: true, reason: "pricesMissing" as const, missingCount: 2 },
    );
    vi.mocked(queryRealTimeAssetsValue).mockResolvedValue(partial);
    const { container } = render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Live total" }));
      await Promise.resolve();
    });
    expect(container.querySelector(".t3-live-trigger")).toHaveTextContent("$120");
    expect(container.querySelector(".t3-live-trigger")).toHaveTextContent("Partial data");
    expect(container.querySelector(".t3-live-popover")).toHaveTextContent("Prices for 2 coins missing");
    expect(container.querySelector(".t3-live-popover")?.textContent?.match(/\+20\.00%/g)).toHaveLength(1);
  });

  it("passes structured missing symbols and snapshot share to the desktop popover", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.mocked(queryLatestAssets).mockResolvedValue([]);
    vi.mocked(queryRealTimeAssetsValue).mockResolvedValue(Object.assign(
      [{ symbol: "BTC", assetType: "crypto" as const, amount: 1, value: 100, price: 100 }],
      { partial: true, reason: "pricesMissing" as const, missingCount: 1,
        missingSymbols: [{ symbol: "PLUME", assetType: "crypto" as const, lastValue: 25 }],
        dustSymbols: [], missingShare: 0.2 },
    ));
    render(<RealtimeTotalValue currency={currency} quoteColor="green-up-red-down" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Live total" }));
      await Promise.resolve();
    });
    expect(screen.getByTestId("live-missing-list")).toHaveTextContent("PLUME");
    expect(screen.getByText("about 20% of the last snapshot value is not live-priced")).toBeVisible();
  });
});
