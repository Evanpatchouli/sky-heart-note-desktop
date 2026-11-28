import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Alert, Button, Drawer, Flex, Grid, Progress, Spin, Table, Typography, type TableColumnsType } from "antd";
import { dashboardOrderStatuses, settlementBusinessLabels, type DashboardMetric, type DashboardOrderDetail, type DashboardOrderList, type DashboardOrderRow, type DashboardOrderStatus, type DashboardSource, type OrderSupervisionList, type OrderSupervisionQuery, type OrderSupervisionRow, type ServiceBusinessType, type SettlementBusiness } from "@sky-club/common";
import { ListPagination } from "@sky-club/common/pagination";
import { ServiceOrders } from "@sky-club/common/service-orders";
import { getDashboardOrder, getDashboardOrders, getSupervisionOrders } from "@/api/club-dashboard.api";
import { metricLabels, orderActionDetails, orderMoney, orderPerson, orderProgress, orderStatus, progressPercent, received, sourceLabels } from "./dashboard-shared";
import OrderFacts from "./order-facts";
import { useListSearchParams, usePageCorrection } from "./list-search-params";
import OrderSupervisionFilters from "./order-supervision-filters";

const sourceOptions = Object.entries(sourceLabels).map(([value, label]) => ({ value: value as DashboardSource, label }));
const statusOptions = Object.entries(dashboardOrderStatuses).map(([value, label]) => ({ value: value as DashboardOrderStatus, label }));
const supervisionStatusOptions = statusOptions.map(option => option.value === "stopped" ? { ...option, label: "已停送 / 已停单" } : option);
const supervisionTextKeys = ["orderId", "recipientGameAccount", "customerName", "customerUserId", "dispatcherNickname", "dispatcherUserId"] as const;
const supervisionFilterKeys = [...supervisionTextKeys, "source", "status", "businessType"] as const;
type OrderRow = DashboardOrderRow | OrderSupervisionRow;

function businessOf(row: OrderRow): SettlementBusiness {
  return "businessType" in row ? row.businessType : "heart_delivery";
}

function rowStatus(row: OrderRow) {
  return orderStatus(row, row.status === "stopped" && businessOf(row) !== "heart_delivery" ? "已停单" : undefined);
}

function readSupervisionFilters(search: URLSearchParams): OrderSupervisionQuery {
  const source = search.get("source") ?? "";
  const status = search.get("status") ?? "";
  const businessType = search.get("businessType") ?? "";
  const filters: OrderSupervisionQuery = {
    businessType: Object.hasOwn(settlementBusinessLabels, businessType) ? businessType as SettlementBusiness : undefined,
    source: Object.hasOwn(sourceLabels, source) ? source as DashboardSource : undefined,
    status: Object.hasOwn(dashboardOrderStatuses, status) ? status as DashboardOrderStatus : undefined,
  };
  for (const key of supervisionTextKeys) filters[key] = search.get(key) || undefined;
  return filters;
}

