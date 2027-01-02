import { render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FitText } from "./fit-text";

// jsdom has no layout: model a box whose text width scales with its font size.
function layout(box: number, textAtBase: number, base = 20) {
  const size = (element: HTMLElement) => parseFloat(element.style.fontSize || `${base}`);
  const wraps = (element: HTMLElement) => element.dataset.fit === "wrap";
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) =>
    ({ fontSize: `${size(element as HTMLElement)}px` }) as CSSStyleDeclaration);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => box);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    return wraps(this) ? box : Math.ceil(textAtBase * size(this) / base);
  });
}

afterEach(() => vi.restoreAllMocks());

it("keeps the stylesheet size when the text fits", () => {
  layout(200, 150);
  const { getByText } = render(<FitText>¥315,770.12</FitText>);
  const text = getByText("¥315,770.12");
  expect(text.style.fontSize).toBe("");
  expect(text).not.toHaveAttribute("data-fit");
});

it("shrinks the font until the whole value fits instead of cutting it off", () => {
  layout(200, 300);
  const { getByText } = render(<FitText>¥123,456,789,012.34</FitText>);
  const text = getByText("¥123,456,789,012.34");
  expect(parseFloat(text.style.fontSize)).toBeLessThan(20);
  expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
  expect(text).toHaveAttribute("data-fit", "shrunk");
});

it("wraps the value when even the smallest font would not fit", () => {
  layout(40, 400);
  const { getByText } = render(<FitText minSize={10}>¥123,456,789,012,345.67</FitText>);
  const text = getByText("¥123,456,789,012,345.67");
  expect(text).toHaveAttribute("data-fit", "wrap");
  expect(text.style.fontSize).toBe("10px");
});

it("renders the requested element with its class", () => {
  layout(200, 100);
  const { container } = render(<FitText as="strong" className="primary">$1.00</FitText>);
  expect(container.querySelector("strong.primary")).toHaveTextContent("$1.00");
});
