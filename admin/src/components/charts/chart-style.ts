export const colors = {
  blue: "#376ae5", mint: "#169883", violet: "#8254d0", amber: "#d88c22",
  cyan: "#2496ae", rose: "#d66084", grey: "#8c99ac", ink: "#1e304d",
};
export const chartFont = '"Segoe UI", "Microsoft YaHei", sans-serif';
export const axisLabel = { color: "#617189", fontSize: 11, fontFamily: chartFont, hideOverlap: true };
export const valueAxis = {
  type: "value" as const, axisLabel, splitNumber: 4,
  splitLine: { lineStyle: { color: "#e4eaf2", type: "dashed" as const } },
};
export const categoryAxis = {
  type: "category" as const, axisLabel, axisTick: { show: false },
  axisLine: { lineStyle: { color: "#dce4ef" } },
};
export const legendStyle = {
  type: "scroll" as const, bottom: 0, left: "center", icon: "roundRect", itemWidth: 14,
  itemHeight: 5, itemGap: 16, textStyle: { color: "#52627a", fontSize: 11, fontFamily: chartFont },
};
export const numberText = (value: number) => value.toLocaleString("zh-CN");
export const percentText = (value: number, total: number) => total > 0
  ? `${Number((100 * value / total).toFixed(1))}%` : "—";
export function gradient(start: string, end: string, horizontal = false) {
  return { type: "linear" as const, x: 0, y: 0, x2: horizontal ? 1 : 0, y2: horizontal ? 0 : 1,
    colorStops: [{ offset: 0, color: start }, { offset: 1, color: end }] };
}
