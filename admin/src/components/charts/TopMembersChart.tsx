import { type CSSProperties } from "react";
import { settlementBusinessLabels, type DashboardAnalytics, type DashboardMemberStats } from "@sky-club/common";
import { EmptyChart } from "./chart-surface";
import { colors, numberText, percentText } from "./chart-style";

type RankItem = { id: string; name: string; value: number; detail?: string; color?: string };
export function Ranking({ data, total, unit = "笔", color = colors.blue, empty, relativeToLeader = true }: {
  data: RankItem[]; total: number; unit?: string; color?: string; empty: string; relativeToLeader?: boolean;
}) {
  if (!data.length) return <EmptyChart>{empty}</EmptyChart>;
  const barMaximum = relativeToLeader ? data[0].value : total;
  return <ol className="bi-ranking-list">
    {data.map((row, index) => <li key={row.id} style={{ "--rank-color": row.color ?? color } as CSSProperties}>
      <span className="bi-rank-number">{String(index + 1).padStart(2, "0")}</span>
      <div className="bi-rank-info"><div>
        <span title={row.detail ? `${row.name} · ${row.detail}` : row.name}>{row.name}</span>
        <b>{numberText(row.value)}<small> {unit}</small></b></div>
        <div className="bi-rank-track"><i style={{ width: (barMaximum > 0 ? Math.min(100, row.value / barMaximum * 100) : 0) + "%" }} /></div>
        {row.detail && <small className="bi-rank-extra">{row.detail}</small>}
      </div>
      <small className="bi-rank-share">{percentText(row.value, total)}</small>
    </li>)}
  </ol>;
}

export default function TopMembersChart({ data, total }: { data: DashboardMemberStats[]; total: number }) {
  return <Ranking unit="次" color={colors.mint} total={total} data={data.map(row => ({
    id: row.userId, name: row.nickname || row.userId, value: row.deliveredGiftTimes,
    detail: `${numberText(row.ordersCount)} 笔订单`,
  }))} empty="暂无团员履约记录" />;
}

export function BusinessChart({ data }: { data: NonNullable<DashboardAnalytics["orders"]>["businesses"] }) {
  const rows = [...data].sort((a,b) => b.count - a.count);
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  const palette = { heart_delivery: colors.blue, daily_run: colors.violet, companionship: colors.rose };
  return total ? <><div className="bi-trend-total"><strong>{numberText(total)}</strong><small>笔业务订单</small></div>
    <Ranking total={total} relativeToLeader={false} data={rows.map(row => ({ id: row.businessType, name: settlementBusinessLabels[row.businessType],
      value: row.count, color: palette[row.businessType] }))} empty="所选周期暂无业务订单" /></>
    : <EmptyChart>所选周期暂无业务订单</EmptyChart>;
}
