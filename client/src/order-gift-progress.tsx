import { useRef, useState, type FormEvent } from "react";
import { formatCentsAsYuan, giftRemainingTimes, type ContinuationQuote, type ContinuationRequest, type CustomerGiftProgress, type GiftPeriodProgress, type GiftSuborder, type PricingPeriod } from "@sky-club/common";
import { RequestError, useAuthSession } from "@sky-club/common/web-auth";
import { clientRequest, type Order } from "./order-api";
import { OrderGiftTermination } from "./order-gift-termination";

const periods = { normal: "普通期", double: "双倍期", unconfirmed: "实际时段待核对" };
const fulfillment = { not_started: "尚未开始", in_progress: "履约中", completed: "约定次数已送完", stopped: "已停送" };

export function giftCount(hearts: number | string | null) {
  return hearts === null ? "未知" : `${hearts} 颗`;
}

function PeriodProgress({ rows }: { rows: GiftPeriodProgress[] }) {
  return rows.length ? <ul>{rows.map(row => <li key={row.period}>
    {periods[row.period]} · 实报 {row.observedGiftTimes} 次 · {row.deliveredGiftTimes === null ? "计入约定的次数待核对" : `计入约定 ${row.deliveredGiftTimes} 次`}
    <br />按实际时段预计 {giftCount(row.estimatedDeliveredHearts)} · 日报到账 {giftCount(row.actualReceivedHearts)}
    {row.unknownReceivedLines > 0 && `（${row.knownReceivedLines > 0 ? `已知 ${giftCount(row.knownReceivedHearts)}，` : ""}${row.unknownReceivedLines} 条未知）`}
  </li>)}</ul> : null;
}

export function GiftOrderProgress({ progress, showSegments = true }: { progress: CustomerGiftProgress; showSegments?: boolean }) {
  const observed = progress.claimObservedReceivedHearts.map(giftCount);
  const { active, stopped } = giftRemainingTimes(progress);
  return <section className="client-orders__progress" aria-label="赠送履约进度">
    <h3>赠送履约进度</h3>
    <p>约定 {progress.agreedGiftTimes} 次 · 已送 {progress.deliveredGiftTimes} 次 · 待送 {active} 次{stopped ? ` · 已停送 ${stopped} 次` : ""}</p>
    {progress.promotionalGiftTimes ? <p>付费 {progress.deliveredPaidGiftTimes}/{progress.paidGiftTimes} 次 · 促销赠送 {progress.deliveredPromotionalGiftTimes}/{progress.promotionalGiftTimes} 次</p> : null}
    <progress aria-label="约定赠送完成进度" value={progress.deliveredGiftTimes} max={progress.agreedGiftTimes} />
    <p>{progress.closedAt && !["completed", "stopped"].includes(progress.fulfillmentStatus) ? "履约已结束" : fulfillment[progress.fulfillmentStatus]}
      {" · "}{progress.closedAt ? "派单人已确认结单" : "尚未结单"}</p>
    <dl>
      <dt>建单预计实收爱心</dt><dd>{giftCount(progress.estimatedReceivedHearts)}</dd>
      <dt>按实报赠送次数和实际时段预计到账</dt><dd>{giftCount(progress.estimatedDeliveredHearts)}</dd>
      <dt>接单时登记的实际实收爱心</dt><dd>
        {observed.length ? observed.join("、") : "未知"}
        {progress.unknownClaimObservations > 0 && observed.length > 0 ? "，另有未记录的接单观察" : ""}
      </dd>
      <dt>日报累计实际到账爱心</dt><dd>
        {giftCount(progress.actualReceivedHearts)}
        {progress.unknownReceivedLines ? `（${progress.knownReceivedLines ? `已知小计 ${giftCount(progress.knownReceivedHearts)}，` : ""}${progress.unknownReceivedLines} 条未知）` : ""}
      </dd>
    </dl>
    {progress.periods.length > 0 && <>
      <p>仅改变到账倍率的价差 ¥{formatCentsAsYuan(progress.periodOnlyDifferenceCents)}。实际履约按对应段的单价核对。</p>
      <PeriodProgress rows={progress.periods} />
    </>}
    {progress.pendingPromotionalGiftTimes ? <p>促销赠送有 {progress.pendingPromotionalGiftTimes} 次待核对付费履约记录。</p>
      : progress.excessGiftTimes !== 0 ? <p>超出约定的实报次数 {progress.excessGiftTimes} 次待业务核对。</p> : null}
    {showSegments && progress.segments.length ? <ul>
      {progress.segments.map(segment => <li key={segment.segmentIndex}>
        第 {segment.segmentIndex + 1} 段 · {periods[segment.period]} · {segment.promotionalGiftTimes ? "促销赠送" : "约定"} {segment.agreedGiftTimes} 次 · {segment.dailyGiftTimes} 次/日
        {!segment.promotionalGiftTimes && ` · ¥${formatCentsAsYuan(segment.unitPriceCents)}/次`}
        <br />已送 {segment.deliveredGiftTimes} 次 · 剩余 {segment.remainingGiftTimes} 次 · 本段预计到账 {giftCount(segment.estimatedReceivedHearts)}
        <br />按实际时段预计 {giftCount(segment.estimatedDeliveredHearts)} · 日报到账 {giftCount(segment.actualReceivedHearts)}
        {segment.claimObservedReceivedHearts.length > 0 ? <><br />接单时观察 {segment.claimObservedReceivedHearts.map(giftCount).join("、")}</> : null}
        {segment.window ? <><br />执行 {segment.window.startDate} 至 {segment.window.endDate}</> : null}
        <PeriodProgress rows={segment.periods} />
      </li>)}
    </ul> : null}
  </section>;
}

