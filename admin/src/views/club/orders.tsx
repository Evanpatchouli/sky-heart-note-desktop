import { useEffect, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router";
import { Alert, Button, Drawer, Empty, Flex, Grid, Input, Progress, Select, Spin, Table, Typography, type TableColumnsType } from "antd";
import { dashboardOrderStatuses, type DashboardMetric, type DashboardOrderDetail, type DashboardOrderList, type DashboardOrderRow, type DashboardOrderStatus, type DashboardSource } from "@sky-club/common";
import { getDashboardOrder, getDashboardOrders } from "@/api/club-dashboard.api";
import type { AdminClubContext } from "../home";
import { metricLabels, orderMoney, orderPerson, orderProgress, orderStatus, received, sourceLabels } from "./dashboard-shared";
import OrderFacts from "./order-facts";
import { ServiceOrders } from "@sky-club/common/service-orders";
import { useLoginStore } from "@/auth/store";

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
  const business = params.get("business") === "companionship" ? "companionship" : params.get("business") === "daily_run" ? "daily_run" : undefined;
  function switchBusiness(value?: "daily_run" | "companionship") {
    const next = new URLSearchParams(params); if (value) next.set("business", value); else next.delete("business"); next.delete("serviceOrder"); setParams(next);
  }
  return <><nav aria-label="业务类型" className="service-business-switch"><button aria-current={!business ? "page" : undefined} onClick={() => switchBusiness()}>送心</button>{canReadOrders ? <><button aria-current={business === "daily_run" ? "page" : undefined} onClick={() => switchBusiness("daily_run")}>代跑</button><button aria-current={business === "companionship" ? "page" : undefined} onClick={() => switchBusiness("companionship")}>陪玩</button></> : null}</nav>
    {business && !canReadOrders ? <Empty description="当前账号没有服务订单查看权限" /> : business ? <ServiceOrders key={`${userId}:${business}`} app="admin" userId={userId} token={token} business={business} orderId={params.get("serviceOrder")} onOpen={id => {
      const next = new URLSearchParams(params); if (id) next.set("serviceOrder", id); else next.delete("serviceOrder"); setParams(next);
    }} /> : <OrderList key={`${userId}/${token}/${canReadOrders}/${canReadFinance}`} canReadOrders={canReadOrders} canReadFinance={canReadFinance} />}</>;
}

