import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Alert, Badge, Button, Card, Empty, Spin, Tag, Typography } from "antd";
import { ReloadOutlined, RightOutlined } from "@ant-design/icons";
import type { GiftClaimFilter, GiftClaimOrder, GiftOffer } from "@sky-club/common";
import { GiftSchedule } from "./club-dispatch/gift-allocation";
import { GiftExecutionAccounts } from "./club-dispatch/gift-execution-accounts";
import "./gift-claim-board.css";

const sources = { direct_dispatch: "直接派单", client_order: "客户端下单" };

export const giftClaimFilters = [
  { value: "all", label: "全部" },
  { value: "public", label: "公开可抢" },
  { value: "directed", label: "指定给我" },
] as const;

export type ClaimTarget = {
  orderId: string; segmentIndex: number; offer?: GiftOffer; previousDaily?: number; myGiftTimes?: number;
  availableDaily?: number; remainingGiftTimes?: number;
};

export function summarizeGiftOrder(order: GiftClaimOrder) {
  let available = 0;
  let directed = 0;
  let claimed = 0;
  let publicOrder = false;
  let hasShares = false;
  for (const segment of order.segments) {
    if (order.acceptingClaims !== false && !order.claimBlockReason) {
      if (segment.openToClaim) {
        publicOrder = true;
        available += segment.publicRemainingGiftTimes;
      }
      for (const offer of segment.offers) {
        if (!offer.accepted) directed += offer.giftTimes;
      }
    }
    for (const share of segment.shares) {
      hasShares = true;
      claimed += share.netGiftTimes;
    }
  }
  return { order, available, directed, claimed, publicOrder, hasShares };
}

type GiftOrderSummary = ReturnType<typeof summarizeGiftOrder>;

function OrderStatus({ summary }: { summary: GiftOrderSummary }) {
  if (summary.directed > 0) return <Tag color="blue">指定给我</Tag>;
  if (summary.available > 0) return <Tag color="green">公开可抢</Tag>;
  if (summary.order.acceptingClaims === false || summary.order.claimBlockReason) return <Tag>不可接单</Tag>;
  if (summary.hasShares) return <Tag color="green">我已承接</Tag>;
  if (summary.order.manualSelection && summary.order.segments.some(segment => segment.confirmed)) return <Tag>分配已确认</Tag>;
  if (summary.publicOrder) return <Tag>已抢完</Tag>;
  return null;
}

function OrderRow({ summary, activeId, locatedId, unread, onSelect }: {
  summary: GiftOrderSummary;
  activeId?: string;
  locatedId?: string;
  unread?: number;
  onSelect: (orderId: string) => void;
}) {
  const { order, available, directed, claimed, publicOrder } = summary;
  const active = order.id === activeId;
  const amount = directed > 0 ? `指定 ${directed} 次` : available > 0 ? `可领 ${available} 次`
    : claimed > 0 ? `已承接 ${claimed} 次` : publicOrder ? "余量 0 次" : undefined;
  return <li>
    <button type="button" className="gift-claim-row" aria-current={active || undefined} data-gift-claim-row={order.id}
      onClick={() => { if (!active) onSelect(order.id); }}>
      <span className="gift-claim-row__line">
        <code className="club-order-number">{order.id}</code>
        <span><OrderStatus summary={summary} /> <Badge count={unread} aria-label={unread ? `${unread} 条未读聊天` : undefined} /></span>
      </span>
      <strong>{order.requestedGiftTimes} 次送心{order.promotionalGiftTimes ? ` · 赠 ${order.promotionalGiftTimes} 次` : ""}
        {order.segments.length === 1 && available > 0 ? ` · 剩余最高日 ${order.segments[0].publicDailyGiftTimes}` : ""}</strong>
      <span className="gift-claim-row__line gift-claim-row__meta">
        <span>{order.id === locatedId ? "通知定位 · " : ""}{sources[order.source]} · {order.dispatcherUserId}</span>
        <span className="gift-claim-row__amount" data-available={directed > 0 || available > 0}>{amount}<RightOutlined /></span>
      </span>
    </button>
  </li>;
}

