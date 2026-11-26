import { Navigate, useOutletContext, useSearchParams } from "react-router";
import { Alert, Button, Empty, Spin } from "antd";
import { ServiceOrders } from "@sky-club/common/service-orders";
import { useLoginStore } from "@/auth/store";
import type { AdminClubContext } from "../home";
import { metricLabels } from "./dashboard-shared";
import OrderList from "./order-list";

export default function Orders() {
  const { club, loadFailed, reload } = useOutletContext<AdminClubContext>();
  const [params, setParams] = useSearchParams();
  const token = useLoginStore(state => state.token) ?? "";
  const userId = useLoginStore(state => state.userInfo?.id) ?? "";
  if (loadFailed) return <Alert type="error" showIcon title="俱乐部加载失败" action={<Button onClick={reload}>重试</Button>} />;
  if (club === undefined) return <Spin aria-label="加载俱乐部" />;
  const canReadOrders = !!club?.permissions.includes("CLUB_ORDERS_READ");
  const canReadFinance = !!club?.permissions.includes("CLUB_FINANCE_READ");
  if (!canReadOrders && !canReadFinance) return <Empty description="当前账号没有订单或财务查看权限" />;

  const businessValue = params.get("business");
  const business = businessValue === "companionship" || businessValue === "daily_run" ? businessValue : undefined;
  if (business && !canReadOrders) return <Empty description="当前账号没有服务订单查看权限" />;
  if (!business && (!canReadOrders || params.has("metric") || params.has("q"))) {
    const requested = params.get("metric");
    const defaultMetric = canReadOrders ? "all" : "ready_to_close";
    const metric = requested && Object.hasOwn(metricLabels, requested) ? requested : defaultMetric;
    const search = new URLSearchParams(params);
    search.delete("business");
    search.delete("serviceOrder");
    if (!canReadOrders) search.delete("order");
    search.set("metric", metric);
    return <Navigate to={`/dashboard?${search}`} replace />;
  }

  function switchBusiness(value?: "daily_run" | "companionship") {
    const next = new URLSearchParams(params);
    if (value) next.set("business", value);
    else next.delete("business");
    next.delete("serviceOrder");
    setParams(next);
  }

  return <>
    <nav aria-label="业务类型" className="service-business-switch">
      <button aria-current={!business ? "page" : undefined} onClick={() => switchBusiness()}>送心</button>
      <button aria-current={business === "daily_run" ? "page" : undefined} onClick={() => switchBusiness("daily_run")}>代跑</button>
      <button aria-current={business === "companionship" ? "page" : undefined} onClick={() => switchBusiness("companionship")}>陪玩</button>
    </nav>
    {business ? <ServiceOrders key={`${userId}:${business}`} app="admin" userId={userId} token={token} business={business} orderId={params.get("serviceOrder")} onOpen={id => {
      const next = new URLSearchParams(params);
      if (id) next.set("serviceOrder", id);
      else next.delete("serviceOrder");
      setParams(next);
    }} /> : <OrderList key={`${userId}/${token}/${canReadFinance}`} canReadOrders={canReadOrders} canReadFinance={canReadFinance} />}
  </>;
}
