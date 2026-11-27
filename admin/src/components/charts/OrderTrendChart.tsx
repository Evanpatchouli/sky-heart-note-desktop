import { useMemo, useState } from "react";
import type { DashboardAnalytics } from "@sky-club/common";
import type { EChartsOption, LineSeriesOption } from "echarts";
import { Chart, EmptyChart } from "./chart-surface";
import { axisLabel, categoryAxis, colors, gradient, numberText, valueAxis } from "./chart-style";

type TrendSeries = { name: string; values: (number | null)[]; color: string; fill: string; dashed?: boolean };
function Trend({ dates, series, unit }: { dates: string[]; series: TrendSeries[]; unit: string }) {
  const [hidden, setHidden] = useState<string[]>([]);
  const option = useMemo<EChartsOption>(() => ({
    grid: { left: 4, right: 12, top: 18, bottom: 8, outerBoundsMode: "same", outerBoundsContain: "axisLabel" },
    tooltip: { trigger: "axis", axisPointer: { type: "line", lineStyle: { color: "#9eafc6", type: "dashed" } },
      valueFormatter: value => typeof value === "number" && Number.isFinite(value) ? `${numberText(value)} ${unit}` : "无回执" },
    xAxis: { ...categoryAxis, data: dates, boundaryGap: false,
      axisLabel: { ...axisLabel, formatter: (date: string) => date.slice(5).replace("-", "/"), margin: 12 } },
    yAxis: { ...valueAxis, minInterval: unit === "笔" ? 1 : undefined },
    series: series.filter(item => !hidden.includes(item.name)).map((item): LineSeriesOption => ({
      id: item.name, name: item.name, type: "line", smooth: 0.22, smoothMonotone: "x", symbol: "circle", symbolSize: 6,
      showSymbol: dates.length <= 7 || item.values.includes(null), showAllSymbol: true, data: item.values, clip: true,
      lineStyle: { width: 2.7, color: item.color, type: item.dashed ? "dashed" : "solid" }, itemStyle: { color: item.color },
      areaStyle: { color: gradient(item.fill, "rgba(255,255,255,0.01)") },
      emphasis: { focus: "series", scale: 1.6 },
    })),
  }), [series, dates, unit, hidden]);
  return <>
    <div className="bi-trend-legend" aria-label="趋势图例">
      {series.map(item => <button type="button" key={item.name} aria-pressed={!hidden.includes(item.name)}
        onClick={() => setHidden(previous => previous.includes(item.name)
          ? previous.filter(name => name !== item.name) : [...previous, item.name])}>
        <i style={{ color: item.color, borderTopStyle: item.dashed ? "dashed" : "solid" }} />{item.name}
      </button>)}
      <small>单位 · {unit}</small>
    </div>
    <Chart option={option} label={series.map(item => item.name).join("、") + "逐日趋势"} height={198} />
  </>;
}

export default function OrderTrendChart({ data }: { data: NonNullable<DashboardAnalytics["orders"]>["days"] }) {
  const dates = useMemo(() => data.map(day => day.date), [data]);
  const series = useMemo(() => [
    { name: "新增订单", values: data.map(day => day.newOrders), color: colors.blue, fill: "rgba(74,120,245,0.32)" },
    { name: "其中已派发", values: data.map(day => day.publishedOrders), color: colors.mint, fill: "rgba(37,180,163,0.17)", dashed: true },
  ], [data]);
  const total = data.reduce((sum, day) => sum + day.newOrders, 0);
  return total ? <>
    <div className="bi-trend-total"><strong>{numberText(total)}</strong><small>笔新增订单</small></div>
    <Trend dates={dates} series={series} unit="笔" />
  </> : <EmptyChart>所选周期暂无新增送心订单</EmptyChart>;
}

export function RevenueTrend({ data, average }: { data: NonNullable<DashboardAnalytics["finance"]>["days"]; average: boolean }) {
  const dates = useMemo(() => data.map(day => day.date), [data]);
  const series = useMemo(() => [{
    name: average ? "平均原始收款" : "原始收款",
    values: data.map(day => average
      ? day.receiptCount ? Math.round(day.receivedCents / day.receiptCount) / 100 : null
      : day.receivedCents / 100),
    color: colors.violet, fill: "rgba(150,102,226,0.32)",
  }], [data, average]);
  const total = data.reduce((sum, day) => sum + day.receivedCents, 0);
  const receipts = data.reduce((sum, day) => sum + day.receiptCount, 0);
  return receipts ? <>
    <div className="bi-trend-total"><strong>¥{(average ? Math.round(total / receipts) / 100 : total / 100)
      .toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
      <small>{average ? "每笔回执" : "周期实收"}</small></div>
    <Trend key={String(average)} dates={dates} series={series} unit="元" />
  </> : <EmptyChart>所选周期暂无收款回执</EmptyChart>;
}