export function GiftClaimQueue({ summaries, separateOrders, activeId, locatedId, total, loading, error, emptyDescription,
  filter, onFilter, onRefresh, onSelect, children, unread = {} }: {
  summaries: GiftOrderSummary[];
  separateOrders: GiftOrderSummary[];
  activeId?: string;
  locatedId?: string;
  total?: number;
  loading: boolean;
  error?: string;
  emptyDescription: string;
  filter: GiftClaimFilter;
  unread?: Record<string, number>;
  onFilter: (kind: GiftClaimFilter) => void;
  onRefresh: () => void;
  onSelect: (orderId: string) => void;
  children?: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = body.current;
    const current = list?.querySelector<HTMLButtonElement>('.gift-claim-row[aria-current="true"]');
    if (!list || !current) return;
    const viewport = list.getBoundingClientRect();
    const row = current.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop -= Math.ceil(viewport.top - row.top);
    else if (row.bottom > viewport.bottom) list.scrollTop += Math.ceil(row.bottom - viewport.bottom);
  }, [activeId, locatedId, separateOrders.length, summaries.length]);

  return <section className="gift-claim-queue" aria-label="已发布派单" aria-busy={loading || undefined}>
    <header className="gift-claim-queue__header">
      <div className="gift-claim-queue__heading"><h2>已发布派单</h2>{total !== undefined && <span>{total} 单</span>}</div>
      <div className="gift-claim-queue__filters">
        <div role="group" aria-label="筛选已发布派单">
          {giftClaimFilters.map(({ value, label }) => <Button key={value} type="text" size="small" aria-pressed={value === filter}
            onClick={() => { if (value !== filter) onFilter(value); }}>{label}</Button>)}
        </div>
        <Button type="text" size="small" icon={<ReloadOutlined />} aria-label="刷新派单" title="刷新派单" loading={loading} onClick={onRefresh} />
      </div>
    </header>
    <div className="gift-claim-queue__body" ref={body}>
      {separateOrders.length > 0 && <section className="gift-claim-queue__located" aria-label="已定位派单">
        <h3>已定位派单</h3>
        <ul>{separateOrders.map(summary => <OrderRow key={summary.order.id} summary={summary} activeId={activeId}
          locatedId={locatedId} unread={unread[summary.order.id]} onSelect={onSelect} />)}</ul>
      </section>}
      {error ? <Alert type="error" showIcon title={error} action={<Button onClick={onRefresh}>重试</Button>} />
        : summaries.length ? <ul>{summaries.map(summary => <OrderRow key={summary.order.id} summary={summary} activeId={activeId}
          locatedId={locatedId} unread={unread[summary.order.id]} onSelect={onSelect} />)}</ul>
        : loading ? <div className="gift-claim-queue__loading"><Spin aria-label="加载接单列表" /></div>
        : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyDescription} />}
    </div>
    {children}
  </section>;
}

type OrderCardProps = {
  inlinePublic?: boolean;
  order: GiftClaimOrder;
  desktop: boolean;
  located: boolean;
  onDiary: () => void;
  canClaim: (target: ClaimTarget) => boolean;
  onClaim: (target: ClaimTarget) => void;
  onRefresh: () => void;
};

export function GiftOrderCard({ order, desktop, located, onDiary, canClaim, onClaim, onRefresh, inlinePublic }: OrderCardProps) {
  const summary = summarizeGiftOrder(order);
  const hearts = order.estimatedReceivedHearts === undefined ? "未记录" : `${order.estimatedReceivedHearts} 颗`;
  const promotion = order.promotionalGiftTimes ? ` + 赠 ${order.promotionalGiftTimes} 次` : "";
  const warning = order.claimBlockReason && <Alert type="info" showIcon title={order.claimBlockReason} />;
  const diary = summary.hasShares && <Button type="primary" onClick={onDiary}>记录送心</Button>;
  const segments = <GiftOrderSegments order={order} desktop={desktop} canClaim={canClaim} onClaim={onClaim} onRefresh={onRefresh} inlinePublic={inlinePublic} />;

  if (!desktop) return <Card data-claim-order={order.id} size="small"
    title={`${located ? "通知对应的派单 · " : ""}${sources[order.source]} · ${order.requestedGiftTimes} 次${promotion}`}>
    <p>派单人 {order.dispatcherUserId}{order.recipientGameAccount ? ` · 接收游戏号 ${order.recipientGameAccount}` : ""}</p>
    <details><summary>查看订单信息</summary><p>订单 <code>{order.id}</code> · 建单预计实收爱心 {hearts}</p></details>
    {warning}
    {diary}
    {segments}
  </Card>;

  return <article className="gift-claim-order" data-claim-order={order.id}>
    <header className="gift-claim-order__header">
      <span className="club-order-number">订单号 {order.id}{located ? " · 通知对应的派单" : ""}</span>
      <div><h2>{order.requestedGiftTimes} 次送心{promotion && <small>{promotion}</small>}</h2><OrderStatus summary={summary} /></div>
    </header>
    <section className="gift-claim-order__capacity" aria-label="接单份额">
      <h3>接单份额</h3>
      <dl>
        {([
          ["公开待领", summary.available],
          ["指定给我待确认", summary.directed],
          ["我已承接", summary.claimed],
        ] as const).map(([label, number]) => <div key={label}>
          <dt>{label}</dt><dd><strong>{number}</strong> 次</dd>
        </div>)}
      </dl>
      {diary && <div className="gift-claim-order__diary">{diary}</div>}
    </section>
    <section className="gift-claim-order__facts" aria-label="订单信息">
      <h3>订单信息</h3>
      <dl>
        <div><dt>订单来源</dt><dd>{sources[order.source]}</dd></div>
        <div><dt>派单人</dt><dd>{order.dispatcherUserId}</dd></div>
        <div><dt>建单预计实收爱心</dt><dd>{hearts}</dd></div>
        {order.recipientGameAccount && <div><dt>接收游戏号</dt><dd>{order.recipientGameAccount}</dd></div>}
      </dl>
    </section>
    {warning}
    {segments}
  </article>;
}

