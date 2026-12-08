import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Dropdown, Empty, Flex, Form, InputNumber, Modal, Select, Spin, Typography, type ListyScrollToConfig } from "antd";
import { Link, useLocation, useSearchParams } from "react-router";
import { getAppToken, RequestError, useAuthSession, useSessionActions } from "@sky-club/common/web-auth";
import { ListPagination, parsePage, parsePageSize } from "@sky-club/common/pagination";
import { ListFilterBar } from "@sky-club/common/list-filters";
import { usePhoneWidth } from "@sky-club/common/mobile-navigation";
import type { GiftClaimFilter, GiftClaimNoticeTarget, GiftClaimOrder, GiftClaimResult } from "@sky-club/common";
import { dispatchNoticeReadEvent, dispatchNoticeRoute } from "#/service/dispatch-notices";
import { employeeRequest } from "#/service/request";
import useEmitter from "#/utils/useEmitter";
import { GiftBoardHeading } from "./claim-board/board-heading";
import { useDesktopClaimBoard } from "./claim-board/use-desktop-board";
import { GiftSchedule } from "./club-dispatch/gift-allocation";
import { GiftClaimQueue, giftClaimFilters, summarizeGiftOrder, type ClaimTarget } from "./gift-claim-board";
import { GiftClaimMobileList } from "./claim-board/gift-claim-mobile-list";
import { useGiftClaimFeed } from "./claim-board/use-gift-claim-feed";
import { useWorkspaceScroll } from "./workspace-scroll";
import { GiftLiveOrder, useGiftLive } from "./gift-live";

type Club = { name: string };
type Page = { items: GiftClaimOrder[]; page: number; total: number };
type LoadResult<T> = { data: T; error?: never } | { data?: never; error: string };
type PageResult = { key: string; attempt: number } & LoadResult<Page>;
type DetailResult = { orderId: string; attempt: number } & LoadResult<GiftClaimOrder>;
type NoticeResult = { noticeId: string; attempt: number } & LoadResult<NoticeTarget>;
type ClaimFields = { dailyGiftTimes?: number; actualReceivedHearts?: number };
type ClaimInput = ClaimFields & { segmentIndex: number; suborderId?: string; kind: "public" | "directed"; offerId?: string; requestId: string };
type PendingClaim = { orderId: string; input: ClaimInput };
type ClaimReceipt = PendingClaim & { result: GiftClaimResult };

const ordersRoute = "club/gift-claims";
const PhoneClaimFilters = lazy(() => import("./claim-board/phone-claim-filters"));
const orderIdPattern = /^[a-f0-9]{24}$/i;
const requestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type ClaimFilters = { kind: GiftClaimFilter };
const defaultClaimFilters: ClaimFilters = { kind: "all" };

function DirectedClaimActions({ order, compact, canClaim, onClaim }: {
  order: GiftClaimOrder; compact: boolean; canClaim: (target: ClaimTarget) => boolean; onClaim: (target: ClaimTarget) => void;
}) {
  const options = order.segments.filter(segment => segment.acceptingClaims !== false).flatMap(segment => segment.offers.filter(offer => !offer.accepted).map(offer => ({
    target: { orderId: order.id, segmentIndex: segment.segmentIndex, suborderId: segment.suborderId, offer },
    label: `${offer.transferredFromShareId ? "确认改派" : "接受指定"} · 子订单 ${segment.segmentIndex + 1} · 日 ${offer.dailyGiftTimes}`,
  })));
  if (compact && options.length > 1) return <Dropdown trigger={["click"]} menu={{
    items: options.map(({ target, label }) => ({ key: target.offer.id, label, disabled: !canClaim(target), onClick: () => onClaim(target) })),
  }}><Button>查看 {options.length} 份指定承接</Button></Dropdown>;
  return options.map(({ target, label }) => <Button key={target.offer.id} disabled={!canClaim(target)} onClick={() => onClaim(target)}>
    {label}
  </Button>);
}
const noticeMessages = {
  missing: "这条派单通知不存在或当前无法查看",
  unavailable: "当前无法查看这条通知对应的派单",
  withdrawn: "这笔派单已撤回",
  directed_elsewhere: "这笔派单没有指定给你的份额",
  awaiting_times_allocation: "这笔订单尚未配置可承接的计价段",
  located: "这笔通知对应原有按颗派单",
};
type NoticeTarget = (GiftClaimNoticeTarget | { status: "located"; clubId: string }) & { readAt?: string | null };

