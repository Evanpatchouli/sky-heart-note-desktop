import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRightOutlined, AuditOutlined, CheckCircleOutlined, ClockCircleOutlined, DollarOutlined,
  FundOutlined, InboxOutlined, WalletOutlined } from "@ant-design/icons";
import type { DashboardSnapshot } from "@sky-club/common";
import { dashboardOrderUrl, orderMoney } from "../club/dashboard-shared";

const groupedMoney = (cents: number) => orderMoney(cents).replace(/\B(?=(\d{3})+\.)/g, ",");

function Metric({ label, value, unit, note, icon, tone, to }: {
  label: string; value: string; unit?: string; note: string; icon: ReactNode; tone: string; to?: string;
}) {
  const body = <>
    <span className="bi-metric-label"><span className="bi-metric-icon">{icon}</span>{label}</span>
    <span className="bi-metric-value">{value}{unit && <small>{unit}</small>}</span>
    <span className="bi-metric-note">{note}</span>
    {to && <ArrowRightOutlined aria-hidden className="bi-metric-link" />}
  </>;
  return to ? <Link to={to} className="bi-metric" data-tone={tone} aria-label={`${label}，${value}${unit ?? ""}，查看明细`}>{body}</Link>
    : <div className="bi-metric" data-tone={tone}>{body}</div>;
}

export default function MetricCards({ snapshot, canReadOrders, canReadFinance }: {
  snapshot: DashboardSnapshot; canReadOrders: boolean; canReadFinance: boolean;
}) {
  const operations = canReadOrders ? snapshot.operations : undefined;
  const finance = canReadFinance ? snapshot.finance : undefined;
  const receipt = canReadFinance ? snapshot.receiptStats : undefined;
  return <section className="bi-overview" aria-label="经营概览">
    {operations && <div className="bi-metrics bi-operations" role="group" aria-label="运营指标">
      <Metric label="待派发订单" value={operations.pendingOrders.toLocaleString("zh-CN")} unit="笔" note="含已分配派单人的草稿"
        tone="amber" icon={<ClockCircleOutlined />} to={dashboardOrderUrl({ metric: "pending_dispatch" })} />
      <Metric label="可承接次数" value={operations.claimableGiftTimes.toLocaleString("zh-CN")} unit="次" note="当前可领取的送心次数"
        tone="blue" icon={<InboxOutlined />} to={dashboardOrderUrl({ metric: "claimable" })} />
      <Metric label="已履约次数" value={operations.deliveredGiftTimes.toLocaleString("zh-CN")} unit="次" note="累计有效履约次数"
        tone="teal" icon={<CheckCircleOutlined />} to={dashboardOrderUrl({ metric: "fulfilled" })} />
      <Metric label="改价退款待办" value={operations.actionOrders.toLocaleString("zh-CN")} unit="笔" note="当前需跟进的订单"
        tone="rose" icon={<AuditOutlined />} to={dashboardOrderUrl({ metric: "action_required" })} />
    </div>}
    {finance && <div className="bi-metrics bi-finance" role="group" aria-label="财务指标">
      {receipt && <>
        <Metric label="总收入" value={groupedMoney(receipt.totalRevenue)} note="送心订单累计初始实收" tone="violet" icon={<DollarOutlined />} />
        <Metric label="平均订单价值" value={groupedMoney(receipt.averageOrderValue)} note="按有初始收款的送心单计算" tone="pink" icon={<FundOutlined />} />
      </>}
      <Metric label="团费余额" value={groupedMoney(finance.clubBalanceCents)} note="团费账户当前余额" tone="cyan"
        icon={<WalletOutlined />} to="/club/settlements?view=ledger" />
    </div>}
  </section>;
}
