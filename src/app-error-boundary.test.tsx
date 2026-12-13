import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import App from "./App";

vi.mock("@/components/index", () => ({ default: () => null }));
vi.mock("@/components/auto-updater", () => ({ default: () => { throw new Error("Shell failed"); } }));
vi.mock("@/components/ui/toaster", () => ({ Toaster: () => null }));
vi.mock("@/components/common/theme", () => ({ ThemeProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/utils/hook", () => ({ renderRightClickMenu: () => {} }));
vi.mock("@/middlelayers/database", () => ({
  getDatabase: vi.fn(async () => ({ select: async () => [{ data: "0.9.5" }] })),
}));

it("shows desktop recovery when the shell crashes outside the routes", () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const preventJsdomError = (event: ErrorEvent) => event.preventDefault();
  window.addEventListener("error", preventJsdomError);
  try {
    render(<App />);
    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    expect(screen.getByText(/Shell failed/)).toBeVisible();
  } finally {
    consoleError.mockRestore();
    window.removeEventListener("error", preventJsdomError);
  }
});
