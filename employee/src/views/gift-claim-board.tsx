import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Alert, Badge, Button, Empty, Spin, Tag, type BadgeProps } from "antd";
import { ReloadOutlined, RightOutlined } from "@ant-design/icons";
import type { GiftClaimFilter, GiftClaimOrder, GiftOffer } from "@sky-club/common";
import "./gift-claim-board.css";

const sources = { direct_dispatch: "直接派单", client_order: "客户端下单" };

export const giftClaimFilters = [
  { value: "all", label: "全部" },
  { value: "public", label: "公开可抢" },
  { value: "directed", label: "指定给我" },
] as const;

export type ClaimTarget = {
  orderId: string; segmentIndex: number; suborderId?: string; offer?: GiftOffer; previousDaily?: number; myGiftTimes?: number;
  availableDaily?: number; remainingGiftTimes?: number; initialDaily?: number;
};

export function summarizeGiftOrder(order: GiftClaimOrder) {
  let available = 0;
  let directed = 0;
  let publicOrder = false;
  let hasShares = false;
  for (const segment of order.segments) {
    if (order.acceptingClaims !== false && !order.claimBlockReason && segment.acceptingClaims !== false) {
      if (segment.openToClaim) {
        publicOrder = true;
        available += segment.publicRemainingGiftTimes;
      }
      for (const offer of segment.offers) {
        if (!offer.accepted) directed += offer.giftTimes;
      }
    }
    if (segment.shares.length) hasShares = true;
  }
  return { order, available, directed, publicOrder, hasShares };
}

type GiftOrderSummary = ReturnType<typeof summarizeGiftOrder>;

const publicClaimBadgeStyles = {
  root: { display: "block", width: "100%" },
  indicator: { top: 5, insetInlineStart: 5, insetInlineEnd: "auto", transform: "none", pointerEvents: "none" },
} satisfies BadgeProps["styles"];

function giftOrderDailyLabel(order: GiftClaimOrder) {
  return order.segments.flatMap(segment => {
    if (segment.agreedDailyGiftTimes === undefined) return [];
    const label = `日 ${segment.agreedDailyGiftTimes}`;
    return [order.segments.length > 1 ? `子订单 ${segment.segmentIndex + 1} ${label}` : label];
  }).join(" / ");
}

function giftOrderGapLabel(order: GiftClaimOrder) {
  if (order.acceptingClaims === false || order.claimBlockReason) return undefined;
  const gaps = order.segments.filter(segment => segment.openToClaim && segment.acceptingClaims !== false).map(segment => {
    const gap = segment.unreportedDailyGiftTimes ?? segment.publicDailyGiftTimes;
    const label = gap === 0 ? "齐" : `缺 ${gap}`;
    return order.segments.length > 1 ? `子订单 ${segment.segmentIndex + 1} ${label}` : label;
  });
  return gaps.length ? gaps.join(" / ") : undefined;
}

function OrderStatus({ summary, showEmpty }: { summary: GiftOrderSummary; showEmpty?: boolean }) {
  if (summary.directed > 0) return <Tag color="blue">指定给我</Tag>;
  if (summary.available > 0) return <Tag color="green">公开可抢</Tag>;
  if (summary.order.acceptingClaims === false || summary.order.claimBlockReason) return <Tag>不可接单</Tag>;
  if (summary.hasShares) return <Tag color="green">我已承接</Tag>;
  if (summary.order.manualSelection && summary.order.segments.some(segment => segment.confirmed)) return <Tag>分配已确认</Tag>;
  if (summary.publicOrder) return <Tag>已抢完</Tag>;
  return showEmpty ? <Tag>暂无可接</Tag> : null;
}

export function GiftClaimMobileRow({ order, unread, onSelect }: {
  order: GiftClaimOrder;
  unread?: number;
  onSelect: (orderId: string) => void;
}) {
  const title = order.title?.trim() || "未命名订单";
  const gap = giftOrderGapLabel(order);
  const summary = summarizeGiftOrder(order);
  return <div role="listitem" data-mobile-claim-order={order.id}>
    <Badge dot={summary.available > 0 && summary.directed === 0} styles={publicClaimBadgeStyles}>
      <Button block className="gift-claim-mobile-row" onClick={() => onSelect(order.id)}>
        <span className="gift-claim-mobile-row__title" title={title}>{title}</span>
        <span className="gift-claim-mobile-row__conditions">
          {gap ? <span className="gift-claim-mobile-row__gap">{gap}</span> : null}
          <span className="gift-claim-mobile-row__status">
            <OrderStatus summary={summary} showEmpty />
            {unread ? <Badge count={unread} aria-label={`${unread} 条未读聊天`} /> : null}
          </span>
        </span>
      </Button>
    </Badge>
  </div>;
}

function OrderRow({ summary, activeId, locatedId, unread, onSelect }: {
  summary: GiftOrderSummary;
  activeId?: string;
  locatedId?: string;
  unread?: number;
  onSelect: (orderId: string) => void;
}) {
  const { order, available, directed } = summary;
  const active = order.id === activeId;
  const amount = giftOrderGapLabel(order) ?? (directed > 0 ? `指定 ${directed} 次` : undefined);
  const daily = giftOrderDailyLabel(order);
  return <li>
    <Badge dot={available > 0 && directed === 0} styles={publicClaimBadgeStyles}>
      <button type="button" className="gift-claim-row" aria-current={active || undefined} data-gift-claim-row={order.id}
        onClick={() => { if (!active) onSelect(order.id); }}>
        <span className="gift-claim-row__line">
          <code className="club-order-number">{order.id}</code>
          <span><OrderStatus summary={summary} /> <Badge count={unread} aria-label={unread ? `${unread} 条未读聊天` : undefined} /></span>
        </span>
        <strong>{order.requestedGiftTimes} 次送心{order.promotionalGiftTimes ? ` · 赠 ${order.promotionalGiftTimes} 次` : ""}
          {daily ? ` · ${daily}` : ""}</strong>
        <span className="gift-claim-row__line gift-claim-row__meta">
          <span>{order.id === locatedId ? "通知定位 · " : ""}{sources[order.source]} · {order.dispatcherUserId}</span>
          <span className="gift-claim-row__amount" data-available={directed > 0 || available > 0}>{amount}<RightOutlined /></span>
        </span>
      </button>
    </Badge>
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
