import { useMemo } from "react";
import type { DashboardAnalytics } from "@sky-club/common";
import type { EChartsOption } from "echarts";
import { Chart, EmptyChart } from "./chart-surface";
import { colors, numberText, percentText } from "./chart-style";

const stages = [
  { field: "created", name: "创建订单", color: colors.blue },
  { field: "assigned", name: "归属派单人", color: "#5484d3" },
  { field: "published", name: "有发布记录", color: "#2c98aa" },
  { field: "claimed", name: "已有承接", color: colors.mint },
] as const;
export default function OrderFunnel({ data }: { data: NonNullable<DashboardAnalytics["orders"]>["funnel"] }) {
  const option = useMemo<EChartsOption>(() => ({
    tooltip: { formatter: param => {
      const item = Array.isArray(param) ? param[0] : param;
      return `${item.name}\n${numberText(Number(item.value))} 笔 · 占创建 ${percentText(Number(item.value), data.created)}`;
    } },
    series: [{ type: "funnel", left: "3%", right: "3%", top: 4, bottom: 4, min: 0, max: data.created,
      minSize: 0, maxSize: "100%", sort: "none", gap: 4, label: { show: false }, labelLine: { show: false },
      itemStyle: { borderWidth: 0 }, emphasis: { label: { show: false } },
      data: stages.map(stage => ({ name: stage.name, value: data[stage.field], itemStyle: { color: stage.color } })) }],
  }), [data]);
  if (!data.created) return <EmptyChart>所选周期暂无送心订单</EmptyChart>;
  return <div className="bi-funnel-layout"><Chart option={option} label="创建、归属、发布及承接转化漏斗" height={200} />
    <ol>{stages.map(stage => <li key={stage.field}><span>{stage.name}</span>
      <strong>{numberText(data[stage.field])} 笔 <small>· {percentText(data[stage.field], data.created)}</small></strong></li>)}</ol></div>;
}
