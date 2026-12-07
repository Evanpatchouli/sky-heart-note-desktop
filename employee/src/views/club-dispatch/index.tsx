import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeftOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Collapse, Drawer, Empty, Flex, Form, Input, Spin, Tag, Typography } from "antd";
import dayjs from "dayjs";
import { Link, useLocation, useSearchParams } from "react-router";
import { RequestError, useAuthSession } from "@sky-club/common/web-auth";
import { parsePage, parsePageSize } from "@sky-club/common/pagination";
import {
  commissionBasisLabel, commissionUnit, deliveryPeriodPreferenceLabel, formatCentsAsYuan, parseYuanAsCents, paymentStatusLabel, quoteHeartCounts,
  type CommissionReview, type CommissionRule, type CustomerQuote, type DeliveryPeriodPreference, type DispatchPricing, type OrderPricing,
  type OrderReceipt, type PaymentStatus, type PendingQuoteActivity,
} from "@sky-club/common";
import type { EmployeeClub } from "../club-operations";
import { employeeRequest } from "#/service/request";
import PersonalSettlementCard from "../club-assignments/personal-settlement";
import GiftSettlementCard from "../club-assignments/gift-settlement";
import OrderAdjustments from "../club-financial/order-adjustments";
import { OrderFulfillment } from "./fulfillment";
import NewDirectDraft from "./new-direct-draft";
import CustomerActivation from "./customer-activation";
import GiftDispatchPricing from "./gift-dispatch-pricing";
import { GiftSupervisionCard } from "./gift-supervision";
import PendingAssignment from "./pending-assignment";
import MemberInvitation from "./member-invitation";
import { ClientOrderNoticeList, useClientOrderNotices } from "#/components/Header/ClientOrderNotices";
import { useDispatchNotificationTarget } from "./dispatch-notification-target";
import PublishDispatch, { AllocationResult, type DispatchAllocation } from "./publish-dispatch";

import { useWorkspaceScroll } from "../workspace-scroll";
import { useDesktopClaimBoard } from "../claim-board/use-desktop-board";
import { useMemberPageDescription } from "../member-page-description";
import { DispatchWorkspace, dispatchSources, dispatchStages, type WorkspaceFilters, type WorkspaceResult } from "./workspace";

const orderIdPattern = /^[a-f0-9]{24}$/i;
const dispatchQueueId = "dispatch-order-queue";

export type Order = {
  id: string;
  source: keyof typeof dispatchSources;
  dispatchStatus: keyof typeof statuses;
  title?: string;
  recipientGameAccount: string;
  customerUserId?: string | null;
  customerLinkStatus?: "verified" | "pending_verification";
  customerActivationAvailable?: boolean;
  fulfillmentHearts?: number;
  deliveryPeriodPreference?: DeliveryPeriodPreference;
  doubleGiftTimes?: number;
  stoppedAt?: string;
  giftPriceAdjustmentState?: "awaiting_decision" | "awaiting_supplement" | "continuing" | "stopped" | "needs_requote" | "superseded";
  priceAdjustmentState?: string;
  hasPriceReview?: boolean;
} & (
  | { requestedHearts: number; requestedGiftTimes?: never; estimatedReceivedHearts?: never }
  | { requestedHearts?: never; requestedGiftTimes: number; estimatedReceivedHearts?: number }
);
type HistoricalOrder = Extract<Order, { requestedHearts: number }>;
type Preparation = {
  rule: CommissionRule | null;
  pricing: OrderPricing | null;
  dispatchPricing: DispatchPricing | null;
  dispatchStatus: Order["dispatchStatus"];
  quote: CustomerQuote | null;
  pendingActivity?: PendingQuoteActivity;
  receipt: OrderReceipt | null;
  paymentStatus: PaymentStatus;
  commissionReview: CommissionReview | null;
  allocation?: DispatchAllocation;
};
type ReceiptResult = { receipt: OrderReceipt; paymentStatus: PaymentStatus };
const statuses = { draft: "直接派单草稿", pending_assignment: "待分配", pending: "待派发", published: "已派发", cancelled: "已取消" };
const periods = { normal: "普通期", double: "双倍期" };

