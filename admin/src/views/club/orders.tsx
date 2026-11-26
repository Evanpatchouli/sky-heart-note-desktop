import { Navigate, useOutletContext, useSearchParams } from "react-router";
import { Alert, Button, Empty, Spin } from "antd";
import { useLoginStore } from "@/auth/store";
import type { AdminClubContext } from "../home";
import { metricLabels } from "./dashboard-shared";
import OrderList from "./order-list";

function readServiceBusiness(value: string | null) {
  return value === "daily_run" || value === "companionship" ? value : undefined;
}

export default function Orders() {
  const { club, loadFailed, reload } = useOutletContext<AdminClubContext>();
  const [params] = useSearchParams();
  const token = useLoginStore(state => state.token) ?? "";
  const userId = useLoginStore(state => state.userInfo?.id) ?? "";
  if (loadFailed) return <Alert type="error" showIcon title="俱乐部加载失败" action={<Button onClick={reload}>重试</Button>} />;
  if (club === undefined) return <Spin aria-label="加载俱乐部" />;
  const canReadOrders = !!club?.permissions.includes("CLUB_ORDERS_READ");
  const canReadFinance = !!club?.permissions.includes("CLUB_FINANCE_READ");
  if (!canReadOrders && !canReadFinance) return <Empty description="当前账号没有订单或财务查看权限" />;

  const legacyBusiness = readServiceBusiness(params.get("business"));
  const business = readServiceBusiness(params.get("serviceBusiness")) ?? legacyBusiness;
  if (business && !canReadOrders) return <Empty description="当前账号没有服务订单查看权限" />;
  if (!business && (!canReadOrders || params.has("metric") || params.has("q"))) {
    const requested = params.get("metric");
    const defaultMetric = canReadOrders ? "all" : "ready_to_close";
    const metric = requested && Object.hasOwn(metricLabels, requested) ? requested : defaultMetric;
    const search = new URLSearchParams(params);
    search.delete("business");
    search.delete("businessType");
    search.delete("serviceBusiness");
    search.delete("serviceOrder");
    if (!canReadOrders) search.delete("order");
    search.set("metric", metric);
    return <Navigate to={`/dashboard?${search}`} replace />;
  }

  if (legacyBusiness) {
    const search = new URLSearchParams(params);
    if (!search.has("businessType")) search.set("businessType", legacyBusiness);
    for (const key of ["business", "metric", "q", "order"]) search.delete(key);
    if (search.get("serviceOrder")) search.set("serviceBusiness", legacyBusiness);
    return <Navigate to={{ search: search.toString() }} replace />;
  }

  return <OrderList key={`${userId}/${token}/${canReadFinance}`} canReadOrders={canReadOrders} canReadFinance={canReadFinance}
    serviceAccess={{ userId, token, business }} />;
}
