import { useMemo, useState } from "react";
import type { DashboardSourceTotals } from "@sky-club/common";
import type { EChartsOption } from "echarts";
import { sourceLabels } from "@/views/club/dashboard-shared";
import { Chart, EmptyChart } from "./chart-surface";
import { categoryAxis, colors, gradient, legendStyle, numberText, valueAxis } from "./chart-style";

const modes = {
  "履约次数": { unit: "次", measures: [
    { name: "约定赠送", field: "agreedGiftTimes", color: colors.blue, fade: "#76a5fa" },
    { name: "已履约", field: "deliveredGiftTimes", color: colors.mint, fade: "#63c9ba" }] },
  "订单数": { unit: "笔", measures: [{ name: "订单数量", field: "orders", color: colors.blue, fade: "#76a5fa" }] },
  "到账爱心": { unit: "颗", measures: [{ name: "已知到账", field: "knownReceivedHearts", color: colors.rose, fade: "#eba4b6" }] },
} as const;
type Mode = keyof typeof modes;

export default function SourceComparisonChart({ data }: { data: DashboardSourceTotals[] }) {
  const [mode, setMode] = useState<Mode>("履约次数");
  const { unit, measures } = modes[mode];
  const option = useMemo<EChartsOption>(() => ({
    grid: { left: 4, right: 9, top: 28, bottom: 42, outerBoundsMode: "same", outerBoundsContain: "axisLabel" },
    legend: legendStyle,
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, valueFormatter: value => `${numberText(Number(value))} ${unit}` },
    xAxis: { ...categoryAxis, data: data.map(item => sourceLabels[item.source]) },
    yAxis: { ...valueAxis, minInterval: 1 },
    series: measures.map(item => ({ type: "bar", name: item.name, barMaxWidth: 26, barGap: "18%",
      itemStyle: { color: gradient(item.fade, item.color), borderRadius: [4, 4, 0, 0] },
      data: data.map(row => row[item.field]) })),
  }), [data, measures, unit]);
  if (!data.some(row => row.orders > 0)) return <EmptyChart>暂无订单来源数据</EmptyChart>;
  return <>
    <div className="bi-chart-tools"><div className="bi-choice" aria-label="来源比较指标">
      {(Object.keys(modes) as Mode[]).map(item => <button type="button" key={item} aria-pressed={mode === item}
        onClick={() => setMode(item)}>{item}</button>)}</div><small>单位 · {unit}</small></div>
    <Chart key={mode} option={option} label={`按来源比较${mode}，单位${unit}`} height={192} />
  </>;
}