function requestError(err: unknown) {
  return err instanceof RequestError ? err.message : "请求失败，请检查网络连接后重试";
}

export default function ClubDispatch() {
  const notification = useDispatchNotificationTarget();
  const clientOrders = useClientOrderNotices(true);
  const desktop = useDesktopClaimBoard();
  const { id, token } = useAuthSession();
  const [params] = useSearchParams();
  const workspaceParams = new URLSearchParams(params);
  workspaceParams.delete("detailThrough");
  workspaceParams.delete("notificationId");
  if (desktop) workspaceParams.delete("orderId");
  const context = JSON.stringify([id, "dispatch", workspaceParams.toString()]);
  const [readyContext, setReadyContext] = useState<string>();
  const scroll = useWorkspaceScroll(context, readyContext === context);
  const [club, setClub] = useState<EmployeeClub | null>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useMemberPageDescription(club?.name);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    employeeRequest<EmployeeClub | null>("club", "GET", undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setClub(data);
    }).catch(err => {
      if (!controller.signal.aborted) setError(requestError(err));
    });
    return () => controller.abort();
  }, [attempt, token]);

  return (
    <main className="club-claim-page" {...scroll}>
      <Flex vertical gap="middle">
        {notification.error ? <Alert type="error" showIcon title={notification.error}
          action={<Button onClick={notification.retry}>重试</Button>} /> : null}
        {error ? <Alert type="error" showIcon title={error} action={<Button onClick={() => setAttempt(value => value + 1)}>重试</Button>} />
          : club === undefined ? <Spin aria-label="加载俱乐部" />
          : club ? notification.loading ? <Spin aria-label="定位客户端订单" />
            : <ClubOrders key={id} canAssign={club.canAssignPendingOrders} onReady={() => setReadyContext(context)} tools={<Flex vertical gap="small">
            <Flex align="center" wrap gap="middle">
              <Typography.Text strong>{club.name}</Typography.Text>
              <Typography.Text copyable={{ text: club.orderUrl, tooltips: ["复制客户端下单链接", "已复制"] }}>
                <Typography.Link href={club.orderUrl} target="_blank" rel="noopener noreferrer">客户端下单链接</Typography.Link>
              </Typography.Text>
            </Flex>
            <MemberInvitation />
            <details>
              <summary>待接待客户端订单（最近 20 条）</summary>
              <Link to={{ pathname: "/club/dispatch", search: "?filter=pending&source=client_order&page=1", hash: `#${dispatchQueueId}` }}>
                查看全部待接待订单
              </Link>
              <ClientOrderNoticeList {...clientOrders} />
            </details>
            </Flex>} /> : <Empty description="当前账号尚无有效团员身份" />}
      </Flex>
    </main>
  );
}