const queueKey = (userId: string) => `sky-club.employee.gift-claim-queue.v1:${userId}`;

function readQueue(userId: string) {
  try { return new URLSearchParams(sessionStorage.getItem(queueKey(userId)) ?? ""); }
  catch { return new URLSearchParams(); }
}

function queueSearch(filter: GiftClaimFilter, page: number, pageSize: number, after?: string) {
  const search = new URLSearchParams({ filter, page: String(page), pageSize: String(pageSize) });
  if (after) search.set("after", after);
  return search;
}

function pendingKey(prefix: string, { orderId, input }: PendingClaim) {
  return `${prefix}${orderId}:${input.segmentIndex}:${input.kind}:${input.offerId ?? ""}:${input.requestId}`;
}

function readPending(prefix: string): PendingClaim[] {
  const entries: PendingClaim[] = [];
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (!key.startsWith(prefix)) continue;
      let entry: PendingClaim | null;
      try { entry = JSON.parse(sessionStorage.getItem(key) ?? "null"); } catch { continue; }
      if (!entry || typeof entry.orderId !== "string" || !orderIdPattern.test(entry.orderId)) continue;
      const input = entry.input;
      if (!input || typeof input.requestId !== "string" || !requestIdPattern.test(input.requestId) ||
        !Number.isSafeInteger(input.segmentIndex) || input.segmentIndex < 0) continue;
      if (input.kind === "public") {
        if (!Number.isSafeInteger(input.dailyGiftTimes) || input.dailyGiftTimes! < 1 || input.offerId !== undefined) continue;
      } else if (input.kind !== "directed" || typeof input.offerId !== "string" ||
        !orderIdPattern.test(input.offerId) || input.dailyGiftTimes !== undefined) continue;
      if (input.actualReceivedHearts !== undefined &&
        (!Number.isSafeInteger(input.actualReceivedHearts) || input.actualReceivedHearts < 0)) continue;
      if (pendingKey(prefix, entry) === key) entries.push(entry);
    }
  } catch { /* The current page retains pending submissions when storage is unavailable. */ }
  return entries;
}

function matchingAction({ input, orderId }: PendingClaim, target: ClaimTarget) {
  const sameSuborder = input.suborderId && target.suborderId ? input.suborderId === target.suborderId : input.segmentIndex === target.segmentIndex;
  return orderId === target.orderId && sameSuborder && input.offerId === target.offer?.id;
}

function failure(error: unknown) {
  return error instanceof RequestError ? error.message : "请求失败，请检查网络连接后重试";
}

export default function GiftClaims({ legacyClaimPath }: { legacyClaimPath?: string }) {
  const { id, token } = useAuthSession();
  return <GiftClaimsPage key={JSON.stringify([id, token])} legacyClaimPath={legacyClaimPath} />;
}

