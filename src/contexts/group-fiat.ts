import { useSyncExternalStore } from "react";
import { getGroupFiat, saveGroupFiat } from "@/middlelayers/configuration";

// The display-only "Combine fiat into USD" switch (configs.groupFiat). Views read it with
// useGroupFiat() and pass it to the display queries; it is never consulted by refresh,
// history, sync, export, cost basis, rebalance, goals or the assistant.
let shown = false;
const listeners = new Set<() => void>();

export function isGroupFiatShown(): boolean {
  return shown;
}

export function setGroupFiatShown(next: boolean) {
  if (next === shown) return;
  shown = next;
  listeners.forEach((listener) => listener());
}

// Called at startup, after a configuration save and after data changes (a sync pull can
// bring a new settings row). A failed read keeps the current value.
export async function reloadGroupFiat(): Promise<void> {
  try {
    setGroupFiatShown(await getGroupFiat());
  } catch {
    // keep the current value
  }
}

// The settings switch: writes configs.groupFiat on its own (row 12 only, see saveGroupFiat()),
// then shows the new value. On failure the display keeps the old value and the error is thrown.
export async function changeGroupFiat(next: boolean): Promise<void> {
  await saveGroupFiat(next);
  setGroupFiatShown(next);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useGroupFiat(): boolean {
  return useSyncExternalStore(subscribe, isGroupFiatShown, isGroupFiatShown);
}
