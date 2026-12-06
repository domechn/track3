import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

export function setupRadixSelect() {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
}

export async function chooseSelect(trigger: HTMLElement, optionName: string | RegExp) {
  setupRadixSelect();
  const user = userEvent.setup();
  await user.click(trigger);
  await user.click(screen.getByRole("option", { name: optionName }));
}