function OrderList({ canReadOrders, canReadFinance }: { canReadOrders: boolean; canReadFinance: boolean }) {
  const [params, setParams] = useSearchParams();
  const metricValue = params.get("metric") ?? "all";
  const metric = !canReadOrders ? "ready_to_close" : Object.hasOwn(metricLabels, metricValue) && (metricValue !== "ready_to_close" || canReadFinance) ? metricValue as DashboardMetric : "all";
  const sourceValue = params.get("source") ?? "";
  const source = Object.hasOwn(sourceLabels, sourceValue) ? sourceValue as DashboardSource : undefined;
  const statusValue = params.get("status") ?? "";
  const status = Object.hasOwn(dashboardOrderStatuses, statusValue) ? statusValue as DashboardOrderStatus : undefined;
  const q = params.get("q")?.trim() || undefined;
  const after = params.get("after") || undefined;
  const order = canReadOrders ? params.get("order") || undefined : undefined;
  const [result, setResult] = useState<{ key: string; data?: DashboardOrderList; error?: string }>();
  const [revision, setRevision] = useState(0);
  const [pageHistory, setPageHistory] = useState<Record<string, { after: string | undefined; page: number | undefined }>>({});
  const { md } = Grid.useBreakpoint();
  const filterKey = JSON.stringify([metric, source, status, q]);
  const queryKey = JSON.stringify([filterKey, after, revision]);
  const data = result?.key === queryKey ? result.data : undefined;
  const error = result?.key === queryKey ? result.error : undefined;
  useEffect(() => {
    let active = true;
    getDashboardOrders({ metric, source, status, q, after }).then(value => { if (active) setResult({ key: queryKey, data: value }); })
      .catch(reason => { if (active) setResult({ key: queryKey, error: reason?.message || "订单加载失败" }); });
    return () => { active = false; };
  }, [metric, source, status, q, after, queryKey]);
  function update(values: Record<string, string | undefined>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value); else next.delete(key);
    }
    setParams(next);
  }
  function filter(values: Record<string, string | undefined>) {
    update({ ...values, after: undefined, order: undefined });
  }
  const previous = after ? pageHistory[`${filterKey}/${after}`] : undefined;
  const page = !after ? 1 : previous?.page === undefined ? undefined : previous.page + 1;
  function nextPage() {
    if (!data?.nextCursor) return;
    setPageHistory(history => ({ ...history, [`${filterKey}/${data.nextCursor}`]: { after, page } }));
    update({ after: data.nextCursor });
  }
  const actionColumn: TableColumnsType<DashboardOrderRow>[number] = {
    title: "操作", key: "operation", width: 100, fixed: md ? "right" : undefined,
    render: (_, row) => metric === "ready_to_close" ? <Link to={`/club/settlements?order=${encodeURIComponent(row.orderId)}`}>财务核对</Link>
      : <Button onClick={() => update({ order: row.orderId })} aria-label={`查看订单 ${row.orderId}`}>详情</Button>,
  };
  const columns: TableColumnsType<DashboardOrderRow> = md ? [
    { title: "订单", key: "order", width: 185, render: (_, row) => <OrderIdentity row={row} /> },
    { title: "来源", key: "source", width: 112, render: (_, row) => sourceLabels[row.source] },
    { title: "老板", key: "customer", width: 150, render: (_, row) => orderPerson(row.customerName, row.customerUserId, "未登记") },
    { title: "派单人", key: "dispatcher", width: 155, render: (_, row) => orderPerson(row.dispatcherNickname, row.dispatcherUserId, "待分配") },
    { title: "当前状态", key: "status", width: 145, render: (_, row) => orderStatus(row) },
    { title: "履约与到账", key: "progress", width: 215, render: (_, row) => <OrderListProgress row={row} /> },
    ...(canReadFinance ? [{ title: "累计实收", key: "finance", width: 108, render: (_: unknown, row: DashboardOrderRow) => orderMoney(row.receivedAmountCents) }] : []),
    actionColumn,
  ] : [
    { title: "订单", key: "order", render: (_, row) => <Flex vertical gap={4}>
      <OrderIdentity row={row} />
      <Flex wrap align="center" gap={4}>{orderStatus(row)}{sourceLabels[row.source]}</Flex>
      <Typography.Text type="secondary">老板 {orderPerson(row.customerName, row.customerUserId, "未登记")}</Typography.Text>
      <Typography.Text type="secondary">派单人 {orderPerson(row.dispatcherNickname, row.dispatcherUserId, "待分配")}</Typography.Text>
      <OrderListProgress row={row} />
      {canReadFinance ? <Typography.Text>累计实收 {orderMoney(row.receivedAmountCents)}</Typography.Text> : null}
    </Flex> }, actionColumn,
  ];
  return <Flex vertical gap="middle">
    <Flex justify="space-between" align="center" wrap gap="small"><Typography.Title level={4} style={{ margin: 0 }}>订单监管</Typography.Title><Flex gap="small"><Link to="/dashboard">返回仪表盘</Link><Button onClick={() => setRevision(value => value + 1)}>刷新清单</Button></Flex></Flex>
    <Flex wrap gap="small">
      <Input.Search key={`${q}/${revision}`} aria-label="搜索订单" placeholder="订单号、老板、游戏号、派单昵称或 ID" defaultValue={q} maxLength={120} allowClear
        enterButton={<Button type="primary" aria-label="提交订单搜索">搜索</Button>} style={{ width: md ? 340 : "100%" }} onSearch={value => filter({ q: value.trim() || undefined })} />
      <Select aria-label="订单待办和统计口径" value={metric} disabled={!canReadOrders} style={{ minWidth: 160 }} options={Object.entries(metricLabels).filter(([value]) => value !== "ready_to_close" || canReadFinance).map(([value, label]) => ({ value, label }))}
        onChange={value => filter({ metric: value === "all" ? undefined : value })} />
      <Select aria-label="订单来源" value={source ?? "all"} style={{ minWidth: 150 }} options={[{ value: "all", label: "全部来源" }, ...Object.entries(sourceLabels).map(([value, label]) => ({ value, label }))]}
        onChange={value => filter({ source: value === "all" ? undefined : value })} />
      <Select aria-label="订单当前状态" value={status ?? "all"} style={{ minWidth: 150 }} options={[{ value: "all", label: "全部状态" }, ...Object.entries(dashboardOrderStatuses).map(([value, label]) => ({ value, label }))]}
        onChange={value => filter({ status: value === "all" ? undefined : value })} />
      <Button onClick={() => { filter({ q: undefined, metric: undefined, source: undefined, status: undefined }); setRevision(value => value + 1); }}>重置</Button>
    </Flex>
    {error ? <Alert type="error" showIcon title={error} action={<Button onClick={() => setRevision(value => value + 1)}>重试</Button>} /> : !data ? <Spin aria-label="加载订单清单" /> : <>
      <Table<DashboardOrderRow> size="small" rowKey="orderId" columns={columns} dataSource={data.items} pagination={false}
        scroll={md ? { x: canReadFinance ? 1178 : 1070 } : undefined} locale={{ emptyText: "暂无符合条件的订单" }} />
      {after || data.nextCursor ? <Flex gap="small" wrap align="center">
        {page ? <Typography.Text type="secondary">第 {page} 页</Typography.Text> : null}
        <Button disabled={!after} onClick={() => update({ after: undefined })}>首页</Button>
        <Button disabled={!previous} onClick={() => update({ after: previous?.after })}>上一页</Button>
        <Button disabled={!data.nextCursor} onClick={nextPage}>下一页</Button>
      </Flex> : null}
    </>}
    <Drawer title="订单详情" open={!!order} onClose={() => update({ order: undefined })} size={md ? 680 : "100%"} destroyOnHidden>
      {order ? <OrderDetail key={order} id={order} /> : null}
    </Drawer>
  </Flex>;
}

function OrderIdentity({ row }: { row: DashboardOrderRow }) {
  return <Flex vertical style={{ overflowWrap: "anywhere" }}>
    <Typography.Text strong>{row.recipientGameAccount}</Typography.Text>
    <Typography.Text type="secondary" style={{ fontSize: 12 }}>{row.orderId}</Typography.Text>
  </Flex>;
}

function OrderListProgress({ row }: { row: DashboardOrderRow }) {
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
  useEffect(() => {
    let active = true;
    getDashboardOrder(id).then(value => { if (active) { setRow(value); setError(""); } })
      .catch(reason => { if (active) setError(reason?.message || "订单详情加载失败"); });
    return () => { active = false; };
  }, [id, revision]);
  return <Flex vertical gap="middle">
    <Button style={{ alignSelf: "flex-start" }} onClick={() => setRevision(value => value + 1)}>刷新详情</Button>
    {error ? <Alert type="error" showIcon title={error} /> : !row ? <Spin aria-label="加载订单详情" /> : <>
      <OrderFacts row={row} />
      {row.finance?.hasSettlement ? <Link to={`/club/settlements?order=${encodeURIComponent(row.orderId)}`}>前往财务核对</Link> : null}
    </>}
  </Flex>;
}