export default function OrderList({ canReadOrders, canReadFinance, metric, serviceAccess }: {
  canReadOrders: boolean;
  canReadFinance: boolean;
  metric?: DashboardMetric;
  serviceAccess?: { userId: string; token: string; business?: ServiceBusinessType };
}) {
  const { params, page, pageSize, update, changePage } = useListSearchParams("page", "pageSize", "after");
  const location = useLocation();
  const navigate = useNavigate();
  const search = new URLSearchParams();
  for (const key of supervisionFilterKeys) {
    if (metric && key === "businessType") continue;
    const value = params.get(key)?.trim();
    if (value) search.set(key, value);
  }
  const filterKey = search.toString();
  const cursor = params.get("after");
  const cursorPattern = metric ? /^[\da-f]{24}$/i : /^[\da-f]{24}(?:\.(?:heart_delivery|daily_run|companionship))?$/i;
  const after = cursor && cursorPattern.test(cursor) ? cursor : undefined;
  const order = canReadOrders ? params.get("order") || undefined : undefined;
  const serviceOrder = canReadOrders && serviceAccess?.business ? params.get("serviceOrder") || undefined : undefined;
  const [result, setResult] = useState<{ key: string; data?: DashboardOrderList | OrderSupervisionList; error?: string }>();
  const [revision, setRevision] = useState(0);
  const { md } = Grid.useBreakpoint();
  const filters = readSupervisionFilters(search);
  const q = metric ? params.get("q")?.trim().slice(0, 120) || undefined : undefined;
  const queryKey = JSON.stringify([metric, q, filterKey, page, pageSize, after, revision]);
  const data = result?.key === queryKey ? result.data : undefined;
  const error = result?.key === queryKey ? result.error : undefined;
  const shownPage = data?.page ?? page;
  const refresh = () => setRevision(value => value + 1);
  useEffect(() => {
    let active = true;
    const { businessType, ...fields } = readSupervisionFilters(new URLSearchParams(filterKey));
    const query = { ...fields, page, pageSize, after };
    const request = metric
      ? getDashboardOrders({ ...query, metric, q })
      : getSupervisionOrders({ ...query, businessType });
    request.then(value => { if (active) setResult({ key: queryKey, data: value }); })
      .catch(reason => { if (active) setResult({ key: queryKey, error: reason?.message || "订单加载失败" }); });
    return () => { active = false; };
  }, [metric, q, filterKey, page, pageSize, after, queryKey]);
  usePageCorrection(page, pageSize, data?.total, changePage);
  function filter(values: Record<string, string | undefined>) {
    update({ ...values, page: undefined, after: undefined, order: undefined,
      ...(metric ? {} : { serviceBusiness: undefined, serviceOrder: undefined }) });
  }
  function filterSupervision(values: OrderSupervisionQuery, reset = false) {
    const next: Record<string, string | undefined> = {};
    for (const key of supervisionFilterKeys) {
      if (metric && key === "businessType") continue;
      next[key] = values[key]?.trim() || undefined;
    }
    if (reset && metric) next.q = undefined;
    filter(next);
  }
  function openDetail(row: OrderRow) {
    if (metric) {
      update({ order: row.orderId });
      return;
    }
    const next = new URLSearchParams(params);
    const business = businessOf(row);
    for (const key of ["order", "serviceBusiness", "serviceOrder"]) next.delete(key);
    if (business === "heart_delivery") next.set("order", row.orderId);
    else {
      next.set("serviceBusiness", business);
      next.set("serviceOrder", row.orderId);
    }
    void navigate({ search: next.toString() }, { state: { fromOrderSupervisionList: true } });
  }
  function closeDetail() {
    if (!metric && location.state?.fromOrderSupervisionList === true) {
      void navigate(-1);
      return;
    }
    update(metric ? { order: undefined } : { order: undefined, serviceBusiness: undefined, serviceOrder: undefined }, !metric);
  }
  const showActions = metric === "attention" || metric === "action_required";
  const actionColumn: TableColumnsType<OrderRow>[number] = {
    title: "操作", key: "operation", width: 100, fixed: md ? "right" : undefined,
    render: (_, row) => metric === "ready_to_close" ? <Link to={`/club/settlements?order=${encodeURIComponent(row.orderId)}`}>财务核对</Link>
      : <Button onClick={() => openDetail(row)} aria-label={`查看订单 ${row.orderId}`}>详情</Button>,
  };
  const columns: TableColumnsType<OrderRow> = md ? [
    { title: "订单", key: "order", width: 185, render: (_, row) => <OrderIdentity row={row} /> },
    ...(metric ? [] : [{ title: "业务板块", key: "business", width: 82, render: (_: unknown, row: OrderRow) => settlementBusinessLabels[businessOf(row)] }]),
    { title: "来源", key: "source", width: metric ? 112 : 92, render: (_, row) => sourceLabels[row.source] },
    { title: "老板", key: "customer", width: metric ? 150 : 127, render: (_, row) => orderPerson(row.customerName, row.customerUserId, "未登记") },
    { title: "派单人", key: "dispatcher", width: metric ? 155 : 127, render: (_, row) => orderPerson(row.dispatcherNickname, row.dispatcherUserId, "待分配") },
    { title: "当前状态", key: "status", width: metric ? 145 : 135, render: (_, row) => <Flex vertical align="start" gap={4}>
      {rowStatus(row)}
      {showActions && "actionLabel" in row ? orderActionDetails(row) : null}
    </Flex> },
    { title: "履约与到账", key: "progress", width: metric ? 215 : 180, render: (_, row) => <OrderListProgress row={row} /> },
    ...(canReadFinance ? [{ title: "累计实收", key: "finance", width: 108, render: (_: unknown, row: OrderRow) => orderMoney(row.receivedAmountCents) }] : []),
    actionColumn,
  ] : [
    { title: "订单", key: "order", render: (_, row) => <Flex vertical gap={4}>
      <OrderIdentity row={row} />
      <Flex wrap align="center" gap={4}>{rowStatus(row)}{metric ? null : `${settlementBusinessLabels[businessOf(row)]} · `}{sourceLabels[row.source]}</Flex>
      {showActions && "actionLabel" in row ? orderActionDetails(row) : null}
      <Typography.Text type="secondary">老板 {orderPerson(row.customerName, row.customerUserId, "未登记")}</Typography.Text>
      <Typography.Text type="secondary">派单人 {orderPerson(row.dispatcherNickname, row.dispatcherUserId, "待分配")}</Typography.Text>
      <OrderListProgress row={row} />
      {canReadFinance ? <Typography.Text>累计实收 {orderMoney(row.receivedAmountCents)}</Typography.Text> : null}
    </Flex> }, actionColumn,
  ];
  const tableWidth = columns.reduce((total, column) => total + ("width" in column && typeof column.width === "number" ? column.width : 0), 0);
  return <Flex vertical gap="middle">
    <Flex justify="space-between" align="center" wrap gap="small">
      <div>
        <Typography.Title level={4} style={{ margin: 0 }}>{metric ? "仪表盘明细" : "订单监管"}</Typography.Title>
        {metric ? <Typography.Text type="secondary">{metricLabels[metric]}</Typography.Text> : null}
      </div>
      <Link to="/dashboard">返回仪表盘</Link>
    </Flex>
    {q ? <Alert type="info" showIcon title={<Flex gap="small" wrap>
      <Typography.Text strong>旧版搜索</Typography.Text>
      <Typography.Text style={{ overflowWrap: "anywhere" }}>{q}</Typography.Text>
    </Flex>} action={<Button size="small" onClick={() => filter({ q: undefined })}>清除旧版搜索</Button>} /> : null}
    <OrderSupervisionFilters values={filters} sourceOptions={sourceOptions} statusOptions={metric ? statusOptions : supervisionStatusOptions} showBusiness={!metric}
      onApply={filterSupervision} onReset={() => filterSupervision({}, true)} onRefresh={refresh} refreshing={!data && !error} />
    {error ? <Alert type="error" showIcon title={error} action={<Button onClick={refresh}>重试</Button>} /> : !data ? <Spin aria-label="加载订单清单" /> : <>
      <Table<OrderRow> size="small" rowKey={metric ? "orderId" : row => `${businessOf(row)}:${row.orderId}`} columns={columns} dataSource={data.items} pagination={false}
        scroll={md ? { x: tableWidth } : undefined} locale={{ emptyText: "暂无符合条件的订单" }} />
      <ListPagination page={shownPage} pageSize={pageSize} total={data.total ?? 0} onChange={changePage} label="订单分页" />
    </>}
    <Drawer title="订单详情" open={!!(order || serviceOrder)} onClose={closeDetail} size={md ? 680 : "100%"} destroyOnHidden>
      {serviceOrder && serviceAccess?.business ? <ServiceOrders key={`${serviceAccess.business}:${serviceOrder}`} app="admin"
        userId={serviceAccess.userId} token={serviceAccess.token} business={serviceAccess.business} orderId={serviceOrder}
        onOpen={id => { if (!id) closeDetail(); }} onWrite={refresh} /> : order ? <OrderDetail key={order} id={order} /> : null}
    </Drawer>
  </Flex>;
}