function ClubOrders({ canAssign, onReady, tools }: { canAssign?: boolean; onReady: () => void; tools: ReactNode }) {
  const desktop = useDesktopClaimBoard();
  const [params, setParams] = useSearchParams();
  const { hash, key: locationKey } = useLocation();
  const selectedId = params.get("orderId");
  const orderId = selectedId && orderIdPattern.test(selectedId) ? selectedId : undefined;
  const rawStage = params.get("stage");
  const rawSource = params.get("source");
  const rawFilter = params.get("filter");
  const through = params.get("through") || undefined;
  const detailThrough = params.get("detailThrough") ?? through;
  const filters: WorkspaceFilters = {
    search: params.get("q") || undefined,
    source: rawSource === "direct_dispatch" || rawSource === "client_order" ? rawSource : undefined,
    stage: rawStage && Object.hasOwn(dispatchStages, rawStage) ? rawStage as WorkspaceFilters["stage"] : undefined,
    filter: rawFilter === "pending" || rawFilter === "change" ? rawFilter : undefined,
    through,
  };
  const requestedView = params.get("view");
  const view = requestedView === "board" || requestedView === "list" ? requestedView :
    desktop && !filters.stage && !filters.filter && !params.has("after") ? "board" : "list";
  const pageSize = parsePageSize(params.get("pageSize"));
  const [attempt, setAttempt] = useState(0);
  const [creating, setCreating] = useState(false);
  const dispatchQueue = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ key: string; data?: WorkspaceResult; error?: string }>();
  const query = new URLSearchParams({ view, page: String(parsePage(params.get("page"))), pageSize: String(pageSize) });
  if (view === "board") {
    query.set("exceptionPage", String(parsePage(params.get("exceptionPage"))));
    query.set("closedPage", String(parsePage(params.get("closedPage"))));
  } else {
    if (filters.stage) query.set("stage", filters.stage);
    const after = params.get("after");
    if (after && orderIdPattern.test(after)) query.set("after", after);
  }
  if (filters.search) query.set("search", filters.search);
  if (filters.source) query.set("source", filters.source);
  if (filters.through) query.set("through", filters.through);
  if (filters.filter) query.set("dispatchFilter", filters.filter);
  const queryKey = query.toString();
  const showWorkspace = desktop || !orderId;
  const result = loaded?.key === queryKey ? loaded : undefined;

  useEffect(() => {
    if (!showWorkspace) return;
    const controller = new AbortController();
    employeeRequest<WorkspaceResult>("club/orders/dispatch-workspace?" + queryKey, "GET", undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setLoaded({ key: queryKey, data });
    }).catch(error => {
      if (!controller.signal.aborted) setLoaded({ key: queryKey, error: requestError(error) });
    });
    return () => controller.abort();
  }, [queryKey, attempt, showWorkspace]);

  useEffect(() => {
    if (!showWorkspace || !result) return;
    onReady();
  }, [onReady, result, showWorkspace]);

  useEffect(() => {
    if (!showWorkspace || !result || hash !== "#" + dispatchQueueId) return;
    const frame = requestAnimationFrame(() => {
      dispatchQueue.current?.focus({ preventScroll: true });
      dispatchQueue.current?.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [hash, locationKey, result, showWorkspace]);

  function setContext(changes: Record<string, string | undefined>, replace = false) {
    setParams(previous => {
      const next = new URLSearchParams(previous);
      for (const [name, value] of Object.entries(changes)) {
        if (value === undefined) next.delete(name);
        else next.set(name, value);
      }
      return next;
    }, { replace, preventScrollReset: true });
  }

  function refreshWorkspace() {
    setLoaded(undefined);
    setAttempt(value => value + 1);
  }

  function closeOrder() {
    setContext({ orderId: undefined, detailThrough: undefined }, true);
  }

  function openOrder(id: string, date = "") {
    setContext({ orderId: id, detailThrough: date });
  }

  function applyFilters(next: WorkspaceFilters) {
    setContext({ q: next.search?.trim() || undefined, stage: next.stage, source: next.source, through: next.through || undefined,
      filter: next.filter, after: undefined, page: undefined, exceptionPage: undefined, closedPage: undefined });
    refreshWorkspace();
  }

  function showPending() {
    setContext({ view: "list", stage: "pending", filter: undefined, after: undefined, page: undefined, exceptionPage: undefined, closedPage: undefined });
  }

  const detail = orderId ? <DispatchOrderDetail key={orderId} orderId={orderId} through={detailThrough || undefined}
    onShowCurrent={() => setContext({ detailThrough: "" }, true)} onChanged={() => setAttempt(value => value + 1)}
    onReady={onReady} /> : null;

  if (!showWorkspace) return <Flex vertical gap="middle" className="dispatch-order-detail-page">
    <Button icon={<ArrowLeftOutlined />} onClick={closeOrder}>返回派单</Button>
    {detail}
  </Flex>;

  return <>
    <div id={dispatchQueueId} ref={dispatchQueue} tabIndex={-1}>
      <DispatchWorkspace view={view} filters={filters} result={result?.data} error={result?.error} pageSize={pageSize}
        onView={next => setContext({ view: next, stage: undefined, filter: undefined, after: undefined, page: undefined,
          exceptionPage: undefined, closedPage: undefined })}
        onFilters={applyFilters} onReload={refreshWorkspace} onCreate={() => setCreating(true)} onPending={showPending}
        onPage={(page, size, column) => setContext(column === "exception" ? { exceptionPage: String(page) }
          : column === "closed" ? { closedPage: String(page) }
            : { after: undefined, page: String(page), pageSize: String(size) })}
        onOpen={order => openOrder(order.id, order.exception === "履约异常" ? result?.data?.through : undefined)} />
    </div>
    <Collapse size="small" items={[
      ...(canAssign ? [{ key: "assignment", label: "待分配订单", children: <PendingAssignment onAssigned={id => {
        openOrder(id);
        refreshWorkspace();
      }} /> }] : []),
      { key: "tools", label: "接待与邀请", children: tools },
    ]} />
    {desktop ? <Drawer open={!!detail} onClose={closeOrder} title="派单详情" size="large" placement="right">
      {detail}
    </Drawer> : null}
    {creating ? <NewDirectDraft onClose={() => setCreating(false)} onCreated={id => {
      setCreating(false);
      openOrder(id);
      refreshWorkspace();
    }} /> : null}
  </>;
}

function DispatchOrderDetail({ orderId, through, onShowCurrent, onChanged, onReady }: {
  orderId: string;
  through?: string;
  onShowCurrent: () => void;
  onChanged: () => void;
  onReady: () => void;
}) {
  const { id: dispatcherId } = useAuthSession();
  const route = "club/orders/" + orderId;
  const [order, setOrder] = useState<Order>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [fulfillmentRevision, setFulfillmentRevision] = useState(0);
  const [settlementClosed, setSettlementClosed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    employeeRequest<Order & { dispatcherUserId: string | null }>(route, "GET", undefined, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      if (value.dispatcherUserId === dispatcherId) setOrder(value);
      else setError("这笔订单不在你的派单范围内");
    }).catch(error => {
      if (!controller.signal.aborted) setError(requestError(error));
    });
    return () => controller.abort();
  }, [route, attempt, dispatcherId]);

  useEffect(() => {
    if (order || error) onReady();
  }, [error, order, onReady]);

  function refreshFulfillment() {
    setFulfillmentRevision(value => value + 1);
    onChanged();
  }

  if (error) return <Alert type="error" showIcon title={error} action={<Button onClick={() => {
    setError("");
    setAttempt(value => value + 1);
  }}>重试</Button>} />;
  if (!order) return <Spin aria-label="加载派单详情" />;

  const published = order.dispatchStatus === "published";
  return <Flex vertical gap="middle" className="dispatch-detail-content">
    <div>
      <Typography.Title level={4} style={{ margin: 0 }}>{order.title || order.recipientGameAccount}</Typography.Title>
      <Typography.Text className="club-order-number" type="secondary">订单号 {order.id}</Typography.Text>
    </div>
    {order.source === "direct_dispatch" && order.customerLinkStatus ? <Typography.Text>
      {order.customerLinkStatus === "verified" ? "老板 · " + order.customerUserId : "老板归属待核"}
    </Typography.Text> : null}
    {order.customerActivationAvailable ? <CustomerActivation route={route} /> : null}
    {order.requestedGiftTimes !== undefined ? <>
      {published ? <>
        <GiftSupervisionCard route={route} through={through} orderLabel={"接收号 " + order.recipientGameAccount + " · 订单 " + order.id.slice(-6)}
          revision={fulfillmentRevision} onRefresh={refreshFulfillment} onShowCurrent={onShowCurrent} />
        <GiftSettlementCard route={route} revision={fulfillmentRevision} role="dispatcher" showTerminationEvidence={false}
          onClosed={() => { setSettlementClosed(true); refreshFulfillment(); }} />
        <OrderAdjustments orderRoute={route} onChanged={refreshFulfillment} settlementClosed={settlementClosed} />
      </> : null}
      <GiftDispatchPricing route={route} order={order} onFulfillmentChanged={refreshFulfillment}
        fulfillmentRevision={fulfillmentRevision} settlementClosed={settlementClosed}
        onPublished={() => { setOrder({ ...order, dispatchStatus: "published" }); refreshFulfillment(); }} />
    </> : <>
      <OrderFulfillment route={route} order={order} through={through} revision={fulfillmentRevision} onRefresh={refreshFulfillment} onShowCurrent={onShowCurrent} />
      {published ? <PersonalSettlementCard route={route} revision={fulfillmentRevision} role="dispatcher" /> : null}
      <OrderPricingForm route={route} order={order} onPublished={fulfillmentHearts => {
        setOrder({ ...order, fulfillmentHearts, dispatchStatus: "published" });
        refreshFulfillment();
      }} />
    </>}
  </Flex>;
}

