import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getGroupFiat = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/middlelayers/configuration", () => ({ getGroupFiat }));

import { isGroupFiatShown, reloadGroupFiat, setGroupFiatShown, useGroupFiat } from "./group-fiat";

function Probe() {
  return <span data-testid="probe">{String(useGroupFiat())}</span>;
}

describe("group fiat display store", () => {
  beforeEach(() => act(() => setGroupFiatShown(false)));

  it("is off until loaded, then follows the stored setting", async () => {
    render(<Probe />);
    expect(screen.getByTestId("probe").textContent).toBe("false");
    await act(async () => { await reloadGroupFiat(); });
    expect(isGroupFiatShown()).toBe(true);
    expect(screen.getByTestId("probe").textContent).toBe("true");
    act(() => setGroupFiatShown(false));
    expect(screen.getByTestId("probe").textContent).toBe("false");
  });

  it("keeps the last value when the setting cannot be read", async () => {
    act(() => setGroupFiatShown(true));
    getGroupFiat.mockRejectedValueOnce(new Error("locked"));
    await act(async () => { await reloadGroupFiat(); });
    expect(isGroupFiatShown()).toBe(true);
  });
});
