// Whether the sidebar Share action can open the share image dialog, from the app boot phase.
// Desktop (src/components/sidebar) and iPad (src/mobile/components/mobile/navigation.tsx)
// rails both use it; the phone keeps its Overview button, which only renders with data.
export type ShareAvailability = "ready" | "booting" | "empty" | "failed"

export type ShareNavAction = { state: ShareAvailability; onOpen: () => void }

export function shareUnavailableKey(state: ShareAvailability): string | null {
  return state === "ready" ? null : `share.unavailable.${state}`
}
