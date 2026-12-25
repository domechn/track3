import { createContext, useContext } from "react";
import { cn } from "@/lib/utils";

/**
 * The desktop shell renders page-specific controls (range presets, date picker, updated stamp)
 * into the title row of the page through this slot. Pages place `<PageActionsSlot />` at the
 * right side of their heading; the shell portals the controls for the current route into it.
 */
export const PageActionsSlotContext = createContext<(node: HTMLElement | null) => void>(() => {});

export function PageActionsSlot({ className }: { className?: string }) {
  const register = useContext(PageActionsSlotContext);
  return <div ref={register} className={cn("t3-page-actions", className)} data-page-actions="" />;
}
