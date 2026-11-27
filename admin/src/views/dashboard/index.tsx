import { Link, useOutletContext, useSearchParams } from "react-router";
import { Alert, Button, Empty, Spin } from "antd";
import { type DashboardMetric } from "@sky-club/common";
import { useLoginStore } from "@/auth/store";
import type { AdminClubContext } from "../home";
import { metricLabels } from "../club/dashboard-shared";
import OrderList from "../club/order-list";
import EnhancedDashboard from "./enhanced-dashboard";

export default function Dashboard() {
  const token = useLoginStore(state => state.token);
  const { club, loadFailed, reload } = useOutletContext<AdminClubContext>();
  const [params] = useSearchParams();
  if (loadFailed) return <Alert type="error" showIcon title="俱乐部加载失败" action={<Button onClick={reload}>重试</Button>} />;
  if (club === undefined) return <Spin aria-label="加载俱乐部" />;
  const canReadOrders = !!club?.permissions.includes("CLUB_ORDERS_READ");
  const canReadFinance = !!club?.permissions.includes("CLUB_FINANCE_READ");
  if (!canReadOrders && !canReadFinance) return <Empty description="当前账号没有订单或财务查看权限" />;

  const metric = params.get("metric");
  if (metric !== null && Object.hasOwn(metricLabels, metric)) {
    if (metric === "ready_to_close" ? !canReadFinance : !canReadOrders) {
      return <Empty description="当前账号没有查看此仪表盘明细的权限"><Link to="/dashboard">返回仪表盘</Link></Empty>;
    }
    return <OrderList key={`${token}/${metric}/${canReadOrders}/${canReadFinance}`} metric={metric as DashboardMetric}
      canReadOrders={canReadOrders} canReadFinance={canReadFinance} />;
  }
  return <EnhancedDashboard key={`${token}/${canReadOrders}/${canReadFinance}`} clubName={club?.name}
    canReadOrders={canReadOrders} canReadFinance={canReadFinance} />;
}
