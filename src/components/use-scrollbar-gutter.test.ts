import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useScrollbarGutterVar } from "./use-scrollbar-gutter";

let observed: (() => void) | undefined;
class FakeObserver {
  constructor(callback: () => void) { observed = callback; }
  observe() {}
  disconnect() { observed = undefined; }
}

afterEach(() => { vi.unstubAllGlobals(); observed = undefined; });

function scroller(offsetWidth: number, clientWidth: number, borders = 0) {
  const node = document.createElement("main");
  Object.defineProperty(node, "offsetWidth", { configurable: true, get: () => offsetWidth });
  Object.defineProperty(node, "clientWidth", { configurable: true, get: () => clientWidth });
  node.style.borderLeftWidth = `${borders}px`;
  return node;
}

it("publishes the scroll container's scrollbar width and follows later changes", () => {
  vi.stubGlobal("ResizeObserver", FakeObserver);
  const node = scroller(1600, 1585);
  const { unmount } = renderHook(() => useScrollbarGutterVar({ current: node }));
  expect(node.style.getPropertyValue("--t3-main-gutter")).toBe("15px");
  Object.defineProperty(node, "clientWidth", { configurable: true, get: () => 1600 });
  observed?.();
  expect(node.style.getPropertyValue("--t3-main-gutter")).toBe("0px");
  unmount();
  expect(observed).toBeUndefined();
});

it("does nothing without a mounted element", () => {
  vi.stubGlobal("ResizeObserver", FakeObserver);
  expect(() => renderHook(() => useScrollbarGutterVar({ current: null }))).not.toThrow();
});