export function GiftOrderSuborders({ suborders, progress, status, route, reload }: {
  suborders: GiftSuborder[];
  progress?: CustomerGiftProgress;
  status: Order["dispatchStatus"];
  route?: string;
  reload?: () => void;
}) {
  const progressById = new Map(progress?.segments.flatMap(segment => segment.suborderId ? [[segment.suborderId, segment] as const] : []));
  return <section aria-label="送心子订单">
    <h3>送心子订单</h3>
    {suborders.map(suborder => {
      const segment = progressById.get(suborder.id) ?? progress?.segments.find(item => !item.suborderId && item.segmentIndex === suborder.segmentIndex);
      const startDate = segment?.window?.startDate ?? suborder.startDate;
      const endDate = segment?.window?.endDate ?? suborder.endDate;
      const negotiatedDaily = segment?.dailyGiftTimes ?? suborder.dailyGiftTimes;
      const unitPrice = segment?.unitPriceCents ?? suborder.unitPriceCents;
      const promotion = suborder.kind === "promotion";
      const promotionalGiftTimes = segment?.promotionalGiftTimes ?? suborder.promotionalGiftTimes;
      return <details className="client-orders__card" key={suborder.id}>
        <summary className="client-orders__summary">
          <strong>子订单 {suborder.segmentIndex + 1}{suborder.period ? ` · ${periods[suborder.period]}` : ""}
            {suborder.kind === "continuation" ? " · 续单" : suborder.kind === "adjustment" ? " · 改价续送" : ""}</strong>
          <span>{promotion ? `促销赠送 ${promotionalGiftTimes ?? 0} 次` : `订购 ${suborder.paidGiftTimes} 次`}
            {negotiatedDaily === undefined ? "" : ` · ${negotiatedDaily} 次/日`}
            {segment?.fulfillmentStatus ? ` · ${fulfillment[segment.fulfillmentStatus]}`
              : status === "cancelled" ? " · 已取消" : status === "published" ? " · 待派发" : ""}</span>
          {segment && <span>已送 {segment.deliveredGiftTimes} 次 · {segment.fulfillmentStatus === "stopped" ? "停止" : "待送"} {segment.remainingGiftTimes} 次</span>}
        </summary>
        <div className="client-orders__detail">
          {startDate && endDate ? <p>{segment?.fulfillmentStatus === "stopped" ? "原排期" : "执行"} {startDate} 至 {endDate}</p> : <p>执行日期待确认</p>}
          {!promotion && unitPrice !== undefined && <p>
            服务单价 ¥{formatCentsAsYuan(unitPrice)}/次 · 折前小计 ¥{formatCentsAsYuan(unitPrice * suborder.paidGiftTimes)}
          </p>}
          {segment && <>
            <p>本子订单预计到账 {giftCount(segment.estimatedReceivedHearts)} · 日报到账 {giftCount(segment.actualReceivedHearts)}</p>
            {segment.claimObservedReceivedHearts.length > 0 && <p>接单时观察 {segment.claimObservedReceivedHearts.map(giftCount).join("、")}</p>}
            <PeriodProgress rows={segment.periods} />
            {route && reload && <OrderGiftTermination route={`${route}/suborders/${encodeURIComponent(suborder.id)}`} suborder
              value={segment.termination} canRequest={segment.canRequestTermination ?? false} reload={reload} />}
          </>}
        </div>
      </details>;
    })}
  </section>;
}

type Continuations = { requests?: ContinuationRequest[]; quotes?: ContinuationQuote[] };

export function totalGiftPayments(originalCents: number, quotes: ContinuationQuote[] = []) {
  return quotes.reduce((total, quote) => total + (quote.receipt?.receivedAmountCents ?? 0), originalCents);
}

