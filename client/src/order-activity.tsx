import { isGiftOrderProgress } from "@sky-club/common";
import { useClientRead, type Order } from "./order-api";

type Event = { time: string; title: string };

export function OrderActivity({ order }: { order: Order }) {
  const { data: days, error, loading, reload } = useClientRead<{
    businessDate: string; reportedGiftTimes: string; actualReceivedHearts: number | string | null;
    knownReceivedHearts: number | string; knownReceivedLines: number; unknownReceivedLines: number;
  }[]>(`/client/club/order-activity/${order.id}`, "暂时无法读取业务日记录，请稍后重试。");
  const events: Event[] = [];
  const add = (time: string | null | undefined, title: string) => {
    if (time && Number.isFinite(Date.parse(time))) events.push({ time, title });
  };
  add(order.createdAt, order.source === "client_order" ? "已提交订单" : "已登记直接派单");
  add(order.receipt?.receivedAt, "首款已登记");
  add(order.publishedAt, "派单人已发布订单");
  for (const request of order.continuationRequests ?? []) add(request.requestedAt, "已提交续段需求");
  for (const quote of order.continuationQuotes ?? []) {
    add(quote.acceptance?.acceptedAt, "已确认续段报价");
    add(quote.receipt?.receivedAt, "续段款已登记");
  }
  const progress = isGiftOrderProgress(order.deliveryProgress) ? order.deliveryProgress : undefined;
  for (const change of [...(progress?.priceAdjustmentHistory ?? []), ...(progress?.priceAdjustment ? [progress.priceAdjustment] : [])]) {
    add(change.submittedAt, "派单人已提交改价方案");
    add(change.decision?.decidedAt, change.decision?.value === "accept" ? "已同意补差" : "已拒绝补差并停送");
    for (const payment of change.payments) add(payment.occurredAt, payment.kind === "supplement" ? "补款已登记" : "退款已登记");
  }
  for (const change of [...(order.priceAdjustmentHistory ?? []), ...(order.priceAdjustment ? [order.priceAdjustment] : [])]) {
    add(change.submittedAt, "派单人已提交改价方案");
    add(change.decision?.recordedAt, change.decision?.value === "accept" ? "已同意补差" : "已拒绝补差并停送");
    add(change.supplement?.occurredAt, "补款已登记");
  }
  const stop = progress?.termination ?? order.termination;
  if (stop) {
    add(stop.stoppedAt, "订单已停送");
    for (const refund of stop.refunds) add(refund.occurredAt, "退款已登记");
  }
  for (const segment of progress?.segments ?? []) {
    const childStop = segment.termination;
    if (!childStop) continue;
    const label = `子订单 ${segment.segmentIndex + 1}`;
    add(childStop.stoppedAt, `${label}已停送`);
    for (const refund of childStop.refunds) add(refund.occurredAt, `${label}退款已登记`);
  }
  add(progress?.closedAt ?? order.closedAt, "派单人已确认结单");
  const unique = [...new Map(events.map(event => [`${event.time}:${event.title}`, event])).values()]
    .sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  return <section aria-label="订单动态">
    <h3>订单动态</h3>
    {unique.length ? <ol>{unique.map(event => <li key={`${event.time}:${event.title}`}>
      <strong>{event.title}</strong> · <time dateTime={event.time}>{new Date(event.time).toLocaleString("zh-CN")}</time>
    </li>)}</ol> : <p>暂无带时间的订单动态。</p>}
    {!!days?.length && <><h4>履约业务日</h4><ol>{days.map(day => <li key={day.businessDate}>
      <time dateTime={day.businessDate}>{day.businessDate}</time> · 日报申报 {day.reportedGiftTimes} 次 · {day.actualReceivedHearts === null
        ? day.knownReceivedLines ? `实际到账未知（已知 ${day.knownReceivedHearts} 颗）` : "实际到账未知"
        : `实际到账 ${day.actualReceivedHearts} 颗`}
    </li>)}</ol></>}
    {loading ? <p role="status">正在读取业务日记录…</p> : error ? <p role="alert">{error} <button type="button" onClick={reload}>重试</button></p> : null}
  </section>;
}