function GiftClaimsPage({ legacyClaimPath }: { legacyClaimPath?: string }) {
  const { id, token } = useAuthSession();
  const { state } = useLocation();
  const [params, setParams] = useSearchParams();
  const desktop = useDesktopClaimBoard();
  const phone = usePhoneWidth();
  const noticeId = params.get("noticeId") ?? undefined;
  const orderId = noticeId === undefined ? params.get("orderId")?.toLowerCase() : undefined;
  const selected = params.get("selectedOrderId");
  const selectedId = selected && orderIdPattern.test(selected) ? selected.toLowerCase() : undefined;
  const savedQueue = params.has("filter") ? undefined : readQueue(id);
  const rawFilter = params.get("filter") ?? savedQueue?.get("filter");
  const defaultFilter = phone ? "public" : "all";
  const filter = rawFilter === "all" || rawFilter === "public" || rawFilter === "directed" ? rawFilter : defaultFilter;
  const cursor = params.get("after") ?? savedQueue?.get("after");
  const after = cursor && orderIdPattern.test(cursor) ? cursor : undefined;
  const pageNumber = parsePage(params.get("page") ?? savedQueue?.get("page") ?? null);
  const pageSize = parsePageSize(params.get("pageSize") ?? savedQueue?.get("pageSize") ?? null);
  const [club, setClub] = useState<Club | null>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [readyContext, setReadyContext] = useState<string>();
  const pageKey = queueSearch(filter, pageNumber, pageSize, after).toString();
  const context = [id, "gift-claims", noticeId, orderId, filter, after, pageNumber, pageSize];
  const scrollContext = JSON.stringify(selectedId ? [...context, selectedId] : context);
  const scroll = useWorkspaceScroll(scrollContext, readyContext === scrollContext);
  const markReady = useCallback(() => setReadyContext(scrollContext), [scrollContext]);

  useEffect(() => {
    const controller = new AbortController();
    employeeRequest<Club | null>("club", "GET", undefined, controller.signal).then(data => {
      if (!controller.signal.aborted && getAppToken("employee") === token) setClub(data);
    }).catch(err => {
      if (!controller.signal.aborted) setError(failure(err));
    });
    return () => controller.abort();
  }, [attempt, token]);

  useEffect(() => {
    if (noticeId === undefined && !orderId) {
      try { sessionStorage.setItem(queueKey(id), pageKey); }
      catch { /* The URL retains the current filters and page. */ }
    }
    const canonical = new URLSearchParams(params);
    for (const [key, value] of new URLSearchParams(pageKey)) canonical.set(key, value);
    if (!after) canonical.delete("after");
    if (canonical.toString() !== params.toString()) setParams(canonical, { replace: true, state });
  }, [id, noticeId, orderId, after, pageKey, params, setParams, state]);

  function goToPage(page: number, size: number) {
    const search = queueSearch(filter, page, size);
    if (!desktop && noticeId !== undefined) search.set("noticeId", noticeId);
    setParams(search);
  }

  function selectOrder(value: string, replace = false) {
    const search = new URLSearchParams(pageKey);
    if (noticeId !== undefined) search.set("noticeId", noticeId);
    search.set("selectedOrderId", value);
    setParams(search, { replace });
  }

  return <main className="club-claim-page gift-claim-page" data-mobile-queue={!desktop && !orderId && !selectedId || undefined} {...scroll}>
    <div className="gift-claim-content">
      <GiftBoardHeading clubName={club?.name} />
      <div className="gift-claim-content__body">
        {error ? <Alert type="error" showIcon title={error} action={<Button onClick={() => {
          setError("");
          setAttempt(value => value + 1);
        }}>重试</Button>} /> : club === undefined ? <Spin aria-label="加载俱乐部" /> : club ?
          <Orders desktop={desktop} phone={phone} noticeId={noticeId} legacyClaimPath={legacyClaimPath} orderId={orderId} selectedId={selectedId}
            filter={filter} pageKey={pageKey} pageSize={pageSize}
            onFilter={kind => setParams(queueSearch(kind, 1, pageSize))} onPage={goToPage} onReady={markReady} onSelect={selectOrder}
            onClearOrder={() => setParams(new URLSearchParams(pageKey), { replace: true })} />
          : <Empty description="当前账号尚无有效团员身份" />}
      </div>
    </div>
  </main>;
}

