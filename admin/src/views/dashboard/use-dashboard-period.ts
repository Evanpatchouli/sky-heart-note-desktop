import { useEffect, useState } from "react";
import type { DashboardPeriod } from "@sky-club/common";

export const dayMs = 86_400_000;
const beijingOffset = 8 * 3_600_000;
export const presets = [7, 30, 90] as const;
export type PeriodSelection = typeof presets[number] | DashboardPeriod;

function todayInBeijing() {
  return new Date(Date.now() + beijingOffset).toISOString().slice(0, 10);
}

export function useDashboardPeriod(selection: PeriodSelection) {
  const [today, setToday] = useState(todayInBeijing);
  useEffect(() => {
    const update = () => setToday(todayInBeijing());
    const timer = window.setTimeout(update, dayMs - ((Date.now() + beijingOffset) % dayMs) + 5);
    document.addEventListener("visibilitychange", update);
    return () => { window.clearTimeout(timer); document.removeEventListener("visibilitychange", update); };
  }, [today]);
  const period = typeof selection === "number"
    ? { startDate: new Date(Date.parse(today) - (selection - 1) * dayMs).toISOString().slice(0, 10), endDate: today }
    : selection;
  return { ...period, today };
}