function GiftOrderSegments({ order, desktop, canClaim, onClaim, onRefresh, inlinePublic }: Pick<OrderCardProps,
  "order" | "desktop" | "canClaim" | "onClaim" | "onRefresh" | "inlinePublic">) {
  const accepting = order.acceptingClaims !== false && !order.claimBlockReason;
  return order.segments.map(segment => {
    const previousDaily = segment.myPublicRequestedDailyGiftTimes ?? 0;
    const myGiftTimes = segment.shares.reduce((sum, share) => sum + share.netGiftTimes, 0);
    const publicTarget = { orderId: order.id, segmentIndex: segment.segmentIndex, previousDaily, myGiftTimes,
      availableDaily: segment.publicDailyGiftTimes, remainingGiftTimes: segment.publicRemainingGiftTimes };
    const offers = accepting ? segment.offers.filter(offer => !offer.accepted) : [];
    return <section key={segment.segmentIndex} className="gift-claim-segment">
      <Typography.Title level={desktop ? 3 : 5}>{order.segments.length === 1 && !segment.promotionalGiftTimes ? "接单与送心" : `第 ${segment.segmentIndex + 1} 段`}
        {segment.quotePeriod === "double" ? " · 双倍期" : segment.quotePeriod === "normal" ? " · 普通期" : ""}
        {segment.promotionalGiftTimes ? " · 促销赠送" : ""}
      </Typography.Title>
      {segment.promotionalGiftTimes ? <p>整单付费次数完成后执行。</p> : null}
      <p>{segment.startDate} 至 {segment.endDate}</p>
      {previousDaily > 0 && <p>我已申报 {previousDaily} 次/日 · 当前承接 {myGiftTimes} 次</p>}
      {accepting && segment.openToClaim && <p>
        公开待领 {segment.publicRemainingGiftTimes} 次 · 最高 {segment.publicDailyGiftTimes} 次/日
        {segment.publicRemainingGiftTimes === 0 && " · 已抢完"}
      </p>}
      {!inlinePublic && accepting && segment.publicRemainingGiftTimes > 0 && <>
        <Button type={desktop && offers.length === 0 ? "primary" : "default"}
          disabled={!canClaim(publicTarget) || previousDaily >= Number.MAX_SAFE_INTEGER}
          onClick={() => onClaim(publicTarget)}>{previousDaily ? "提高申报日量" : "我要抢单"}</Button>
        <details><summary>查看每日剩余</summary><GiftSchedule schedule={segment.publicSchedule} /></details>
      </>}
      {offers.map(offer => {
        const directedTarget = { orderId: order.id, segmentIndex: segment.segmentIndex, offer };
        return <div key={offer.id} className="gift-claim-segment__share">
          <Tag color="gold">{offer.transferredFromShareId ? "改派待确认" : "指定待确认"}</Tag>{offer.giftTimes} 次
          <GiftSchedule schedule={offer.schedule} />
          <Button type={desktop ? "primary" : "default"} disabled={!canClaim(directedTarget)}
            onClick={() => onClaim(directedTarget)}>确认承接指定份额</Button>
        </div>;
      })}
      {segment.shares.map(share => <div key={share.id} className="gift-claim-segment__share">
        <Tag color="green">我的承接</Tag>{share.netGiftTimes} 次
        {share.transferredGiftTimes ? ` · 原领 ${share.giftTimes} 次 · 已转出 ${share.transferredGiftTimes} 次` : ""}
        <div>接单实收爱心 {share.actualReceivedHearts === undefined ? "未记录" : `${share.actualReceivedHearts} 颗`}</div>
        <GiftSchedule schedule={share.schedule} />
        {share.originalSchedule && <details><summary>原领取日程</summary><GiftSchedule schedule={share.originalSchedule} /></details>}
        {order.recipientGameAccount && <GiftExecutionAccounts orderRoute={`club/orders/${order.id}`} share={share}
          readOnly={!accepting || !share.netGiftTimes} onSaved={onRefresh} />}
      </div>)}
    </section>;
  });
}