function Orders({ desktop, phone, orderId, selectedId, noticeId, legacyClaimPath, filter, pageKey, pageSize,
  onFilter, onPage, onReady, onSelect, onClearOrder }: {
  desktop: boolean;
  phone: boolean;
  orderId?: string;
  selectedId?: string;
  noticeId?: string;
  legacyClaimPath?: string;
  filter: GiftClaimFilter;
  pageKey: string;
  pageSize: number;
  onFilter: (kind: GiftClaimFilter) => void;
  onPage: (page: number, pageSize: number) => void;
  onReady: () => void;
  onSelect: (orderId: string, replace?: boolean) => void;
  onClearOrder: () => void;
}) {
  const { id, token } = useAuthSession();
  const { loggingOut } = useSessionActions();
  const { emit } = useEmitter();
  const prefix = `sky-club.employee.gift-claim.v1:${id}:`;
  const [loadedPage, setLoadedPage] = useState<PageResult>();
  const [loadedNotice, setLoadedNotice] = useState<NoticeResult>();
  const [loadedDetail, setLoadedDetail] = useState<DetailResult>();
  const [claimError, setClaimError] = useState("");
  const [target, setTarget] = useState<ClaimTarget>();
  const [restored] = useState(() => readPending(prefix));
  const [pending, setPending] = useState(restored);
  const [receipts, setReceipts] = useState<ClaimReceipt[]>([]);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const claimRequest = useRef<{ controller: AbortController; requestId: string }>(undefined);
  const mobileFeed = useGiftClaimFeed(!desktop && !orderId, filter, token, attempt);
  const mobilePosition = useRef<ListyScrollToConfig>(0);
  const [watchedMobile, setWatchedMobile] = useState<string[]>([]);
  const watchMobile = useCallback((ids: string[]) => {
    setWatchedMobile(previous => previous.length === ids.length && previous.every((id, index) => id === ids[index]) ? previous : ids);
  }, []);
  const pageResponse = desktop && loadedPage?.key === pageKey ? loadedPage : undefined;
  const page = pageResponse?.data;
  const queueLoading = desktop ? pageResponse?.attempt !== attempt : mobileFeed.loading;
  const queueError = desktop ? (queueLoading ? undefined : pageResponse?.error) : mobileFeed.error;
  const pageOrders = (desktop ? page?.items : mobileFeed.page?.items) ?? [];
  const noticeResponse = loadedNotice?.noticeId === noticeId ? loadedNotice : undefined;
  const noticeLoading = noticeId !== undefined && noticeResponse?.attempt !== attempt;
  const notice = noticeResponse?.data;
  const noticeError = noticeLoading ? undefined : noticeResponse?.error;
  const located = notice?.status === "gift_located" ? notice.order : undefined;
  const detailId = selectedId ?? orderId;
  const queuedOrder = pageOrders.find(order => order.id === detailId);
  const locatedOrder = located?.id === detailId ? located : undefined;
  const loadDetail = !!detailId && !queueLoading && !noticeLoading && !queuedOrder && !locatedOrder;
  const detailResponse = loadedDetail?.orderId === detailId ? loadedDetail : undefined;
  const detailLoading = !!detailId && !queuedOrder && !locatedOrder && (queueLoading || noticeLoading || detailResponse?.attempt !== attempt);
  const detailError = loadDetail && !detailLoading ? detailResponse?.error : undefined;
  const direct = !queuedOrder && !locatedOrder ? detailResponse?.data : undefined;
  const ready = !queueLoading && !noticeLoading && !detailLoading;

  useEffect(() => {
    if (ready) onReady();
  }, [ready, onReady]);

  useEffect(() => {
    setTarget(undefined);
  }, [detailId, noticeId, pageKey]);

  useEffect(() => { mobilePosition.current = 0; }, [filter]);

  useEffect(() => {
    if (noticeId === undefined) return;
    if (!orderIdPattern.test(noticeId)) {
      setLoadedNotice({ noticeId, attempt, data: { status: "missing" } });
      return;
    }
    const controller = new AbortController();
    const route = dispatchNoticeRoute(noticeId);
    employeeRequest<NoticeTarget>(`${route}/claim-board`, "GET", undefined, controller.signal)
      .then(result => {
        if (controller.signal.aborted || getAppToken("employee") !== token) return;
        setLoadedNotice({ noticeId, attempt, data: result });
        if (result.readAt !== null) return;
        void employeeRequest(`${route}/read`, "PATCH", undefined, controller.signal).then(() => {
          if (!controller.signal.aborted && getAppToken("employee") === token) {
            emit({ type: dispatchNoticeReadEvent, payload: noticeId });
          }
        }).catch(() => {});
      }).catch(err => {
        if (!controller.signal.aborted && getAppToken("employee") === token)
          setLoadedNotice({ noticeId, attempt, error: failure(err) });
      });
    return () => controller.abort();
  }, [noticeId, token, attempt, emit]);

  useEffect(() => {
    if (!desktop) return;
    const controller = new AbortController();
    employeeRequest<Page>(`${ordersRoute}?${pageKey}`, "GET", undefined, controller.signal).then(data => {
      if (!controller.signal.aborted && getAppToken("employee") === token) setLoadedPage({ key: pageKey, attempt, data });
    }).catch(err => {
      if (!controller.signal.aborted && getAppToken("employee") === token) setLoadedPage({ key: pageKey, attempt, error: failure(err) });
    });
    return () => controller.abort();
  }, [desktop, pageKey, attempt, token]);

  useEffect(() => {
    if (!loadDetail || !detailId) return;
    const controller = new AbortController();
    employeeRequest<GiftClaimOrder>(`${ordersRoute}/${encodeURIComponent(detailId)}`, "GET", undefined, controller.signal).then(data => {
      if (!controller.signal.aborted && getAppToken("employee") === token) setLoadedDetail({ orderId: detailId, attempt, data });
    }).catch(err => {
      if (!controller.signal.aborted && getAppToken("employee") === token) setLoadedDetail({ orderId: detailId, attempt, error: failure(err) });
    });
    return () => controller.abort();
  }, [loadDetail, detailId, attempt, token]);

  const forget = useCallback((entries: PendingClaim[]) => {
    for (const entry of entries) {
      try { sessionStorage.removeItem(pendingKey(prefix, entry)); } catch { /* Keep the current page usable. */ }
    }
    const requestIds = new Set(entries.map(entry => entry.input.requestId));
    setPending(current => current.filter(item => !requestIds.has(item.input.requestId)));
  }, [prefix]);

  const receive = useCallback((confirmed: ClaimReceipt[]) => {
    if (!confirmed.length) return;
    forget(confirmed);
    setReceipts(current => [...current.filter(item => !confirmed.some(entry => entry.input.requestId === item.input.requestId)), ...confirmed]);
    setAttempt(value => value + 1);
  }, [forget]);

  useEffect(() => {
    if (!restored.length) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    let disposed = false;
    void Promise.allSettled(restored.map(async entry => {
      const path = `${ordersRoute}/${entry.orderId}/receipts/${entry.input.requestId}`;
      const result = await employeeRequest<GiftClaimResult>(path, "GET", undefined, controller.signal);
      return { ...entry, result };
    })).then(results => {
      if (disposed || getAppToken("employee") !== token) return;
      receive(results.flatMap(result => result.status === "fulfilled" && result.value.input.requestId !== claimRequest.current?.requestId
        ? [result.value] : []));
    }).finally(() => window.clearTimeout(timeout));
    return () => {
      disposed = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [restored, token, receive]);

  useEffect(() => () => {
    claimRequest.current?.controller.abort();
    claimRequest.current = undefined;
  }, []);

  async function send(entry: PendingClaim) {
    if (claimRequest.current || loggingOut || getAppToken("employee") !== token) return;
    const controller = new AbortController();
    const request = { controller, requestId: entry.input.requestId };
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    claimRequest.current = request;
    setBusy(true);
    setClaimError("");
    try { sessionStorage.setItem(pendingKey(prefix, entry), JSON.stringify(entry)); } catch { /* Retain in page state. */ }
    setPending(current => current.some(item => item.input.requestId === entry.input.requestId) ? current : [...current, entry]);
    try {
      const result = await employeeRequest<GiftClaimResult>(
        `${ordersRoute}/${entry.orderId}`, "POST", entry.input, controller.signal,
      );
      if (claimRequest.current === request && getAppToken("employee") === token) receive([{ ...entry, result }]);
    } catch (err) {
      if (claimRequest.current !== request || getAppToken("employee") !== token) return;
      if (err instanceof RequestError && [400, 403, 404, 409].includes(err.status)) forget([entry]);
      setClaimError(failure(err));
      refresh();
    } finally {
      window.clearTimeout(timeout);
      if (claimRequest.current === request) {
        setBusy(false);
        claimRequest.current = undefined;
      }
    }
  }

  function submit({ dailyGiftTimes, actualReceivedHearts }: ClaimFields) {
    if (!target || !canClaim(target)) return;
    const input: ClaimInput = {
      requestId: crypto.randomUUID(),
      segmentIndex: target.segmentIndex,
      suborderId: target.suborderId,
      ...(target.offer ? { kind: "directed", offerId: target.offer.id } : { kind: "public", dailyGiftTimes }),
      ...(actualReceivedHearts == null ? {} : { actualReceivedHearts }),
    };
    setTarget(undefined);
    if (desktop && !detailId && noticeId === undefined) onSelect(target.orderId, true);
    void send({ orderId: target.orderId, input });
  }

  const refresh = useCallback(() => {
    setAttempt(value => value + 1);
  }, []);

  function applyFilters({ kind }: ClaimFilters) {
    if (queueSearch(kind, 1, pageSize).toString() === pageKey && noticeId === undefined) refresh();
    else onFilter(kind);
  }

  function canClaim(next: ClaimTarget) {
    return !busy && !loggingOut && !claimRequest.current && !queueLoading && !noticeLoading && !detailLoading &&
      !pending.some(entry => matchingAction(entry, next));
  }

  function select(next: ClaimTarget) {
    if (!canClaim(next)) return;
    setClaimError("");
    setReceipts([]);
    setTarget(next);
  }

  const pendingInView = !desktop && orderId ? pending.filter(entry => entry.orderId === orderId) : pending;
  const receiptsInView = !desktop && orderId ? receipts.filter(entry => entry.orderId === orderId) : receipts;
  const emptyDescription = filter === "directed" ? "暂无指定给你待确认的按次派单"
    : filter === "public" ? "暂无公开可抢的按次派单" : "暂无已派发的按次订单可接";
  const noticeOnPage = located && pageOrders.some(order => order.id === located.id);
  const noticeFirst = located ? [located, ...pageOrders.filter(order => order.id !== located.id)] : pageOrders;
  const summaries = desktop ? (noticeOnPage ? noticeFirst : pageOrders).map(summarizeGiftOrder) : [];
  const defaultSummary = summaries.find(summary => summary.directed > 0 || summary.available > 0) ?? summaries[0];
  const focusedOrder = detailId ? locatedOrder ?? queuedOrder ?? direct : located ?? (noticeLoading ? undefined : defaultSummary?.order);
  const separateOrders = [noticeOnPage ? undefined : located, direct].flatMap(order => order ? [summarizeGiftOrder(order)] : []);
  const mobileOrders = orderId ? (direct ? [direct] : []) : noticeFirst;
  const mobileFocus = detailId || noticeId ? focusedOrder : undefined;
  const shown = desktop ? focusedOrder : mobileFocus;
  const live = useGiftLive(id, token, [...(desktop ? pageOrders.map(item => item.id) : watchedMobile), ...(located ? [located.id] : []),
    ...(shown ? [shown.id] : [])], shown?.id, refresh);
  const pagination = page && <ListPagination page={page.page} pageSize={pageSize} total={page.total} onChange={onPage} label="按次派单分页" />;
  const renderOrder = (order: GiftClaimOrder) => <GiftLiveOrder key={order.id} order={order} live={live} userId={id} desktop={desktop}
    onLegacyClaim={(segment, dailyGiftTimes) => {
      select({ orderId: order.id, segmentIndex: segment.segmentIndex, suborderId: segment.suborderId, initialDaily: dailyGiftTimes,
        previousDaily: segment.myPublicRequestedDailyGiftTimes,
        myGiftTimes: segment.shares.reduce((sum, share) => sum + share.netGiftTimes, 0),
        availableDaily: segment.publicDailyGiftTimes, remainingGiftTimes: segment.publicRemainingGiftTimes });
    }}>
    {order.acceptingClaims !== false && !order.claimBlockReason && <DirectedClaimActions order={order} compact={desktop}
      canClaim={canClaim} onClaim={select} />}
  </GiftLiveOrder>;

  return <>
    {!desktop && !orderId ? phone ? <Suspense fallback={null}>
      <PhoneClaimFilters value={filter} onChange={kind => applyFilters({ kind })} onRefresh={refresh} refreshing={queueLoading} />
    </Suspense> : <ListFilterBar<ClaimFilters> label="筛选已发布派单" values={{ kind: filter }} defaults={defaultClaimFilters} fields={[
      { name: "kind", label: "派单范围", width: 144, control: <Select options={[...giftClaimFilters]} /> },
    ]} onSearch={applyFilters} onClear={() => applyFilters(defaultClaimFilters)} onRefresh={refresh} refreshing={queueLoading} /> : null}
    {(orderId || noticeId !== undefined || !desktop && selectedId) && <Flex gap="small" wrap>
      <Button onClick={onClearOrder}>返回接单列表</Button>
      {!desktop && orderId && <Button onClick={refresh} loading={detailLoading}>刷新派单</Button>}
    </Flex>}
    {(noticeId !== undefined && (noticeError || !notice || notice.status !== "gift_located") ||
      pendingInView.length > 0 || receiptsInView.length > 0 || claimError) && <div className="gift-claim-feedback">
      {noticeId !== undefined && (noticeError
        ? <Alert type="warning" showIcon title={noticeError} action={<Button onClick={refresh}>重试定位</Button>} />
        : !notice ? (!desktop && <Spin aria-label="定位派单" />)
          : notice.status !== "gift_located" && <Alert type="warning" showIcon
            title={notice.status === "stopped" ? notice.reason : noticeMessages[notice.status]}
            action={notice.status === "located" && legacyClaimPath
              ? <Link to={{ pathname: legacyClaimPath, search: new URLSearchParams({ noticeId }).toString() }}>打开这笔按颗派单</Link>
              : undefined} />)}
      {pendingInView.length > 0 && <Card size="small" title="待确认的领取">
        <Flex vertical gap="small">{pendingInView.map(entry => <Flex key={entry.input.requestId} justify="space-between" gap="small" wrap>
          <Typography.Text className="gift-claim-text-wrap">总订单 {entry.orderId} · 子订单 {entry.input.segmentIndex + 1} · {
            entry.input.kind === "public" ? `申报 ${entry.input.dailyGiftTimes} 次/日` : "定向承接"
          }</Typography.Text>
          <Button disabled={busy || loggingOut} onClick={() => void send(entry)}>重试本次领取</Button>
        </Flex>)}</Flex>
      </Card>}
      {receiptsInView.map(({ orderId: receiptOrder, input, result }) => <Alert key={input.requestId} showIcon
        type={result.giftTimes > 0 ? "success" : "info"}
        title={result.giftTimes > 0 ? `${input.kind === "directed" ? "承接成功" : "抢单成功"} · 最高 ${result.dailyGiftTimes} 次/日，共 ${result.giftTimes} 次` : "本子订单已无可领余量，本次分得 0 次"}
        description={<>
          <div className="gift-claim-text-wrap">总订单 {receiptOrder} · 子订单 {input.segmentIndex + 1} · 申报 {result.requestedDailyGiftTimes} 次/日
            {result.additionalRequestedDailyGiftTimes !== undefined ? ` · 本次新增申报 ${result.additionalRequestedDailyGiftTimes} 次/日` : ""}</div>
          <GiftSchedule schedule={result.schedule} />
        </>} />)}
      {claimError && <Alert type="error" showIcon title={claimError} />}
    </div>}
    {desktop ? <div className="gift-claim-layout">
      <GiftClaimQueue summaries={summaries} separateOrders={separateOrders} locatedId={located?.id} activeId={focusedOrder?.id}
        unread={live.chat.unread}
        total={page?.total} loading={queueLoading} error={queueError} emptyDescription={emptyDescription} filter={filter}
        onRefresh={refresh} onSelect={onSelect} onFilter={onFilter}>{pagination}</GiftClaimQueue>
      {focusedOrder && !detailError ? renderOrder(focusedOrder) : <>
        <section className="gift-live-center gift-claim-panel-status" aria-label="派单详情">
          {detailError ? <Alert type="error" showIcon title={detailError} action={<Button onClick={refresh}>重试</Button>} />
            : detailLoading || queueLoading || noticeLoading ? <Spin aria-label="加载派单详情" />
            : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无派单详情" />}
        </section>
        <aside className="gift-live-candidates" aria-label="接单候选人">
          <h3>接单候选人</h3>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无候选人" />
        </aside>
      </>}
    </div> : <>
      {queueError || detailError ? <Alert type="error" showIcon title={queueError ?? detailError} action={<Button onClick={refresh}>重试</Button>} />
        : ((!mobileFeed.page && queueLoading) || (!direct && detailLoading)) ? <Spin aria-label="加载接单列表" />
        : !mobileOrders.length && <Empty description={emptyDescription} />}
      {mobileFocus ? <div className="gift-live-mobile">{renderOrder(mobileFocus)}</div> :
        mobileOrders.length ? <GiftClaimMobileList key={filter} orders={mobileOrders} unread={live.chat.unread}
          onSelect={onSelect} onWatch={watchMobile} position={mobilePosition} hasMore={!!mobileFeed.page?.nextCursor}
          refreshing={queueLoading} loadingMore={mobileFeed.loadingMore} error={mobileFeed.moreError}
          onLoadMore={() => void mobileFeed.loadMore()} /> : null}
    </>}
    <Modal open={!!target} destroyOnHidden title={target?.offer ? "确认承接指定份额" : target?.previousDaily ? "提高申报日量" : "申报每日赠送次数"} footer={null}
      onCancel={() => !busy && setTarget(undefined)}>
      {target && <Form layout="vertical" initialValues={{ dailyGiftTimes: target.initialDaily }} onFinish={submit} key={target.offer?.id ?? target.segmentIndex}>
        {target.offer ? <>
          <p>子订单 {target.segmentIndex + 1} · 指定承接 {target.offer.giftTimes} 次</p>
          <GiftSchedule schedule={target.offer.schedule} />
        </> : <>
          <p>子订单 {target.segmentIndex + 1} · 当前公开待领 {target.remainingGiftTimes} 次，剩余最高 {target.availableDaily} 次/日。</p>
          {target.previousDaily ? <p>此前申报 {target.previousDaily} 次/日，当前承接 {target.myGiftTimes} 次。提高后只按新增的日量分配。</p> : null}
          <Form.Item name="dailyGiftTimes" label={target.previousDaily ? "提高后的每日总量（次/日）" : "每日可赠送（次/日）"}
            rules={[{ required: true, type: "integer", min: (target.previousDaily ?? 0) + 1, max: Number.MAX_SAFE_INTEGER }]}>
            <InputNumber min={(target.previousDaily ?? 0) + 1} precision={0} />
          </Form.Item>
        </>}
        <details><summary>记录接单时实际实收爱心（选填）</summary>
          <Form.Item name="actualReceivedHearts" label="接单实际实收爱心（颗）"
            rules={[{ type: "integer", min: 0, max: Number.MAX_SAFE_INTEGER }]}>
            <InputNumber min={0} precision={0} />
          </Form.Item>
        </details>
        <Button type="primary" htmlType="submit" loading={busy} disabled={!canClaim(target)}>
          {target.offer ? "确认承接" : target.previousDaily ? "确认提高日量" : "提交抢单"}
        </Button>
      </Form>}
    </Modal>
  </>;
}
