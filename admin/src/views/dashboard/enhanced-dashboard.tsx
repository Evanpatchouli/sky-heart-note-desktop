import { useCallback, useState } from "react";
import { Alert, Button, Skeleton } from "antd";
import { BarChartOutlined, ReloadOutlined } from "@ant-design/icons";
import { getDashboardAnalytics, getDashboardSnapshot } from "@/api/club-dashboard.api";
import DashboardCharts from "./analytics-charts";
import MetricCards from "./metric-cards";
import { AttentionPanel, SettlementPanel } from "./operations-panels";
import { PeriodFilter } from "./period-filter";
import { type PeriodSelection, useDashboardPeriod } from "./use-dashboard-period";
import { useDashboardResource } from "./use-dashboard-resource";
import "./dashboard.css";

export default function EnhancedDashboard({ clubName, canReadOrders, canReadFinance }: {
  clubName?: string; canReadOrders: boolean; canReadFinance: boolean;
}) {
  const [selection, setSelection] = useState<PeriodSelection>(30);
  const { startDate, endDate, today } = useDashboardPeriod(selection);
  const loadPeriod = useCallback((signal: AbortSignal) => getDashboardAnalytics({ startDate, endDate }, signal), [startDate, endDate]);
  const snapshot = useDashboardResource(getDashboardSnapshot);
  const period = useDashboardResource(loadPeriod);
  return <div className="bi-dashboard">
    <header className="bi-header">
      <div className="bi-title-row">
        <span className="bi-title-icon"><BarChartOutlined /></span>
        <div><h1>运营驾驶舱</h1><p>{clubName || "Sky Club"} · 经营分析</p></div>
      </div>
      <div className="bi-header-tools">
        <div className="bi-filter-row">
          <PeriodFilter selection={selection} period={{ startDate, endDate }} today={today} onChange={setSelection} />
          <button type="button" className="bi-refresh" title="刷新数据" aria-label="刷新数据"
            disabled={snapshot.loading && period.loading} onClick={() => { snapshot.refresh(); period.refresh(); }}><ReloadOutlined /></button>
        </div>
        <span className="bi-date-caption">{startDate} 至 {endDate} · 北京时间</span>
      </div>
    </header>
    <div className="bi-section-title"><h2>经营概览</h2><span>全量快照</span></div>
    {snapshot.error ? <Alert type="error" showIcon title={`经营概览加载失败 · ${snapshot.error}`}
      action={<Button size="small" onClick={snapshot.refresh}>重试概览</Button>} />
      : snapshot.data ? <MetricCards snapshot={snapshot.data} canReadOrders={canReadOrders} canReadFinance={canReadFinance} />
      : <div className="bi-loading" role="status" aria-label="加载经营概览"><Skeleton active title={false} paragraph={{ rows: 3 }} /></div>}
    <DashboardCharts snapshot={snapshot.data} period={period.data} canReadOrders={canReadOrders} canReadFinance={canReadFinance}
      snapshotError={snapshot.error} periodError={period.error} onRetrySnapshot={snapshot.refresh} onRetryPeriod={period.refresh} />
    {canReadOrders && snapshot.data?.operations && <AttentionPanel operations={snapshot.data.operations} />}
    {canReadFinance && snapshot.data?.finance && <SettlementPanel finance={snapshot.data.finance} />}
  </div>;
}
