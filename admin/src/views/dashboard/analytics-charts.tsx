import { memo, useState, type ReactNode } from "react";
import type { DashboardAnalytics, DashboardSnapshot } from "@sky-club/common";
import { ChartCard } from "@/components/charts/chart-surface";
import { colors } from "@/components/charts/chart-style";
import OrderTrendChart, { RevenueTrend } from "@/components/charts/OrderTrendChart";
import FulfillmentGaugeChart from "@/components/charts/FulfillmentGaugeChart";
import StatusDistributionChart from "@/components/charts/StatusDistributionChart";
import SourceComparisonChart from "@/components/charts/SourceComparisonChart";
import HeatmapCalendarChart, { HourlyHeatmap } from "@/components/charts/HeatmapCalendarChart";
import TopMembersChart, { BusinessChart, Ranking } from "@/components/charts/TopMembersChart";
import OrderFunnel from "@/components/charts/OrderFunnel";
import "./charts.css";

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="bi-chart-section" aria-label={title}>
    <h2>{title}</h2><div className="bi-chart-grid">{children}</div></section>;
}
function Choices<T extends string>({ label, options, value, change }: {
  label: string; options: readonly T[]; value: T; change: (value: T) => void;
}) {
  return <div className="bi-choice" aria-label={label}>{options.map(item => <button type="button"
    key={item} aria-pressed={item === value} onClick={() => change(item)}>{item}</button>)}</div>;
}
function RevenueCard({ data, span }: { data: NonNullable<DashboardAnalytics["finance"]>; span: 7 | 12 }) {
  const [metric, setMetric] = useState<"实收" | "均价">("实收");
  return <ChartCard title="收款趋势" detail="选定周期 · 按送心订单原始回执的收款日统计" span={span}
    action={<Choices label="收款趋势指标" options={["实收", "均价"] as const} value={metric} change={setMetric} />}>
    <RevenueTrend data={data.days} average={metric === "均价"} />
  </ChartCard>;
}
function OrderRankingCard({ data }: { data: NonNullable<DashboardAnalytics["orders"]> }) {
  const [group, setGroup] = useState<"派单人" | "收心账号">("派单人");
  const rows = group === "派单人"
    ? data.dispatchers.map(row => ({id: row.userId, name: row.nickname ?? row.userId, value: row.count}))
    : data.accounts.map(row => ({id: row.account, name: row.account, value: row.count}));
  return <ChartCard title="订单贡献排行" detail="选定周期 · 前五名，条长相对榜首，占比按全部新增送心订单">
    <Choices label="订单排行维度" options={["派单人", "收心账号"] as const} value={group} change={setGroup} />
    <Ranking data={rows} total={data.funnel.created} color={group === "派单人" ? colors.blue : colors.violet}
      empty={"暂无可归属的" + group + "订单"} />
  </ChartCard>;
}
function LoadMessage({ label, error, retry }: { label: string; error?: string; retry: () => void }) {
  return <div className="bi-chart-message" role={error ? "alert" : "status"}>{error
    ? <><span>{label}加载失败 · {error}</span><button type="button" onClick={retry}>重试</button></>
    : <span>正在加载{label}…</span>}</div>;
}
interface Props {
  snapshot?: DashboardSnapshot; period?: DashboardAnalytics; canReadOrders: boolean; canReadFinance: boolean;
  snapshotError?: string; periodError?: string; onRetrySnapshot: () => void; onRetryPeriod: () => void;
}
function DashboardCharts({ snapshot, period, snapshotError, periodError, canReadOrders, canReadFinance, onRetrySnapshot, onRetryPeriod }: Props) {
  const orders = canReadOrders ? period?.orders : undefined;
  const stats = canReadOrders ? snapshot?.orderStats : undefined;
  const operations = canReadOrders ? snapshot?.operations : undefined;
  const finance = canReadFinance ? period?.finance : undefined;
  return <div className="bi-chart-area">
    {(!snapshot || snapshotError) && <LoadMessage label="当前快照" error={snapshotError} retry={onRetrySnapshot} />}
    {(!period || periodError) && <LoadMessage label="周期分析" error={periodError} retry={onRetryPeriod} />}
    {(orders || stats) && <Section title="核心经营趋势">
      {orders && <ChartCard title="订单趋势" detail="选定周期 · 按创建日统计送心订单及其中当前已派发的订单" span={stats ? 8 : 12}>
        <OrderTrendChart data={orders.days} /></ChartCard>}
      {stats && <ChartCard title="履约完成率" detail="全量快照 · 按次送心订单" span={orders ? 4 : 12}>
        <FulfillmentGaugeChart {...stats.fulfillment} /></ChartCard>}
    </Section>}
    {(stats || operations || orders || finance) && <Section title={canReadOrders
      ? canReadFinance ? "业务结构与收入" : "业务结构" : "收款分析"}>
      {stats && <ChartCard title="订单状态分布" detail="全量快照 · 送心订单当前派发状态"><StatusDistributionChart data={stats.statusStats} /></ChartCard>}
      {operations && <ChartCard title="订单来源对比" detail="全量快照 · 按送心订单来源分组"><SourceComparisonChart data={operations.sources} /></ChartCard>}
      {orders && <ChartCard title="业务类型分布" detail="选定周期 · 按创建日统计各板块订单" span={finance ? 5 : 12}>
        <BusinessChart data={orders.businesses} /></ChartCard>}
      {finance && <RevenueCard data={finance} span={orders ? 7 : 12} />}
    </Section>}
    {orders && <Section title="业务活跃度">
      <ChartCard title="订单活跃日历" detail="选定周期 · 送心订单每日新增量" span={5}>
        <HeatmapCalendarChart key={period!.startDate + period!.endDate} data={orders.days} /></ChartCard>
      <ChartCard title="订单高峰时段" detail="选定周期 · 按北京时间汇总送心订单的创建星期和小时" span={7}>
        <HourlyHeatmap data={orders.hours} /></ChartCard>
    </Section>}
    {(orders || stats) && <Section title="贡献与转化">
      {orders && <><OrderRankingCard data={orders} />
        <ChartCard title="派单转化漏斗" detail="选定周期 · 同批送心订单逐级满足条件，占比相对于创建总数">
          <OrderFunnel data={orders.funnel} /></ChartCard></>}
      {stats && <ChartCard title="团员履约贡献排行" detail="全量快照 · 前十名，条长相对榜首，占比按全部已履约次数" span={12}>
        <TopMembersChart data={stats.topMembers} total={operations?.deliveredGiftTimes ?? 0} /></ChartCard>}
    </Section>}
  </div>;
}
export default memo(DashboardCharts);