function OrderPricingForm({ route, order, onPublished }: { route: string; order: HistoricalOrder; onPublished: (fulfillmentHearts: number) => void }) {
  const [preparation, setPreparation] = useState<Preparation>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [publishing, setPublishing] = useState(false);
  const rule = preparation?.rule;
  const pricing = preparation?.pricing;
  const receipt = preparation?.receipt;
  const quote = preparation?.quote;
  const fulfillmentHearts = (quote && quoteHeartCounts(quote.segments)?.fulfillmentHearts) ?? order.fulfillmentHearts ?? order.requestedHearts;
  const effectiveCommission = preparation?.commissionReview ?? pricing;
  const canPublish = preparation?.paymentStatus === "paid_in_full" && !!effectiveCommission &&
    !!rule && effectiveCommission.basis === rule.basis;

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    employeeRequest<Preparation>(`${route}/pricing`, "GET", undefined, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setPreparation(data);
    }).catch(err => {
      if (!controller.signal.aborted) setError(requestError(err));
    });
    return () => controller.abort();
  }, [route, attempt]);

  function reload() {
    setPreparation(undefined);
    setAttempt(value => value + 1);
  }

  return <Card title="订单报价" extra={<Tag>{preparation?.allocation?.stoppedAt || order.stoppedAt ? "已停送" : statuses[preparation?.dispatchStatus ?? order.dispatchStatus]}</Tag>}>
    <Typography.Paragraph className="club-order-number">订单号 {order.id}</Typography.Paragraph>
    <Typography.Paragraph>{dispatchSources[order.source]} · {order.recipientGameAccount} · 原订购 {order.requestedHearts} 颗</Typography.Paragraph>
    {order.deliveryPeriodPreference ? <Typography.Paragraph>
      客户期望时段 · {deliveryPeriodPreferenceLabel[order.deliveryPeriodPreference]}
    </Typography.Paragraph> : null}
    {error ? <Alert type="error" showIcon title={error} action={<Button onClick={reload}>重试</Button>} /> : null}
    {!preparation && !error ? <Spin aria-label="加载订单报价" /> : null}
    {preparation?.dispatchStatus === "published" ? <PublishedPricing pricing={preparation.dispatchPricing} showSegments={!quote} /> : null}
    {preparation?.allocation ? <AllocationResult allocation={preparation.allocation} onReload={() => setAttempt(value => value + 1)} /> : null}
    {preparation && preparation.dispatchStatus !== "published" && !rule ? <Alert type="warning" showIcon title="俱乐部尚未配置抽成规则"
      action={<Button onClick={reload}>重新加载</Button>} /> : null}
    {preparation && preparation.dispatchStatus !== "published" && !pricing ? <Alert type="info" showIcon title="历史订购数量按原单位保留" /> : null}
    {pricing ? <Typography.Paragraph>
      原派抽 ¥{formatCentsAsYuan(pricing.dispatchFeeCents)}/{commissionUnit(pricing.basis)}
    </Typography.Paragraph> : null}
    {pricing && !quote ? <ul>{pricing.segments.map((segment, index) => <li key={index}>{periods[segment.period]} · {segment.hearts} 颗 · ¥{formatCentsAsYuan(segment.unitPriceCents)}/颗</li>)}</ul> : null}
    {quote ? <QuoteDetails quote={quote} /> : null}
    {preparation?.pendingActivity ? <Alert type="warning" showIcon title="买赠与折扣叠加规则待核对"
      description={`拟议折后爱心款 ¥${formatCentsAsYuan(preparation.pendingActivity.proposedDiscountedHeartsAmountCents)}。确认活动规则后才可登记实收和派发。`}
      style={{ marginTop: 16 }} /> : null}
    {quote?.totalAmountCents === 0 && !receipt ? <Alert type="info" showIcon title="免单确认与派发流程待确认" style={{ marginTop: 16 }} /> : null}
    {preparation && quote && quote.totalAmountCents > 0 && !receipt && preparation.dispatchStatus !== "published" ? <ReceiptForm key={quote.revision}
      quote={quote} route={`${route}/receipts`}
      onRecorded={result => setPreparation(current => current && { ...current, ...result })} onReload={reload} /> : null}
    {receipt && preparation ? <>
      <Alert type={preparation.paymentStatus === "paid_in_full" ? "success" : "warning"} showIcon
        title={paymentStatusLabel[preparation.paymentStatus]} style={{ marginTop: 16 }}
        description={<>
          <div>实收金额 ¥{formatCentsAsYuan(receipt.receivedAmountCents)} · 收款时间 {dayjs(receipt.receivedAt).format("YYYY-MM-DD HH:mm")}</div>
          <div>收款人 {receipt.receivedByUserId} · 经办人 {receipt.recordedByUserId} · 登记时间 {dayjs(receipt.recordedAt).format("YYYY-MM-DD HH:mm")}</div>
          <div style={{ overflowWrap: "anywhere" }}>登记编号 {receipt.requestId}</div>
        </>} />
      {preparation.dispatchStatus !== "published" ? <section aria-label="正式派发" style={{ marginTop: 16 }}>
        <Button type="primary" disabled={!canPublish} onClick={() => setPublishing(true)}>正式派发</Button>
        {preparation.paymentStatus !== "paid_in_full" ? <Typography.Paragraph style={{ marginTop: 8 }}>
          请先核对实收差额。
        </Typography.Paragraph> : null}
      </section> : null}
    </> : null}
    {publishing && canPublish && rule && quote && receipt && effectiveCommission ? <PublishDispatch route={route} fulfillmentHearts={fulfillmentHearts}
      summary={`${dispatchSources[order.source]} · ${order.recipientGameAccount} · 交付 ${fulfillmentHearts} 颗`}
      receivedAmountCents={receipt.receivedAmountCents} quoteAmountCents={quote.totalAmountCents} pricingRevision={quote.revision}
      ruleVersion={rule.version} commissionReviewRevision={preparation?.commissionReview?.revision ?? 0}
      basis={rule.basis} dispatchFeeCents={effectiveCommission.dispatchFeeCents} clubFeeCents={rule.clubFeeCents}
      onClose={() => setPublishing(false)} onReload={() => { setPublishing(false); reload(); }}
      onPublished={(result, recipients) => {
        setPublishing(false);
        onPublished(fulfillmentHearts);
        const names = new Map(recipients.map(recipient => [recipient.userId, recipient.nickname]));
        setPreparation(previous => previous && {
          ...previous,
          pricing: null,
          rule: null,
          dispatchStatus: "published",
          dispatchPricing: result.dispatchPricing,
          allocation: {
            publicHearts: result.allocation.publicHearts,
            publicRemainingHearts: result.allocation.publicHearts,
            directedPendingHearts: fulfillmentHearts - result.allocation.publicHearts,
            claimedHearts: 0,
            directed: result.allocation.directed.map(share => ({
              ...share, nickname: names.get(share.userId) ?? null, accepted: false,
            })),
            shares: [],
          },
        });
        setAttempt(value => value + 1);
      }} /> : null}
  </Card>;
}

