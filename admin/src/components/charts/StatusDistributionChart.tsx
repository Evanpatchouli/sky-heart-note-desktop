import { useMemo, useState } from "react";
import type { EChartsOption } from "echarts";
import { dashboardOrderStatuses, type DashboardStatusStats, type DashboardOrderStatus } from "@sky-club/common";
import { Chart, EmptyChart } from "./chart-surface";
import { colors, numberText, percentText } from "./chart-style";

const statusColors: Partial<Record<DashboardOrderStatus, string>> = {
  draft: colors.grey, pending_dispatch: colors.amber, pending_assignment: "#c5a84a", published: colors.blue,
  cancelled: colors.rose, withdrawn: "#ad879c", closed: colors.mint,
};

export default function StatusDistributionChart({ data }: { data: DashboardStatusStats[] }) {
  const [hidden, setHidden] = useState<string[]>([]);
  const total = data.reduce((sum, row) => sum + row.count, 0);
  const rows = useMemo(() => data.filter(row => row.count > 0).sort((a, b) => b.count - a.count)
    .map(row => ({ value: row.count, name: dashboardOrderStatuses[row.status] ?? row.status,
      itemStyle: { color: statusColors[row.status] ?? colors.cyan } })), [data]);
  const option = useMemo<EChartsOption>(() => ({
    tooltip: { formatter: param => {
      const item = Array.isArray(param) ? param[0] : param;
      return `${item.name}\n${numberText(Number(item.value))} 笔 · 占全部 ${percentText(Number(item.value), total)}`;
    } },
    series: [{ type: "pie", radius: ["65%", "88%"], center: ["50%", "50%"], startAngle: 95,
      stillShowZeroSum: false, label: { show: false }, labelLine: { show: false },
      padAngle: rows.length > 1 ? Math.min(1.4, rows[rows.length - 1].value / total * 100) : 0,
      itemStyle: { borderRadius: 3 }, emphasis: { scaleSize: 3 },
      data: rows.filter(item => !hidden.includes(item.name)) }],
  }), [rows, hidden, total]);
  if (!total) return <EmptyChart>暂无送心订单</EmptyChart>;
  return <div className="bi-donut-layout">
    <div className="bi-donut-figure"><Chart option={option} label={`派发状态分布，共 ${total} 笔`} height={161} />
      <div className="bi-donut-center"><strong>{numberText(total)}</strong><small>订单总量</small></div></div>
    <div className="bi-donut-legend" aria-label="派发状态图例">
      {rows.map(row => <button type="button" key={row.name} aria-pressed={!hidden.includes(row.name)}
        onClick={() => setHidden(prev => prev.includes(row.name) ? prev.filter(name => name !== row.name) : [...prev, row.name])}>
        <i style={{background: row.itemStyle.color}}/><span>{row.name}</span>
        <b>{numberText(row.value)} 笔</b><small>{percentText(row.value, total)}</small>
      </button>)}
    </div>
  </div>;
}