function OrderIdentity({ row }: { row: OrderRow }) {
  return <Flex vertical style={{ overflowWrap: "anywhere" }}>
    <Typography.Text strong>{("title" in row && row.title) || row.recipientGameAccount || "未登记游戏账号"}</Typography.Text>
    {"title" in row && row.title && row.recipientGameAccount ? <Typography.Text type="secondary">{row.recipientGameAccount}</Typography.Text> : null}
    <Typography.Text type="secondary" style={{ fontSize: 12 }}>{row.orderId}</Typography.Text>
  </Flex>;
}

function OrderListProgress({ row }: { row: OrderRow }) {
  if ("units" in row) {
    const unit = row.businessType === "daily_run" ? "天" : "时段";
    const timing = row.scheduledStartAt ? `预约 ${new Date(row.scheduledStartAt).toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai", dateStyle: "medium", timeStyle: "short",
    })}（北京时间）` : row.startDate ? `${row.startDate} 起` : null;
    return <Flex vertical gap={2}>
      <Typography.Text>已验收 {row.acceptedUnits} / {row.units} {unit}</Typography.Text>
      <Progress percent={progressPercent(row.acceptedUnits, row.units)} showInfo={false} size="small" />
      {timing ? <Typography.Text type="secondary">{timing}</Typography.Text> : null}
    </Flex>;
  }
  const progress = orderProgress(row);
  return <Flex vertical gap={2}>
    <Typography.Text>{progress.label}</Typography.Text>
    {progress.percent === undefined ? null : <Progress percent={progress.percent} showInfo={false} size="small" />}
    {row.priceUnit === "gift_times" ? <Typography.Text type="secondary">到账 {received(row.knownReceivedHearts, row.unknownReceivedLines, row.knownReceivedLines)}{row.claimableGiftTimes ? ` · 可承接 ${row.claimableGiftTimes} 次` : ""}</Typography.Text>
      : row.unknownReceivedLines ? <Typography.Text type="secondary">{row.unknownReceivedLines} 条到账待确认</Typography.Text> : null}
  </Flex>;
}

function OrderDetail({ id }: { id: string }) {
  const [row, setRow] = useState<DashboardOrderDetail>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(true);
  useEffect(() => {
    let active = true;
    getDashboardOrder(id).then(value => { if (active) { setRow(value); setError(""); } })
      .catch(reason => { if (active) setError(reason?.message || "订单详情加载失败"); })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [id, revision]);
  function refresh() {
    setRefreshing(true);
    setError("");
    setRevision(value => value + 1);
  }
  return <Flex vertical gap="middle">
    {error ? <Alert type="error" showIcon title={error} action={<Button onClick={refresh}>重试</Button>} /> : !row ? <Spin aria-label="加载订单详情" /> : <>
      <OrderFacts row={row} onRefresh={refresh} refreshing={refreshing} />
      {row.finance?.hasSettlement ? <Link to={`/club/settlements?order=${encodeURIComponent(row.orderId)}`}>前往财务核对</Link> : null}
    </>}
  </Flex>;
}