function QuoteDetails({ quote }: { quote: CustomerQuote }) {
  const counts = quoteHeartCounts(quote.segments);
  const original = quote.originalHeartsAmountCents;
  return <section aria-label="客户报价" style={{ marginTop: 16 }}>
    <Typography.Title level={5}>客户报价 V{quote.revision}</Typography.Title>
    <ul>{quote.segments.map((segment, index) => <li key={index}>{periods[segment.period]} · 付费 {segment.hearts} 颗 × ¥{formatCentsAsYuan(segment.unitPriceCents)}/颗 = ¥{formatCentsAsYuan(segment.hearts * segment.unitPriceCents)}{segment.giftHearts ? ` · 赠心 ${segment.giftHearts} 颗` : ""}</li>)}</ul>
    {counts?.giftHearts ? <div>付费 {counts.paidHearts} 颗 · 赠心 {counts.giftHearts} 颗 · 共交付 {counts.fulfillmentHearts} 颗</div> : null}
    {original === undefined ? <div>爱心款 ¥{formatCentsAsYuan(quote.heartsAmountCents)}</div> : <>
      <div>折前爱心款 ¥{formatCentsAsYuan(original)} · 折后爱心款 ¥{formatCentsAsYuan(quote.heartsAmountCents)}</div>
      <div>折扣差额 ¥{formatCentsAsYuan(original - quote.heartsAmountCents)} · 承担方待确认</div>
    </>}
    <Typography.Text strong>报价总额 ¥{formatCentsAsYuan(quote.totalAmountCents)}</Typography.Text>
  </section>;
}