function quoteState(quote: ContinuationQuote) {
  if (quote.receipt) return `已核款 ¥${formatCentsAsYuan(quote.receipt.receivedAmountCents)} · ${new Date(quote.receipt.receivedAt).toLocaleString("zh-CN")}`;
  if (quote.acceptance) return "报价已确认 · 待派单人核款";
  return quote.window ? "待确认报价" : "待派单人补充执行窗口";
}

export function ContinuationFacts({ requests = [], quotes = [], accept, busy }: Continuations & {
  accept?: (quoteId: string) => void;
  busy?: boolean;
}) {
  const waiting = requests.filter(request => !quotes.some(quote => quote.customerRequestId === request.requestId));
  if (!waiting.length && !quotes.length) return null;
  return <section aria-label="续单记录">
    <h3>续单记录</h3>
    <ul>
      {waiting.map(item => <li key={item.requestId}>
        {periods[item.period]} · {item.paidGiftTimes} 次 · {item.dailyGiftTimes} 次/日 · {item.startDate} 至 {item.endDate} · 待派单人报价
      </li>)}
      {quotes.map(item => <li key={item.requestId}>
        {item.segmentIndex === undefined ? "" : `子订单 ${item.segmentIndex + 1} · `}
        {periods[item.segment.period]} · {item.segment.paidGiftTimes} 次 · {item.segment.dailyGiftTimes} 次/日
        {" · "}¥{formatCentsAsYuan(item.segment.unitPriceCents)}/次 · 报价 ¥{formatCentsAsYuan(item.amountCents)}
        {item.window ? <><br />执行 {item.window.startDate} 至 {item.window.endDate}</> : null}
        <br />{quoteState(item)}
        {accept && item.window && !item.acceptance && !item.receipt ? <>
          {" "}<button type="button" disabled={busy} onClick={() => accept(item.requestId)}>确认续单报价</button>
        </> : null}
      </li>)}
    </ul>
  </section>;
}

export function CustomerContinuation({ route, requests, quotes, canRequest, reload }: Continuations & {
  route: string;
  canRequest: boolean;
  reload: () => void;
}) {
  const { id, token } = useAuthSession();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const pending = useRef<{ payload: string; requestId: string }>(undefined);
  const storageKey = `sky-club.client.continuation:${id}:${route}`;

  async function submit(path: string, data: object) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const payload = JSON.stringify([path, data]);
    try {
      if (!pending.current) {
        const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
        if (saved?.payload === payload && typeof saved.requestId === "string") pending.current = saved;
      }
    } catch { /* The in-memory request is still available. */ }
    if (pending.current?.payload !== payload) pending.current = { payload, requestId: crypto.randomUUID() };
    const { requestId } = pending.current;
    try {
      try { sessionStorage.setItem(storageKey, JSON.stringify(pending.current)); } catch { /* The in-memory request is still available. */ }
      await clientRequest(token, route + path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId, ...data }),
      });
      pending.current = undefined;
      try { sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
      setOpen(false);
      reload();
    } catch (err) {
      setError(err instanceof RequestError ? err.message : "未收到提交结果，请用原内容重试。");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function request(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void submit("/continuation-requests", {
      period: form.get("period") as PricingPeriod,
      paidGiftTimes: Number(form.get("paidGiftTimes")), dailyGiftTimes: Number(form.get("dailyGiftTimes")),
      startDate: form.get("startDate"), endDate: form.get("endDate"),
    });
  }

  return <section aria-label="追加送心子订单">
    <ContinuationFacts requests={requests} quotes={quotes} busy={busy} accept={canRequest
      ? quoteId => void submit(`/continuation-quotes/${quoteId}/acceptance`, {})
      : undefined} />
    {canRequest && <button type="button" disabled={busy} aria-expanded={open}
      onClick={() => setOpen(value => !value)}>{open ? "收起续单申请" : "追加送心子订单"}</button>}
    {canRequest && open ? <form onSubmit={request}>
      <p>派单人会为这张子单单独报价。你确认后，派单人登记收款并派发。</p>
      <p><label>交付时段 <select name="period"><option value="normal">普通期</option><option value="double">双倍期</option></select></label></p>
      <p><label>新增赠送次数 <input required name="paidGiftTimes" type="number" min={1} step={1} /></label></p>
      <p><label>每日赠送次数 <input required name="dailyGiftTimes" type="number" min={1} step={1} /></label></p>
      <p><label>执行起始日 <input required name="startDate" type="date" /></label></p>
      <p><label>执行截止日 <input required name="endDate" type="date" /></label></p>
      <button type="submit" disabled={busy}>提交续单申请</button>
    </form> : null}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
