import { useSyncExternalStore } from "react";

const desktop = window.matchMedia("(min-width: 900px)");

function subscribe(notify: () => void) {
  desktop.addEventListener("change", notify);
  return () => desktop.removeEventListener("change", notify);
}

export function useDesktopClaimBoard() {
  return useSyncExternalStore(subscribe, () => desktop.matches);
}