function ReceiptForm({ quote, route, onRecorded, onReload }: {
  quote: CustomerQuote;
  route: string;
  onRecorded: (result: ReceiptResult) => void;
  onReload: () => void;
}) {
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState(false);
  const submitted = useRef<{ payload: string; id: string } | undefined>(undefined);

  async function record({ amount, time }: { amount: string; time: string }) {
    if (pending) return;
    const receivedAmountCents = parseYuanAsCents(amount);
    const localTime = new Date(time);
    if (receivedAmountCents === null || !Number.isFinite(localTime.getTime())) return;
    const input = { pricingRevision: quote.revision, receivedAmountCents, receivedAt: localTime.toISOString() };
    const payload = JSON.stringify(input);
    if (submitted.current?.payload !== payload) submitted.current = { payload, id: crypto.randomUUID() };
    setPending(true);
    setError("");
    try {
      onRecorded(await employeeRequest<ReceiptResult>(route, "POST", { ...input, requestId: submitted.current.id }));
    } catch (err) {
      setError(requestError(err));
      setConflict(err instanceof RequestError && err.status === 409);
    } finally {
      setPending(false);
    }
  }

  return <section style={{ marginTop: 16 }}>
    <Typography.Title level={5}>登记本人实际收款</Typography.Title>
    <Form layout="vertical" disabled={pending} onFinish={record}>
      <Form.Item name="amount" label="实收金额（元）" rules={[{ required: true }, { validator: (_, raw: string | null) =>
        !raw || (parseYuanAsCents(raw) ?? 0) > 0 ? Promise.resolve() : Promise.reject(new Error("请输入大于零的金额，最多两位小数")) }]}>
        <Input inputMode="decimal" />
      </Form.Item>
      <Form.Item label="收款时间（本地时间）" name="time" rules={[{ required: true }]}>
        <Input type="datetime-local" />
      </Form.Item>
      {error ? <Alert type="error" showIcon title={error} style={{ marginBottom: 16 }} /> : null}
      <Flex wrap gap="small">
        <Button htmlType="submit" type="primary" loading={pending}>登记实收</Button>
        {conflict ? <Button onClick={onReload}>重新加载</Button> : null}
      </Flex>
    </Form>
  </section>;
}

function PublishedPricing({ pricing, showSegments }: { pricing: DispatchPricing | null; showSegments: boolean }) {
  if (!pricing) return <Empty description="该历史订单没有规则快照" />;
  const unit = commissionUnit(pricing.basis);
  return <>
    <Typography.Paragraph>规则 V{pricing.version} · {commissionBasisLabel[pricing.basis]}</Typography.Paragraph>
    <Typography.Paragraph>派抽 ¥{formatCentsAsYuan(pricing.dispatchFeeCents)}/{unit} · 团抽 ¥{formatCentsAsYuan(pricing.clubFeeCents)}/{unit}</Typography.Paragraph>
    {showSegments ? <ul>{pricing.segments.map((segment, index) => <li key={index}>{periods[segment.period]} · 付费 {segment.hearts} 颗{segment.giftHearts ? ` · 赠心 ${segment.giftHearts} 颗` : ""} · ¥{formatCentsAsYuan(segment.unitPriceCents)}/颗</li>)}</ul> : null}
  </>;
}
