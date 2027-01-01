import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setGroupFiatShown } from "@/contexts/group-fiat";
import { WhatMovedCard } from "./overview-panels";
import ComparisonFidelity from "./comparison-fidelity";

vi.mock("./sync-status-indicator", () => ({ default: () => null }));

const currency = { currency: "USD", alias: "usd", symbol: "$", rate: 1 };
// A plain fiat USD Others entry (stored USD..FIAT, decoded fiat:USD) has the same identity as
// the combined row, so the tag must depend on the setting, not on the row alone.
const fiatUsd = { symbol: "USD", assetType: "fiat" as const,
  amount: { base: 100, head: 150 }, price: { base: 1, head: 1 },
  value: { base: 100, head: 150, changePercent: 50 } };
const comparisonProps = { currency, quoteColor: "green-up-red-down" as const, rows: [fiatUsd],
  baseOption: { label: "2026-10-01", createdAt: "2026-10-01T09:41:00Z" },
  headOption: { label: "2026-10-31", createdAt: "2026-10-31T09:41:00Z" },
  basePicker: <button>Snapshot A</button>, headPicker: <button>Snapshot B</button>,
  baseTotal: 100, headTotal: 150, snapshotCount: 2, quickRange: "1M",
  onQuickRange: vi.fn(), onSwap: vi.fn(), onToggleMask: vi.fn(), onCopy: vi.fn(),
  noTransactions: false, mask: false };

afterEach(() => act(() => setGroupFiatShown(false)));

describe.each([false, true])("Fiat cash tag with Combine fiat into USD %s", (groupFiat) => {
  it("What moved", () => {
    act(() => setGroupFiatShown(groupFiat));
    const { container } = render(<MemoryRouter><WhatMovedCard currency={currency} count={2}
      rows={[{ symbol: "USD", assetType: "fiat", value: 50 }]} /></MemoryRouter>);
    expect(container.querySelectorAll(".t3-fiat-cash-tag")).toHaveLength(groupFiat ? 1 : 0);
  });

  it("comparison table", () => {
    act(() => setGroupFiatShown(groupFiat));
    const { container } = render(<ComparisonFidelity {...comparisonProps} />);
    expect(container.querySelectorAll(".t3-fiat-cash-tag")).toHaveLength(groupFiat ? 1 : 0);
  });
});
