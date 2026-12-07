import { useEffect, useRef, useState } from "react";
import { Alert, Button, Empty, Input, InputNumber, Modal, Popover, Tag, Tooltip } from "antd";
import { ArrowUpOutlined, CloseOutlined, PlusOutlined } from "@ant-design/icons";
import { io, type Socket } from "socket.io-client";
import { formatCentsAsYuan, type GiftClaimOrder } from "@sky-club/common";
import { employeeRequest } from "#/service/request";

type Message = { id: string; messageId: string; kind: "text" | "image"; content: string; userId: string; nickname: string; time: number };
type Chat = { messages: Message[]; unread: Record<string, number> };
type Candidate = { userId: string; nickname: string | null; selected: boolean; dailyGiftTimes: number; awardedDaily?: number; awardedTotal?: number };
type Selection = { revision: number; segments: { index: number; suborderId?: string; claimBlockReason?: string; locked: boolean; confirmed: boolean; closed: boolean; capacity: number; applicants: Candidate[] }[] };

const emptyChat = (): Chat => ({ messages: [], unread: {} });
let chatDatabase: Promise<IDBDatabase> | undefined;

function openChatDatabase() {
  chatDatabase ??= new Promise((resolve, reject) => {
    const request = indexedDB.open("sky-club-gift-chat", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("accounts");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return chatDatabase;
}

async function readOrWriteChat(key: string, update?: (current: Chat) => Chat) {
  const database = await openChatDatabase();
  return new Promise<Chat>((resolve, reject) => {
    const tx = database.transaction("accounts", update ? "readwrite" : "readonly");
    const store = tx.objectStore("accounts");
    const request = store.get(key);
    let latest: Chat;
    request.onsuccess = () => {
      const current: Chat = request.result ?? emptyChat();
      latest = update ? update(current) : current;
      if (latest !== current) store.put(latest, key);
    };
    tx.oncomplete = () => resolve(latest);
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

function ask<T>(socket: Socket | undefined, event: string, payload: object): Promise<T> {
  if (!socket?.connected) return Promise.reject(new Error("实时连接未就绪，请稍后重试"));
  return socket.timeout(10000).emitWithAck(event, payload).then((result: { data: T; error?: string }) => {
    if (result.error) throw new Error(result.error);
    return result.data;
  });
}

export function useGiftLive(userId: string, token: string, ids: string[], focused: string | undefined, onChanged: () => void) {
  const key = `sky-club.gift-chat.v1:${userId}`;
  const [chat, setChat] = useState(emptyChat);
  const chatRef = useRef(chat);
  const volatile = useRef(false);
  const [storageError, setStorageError] = useState(false);
  const [connection, setConnection] = useState<{ socket: Socket; ready: boolean }>();
  const [revision, setRevision] = useState(0);
  const [joined, setJoined] = useState<string[]>([]);
  const idsKey = [...new Set(ids)].sort().join(",");
  const active = useRef(focused);

  function renderChat(next: Chat) {
    chatRef.current = next;
    setChat(next);
  }

  const sync = useRef<BroadcastChannel>(undefined);
  useEffect(() => {
    let cancelled = false;
    const update = () => void readOrWriteChat(key).then(next => {
      if (!cancelled && !volatile.current) renderChat(next);
    }, () => { if (!cancelled) setStorageError(true); });
    update();
    const channel = typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(key);
    sync.current = channel;
    channel?.addEventListener("message", update);
    return () => { cancelled = true; channel?.close(); sync.current = undefined; };
  }, [key]);

  function persist(update: (current: Chat) => Chat) {
    if (volatile.current) { renderChat(update(chatRef.current)); return; }
    void readOrWriteChat(key, update).then(next => {
      renderChat(next);
      sync.current?.postMessage("changed");
    }, () => {
      volatile.current = true;
      setStorageError(true);
      renderChat(update(chatRef.current));
    });
  }

  useEffect(() => {
    active.current = focused;
    const markRead = () => {
      if (document.visibilityState !== "visible" || !focused) return;
      persist(now => now.unread[focused] ? { ...now, unread: { ...now.unread, [focused]: 0 } } : now);
    };
    markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [focused, key]);

  useEffect(() => {
    const base = import.meta.env.VITE_APP_API_BASE_URL || "/api";
    const url = new URL(base, window.location.origin);
    const socket = io(url.origin, { path: url.pathname.replace(/\/$/, "") + "/gift-live", auth: { token }, transports: ["websocket"] });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; setRevision(value => value + 1); onChanged(); }, 180);
    };
    socket.on("connect", () => { setConnection({ socket, ready: true }); changed(); });
    socket.on("disconnect", () => { setJoined([]); setConnection({ socket, ready: false }); });
    socket.on("gift:changed", changed);
    socket.on("gift:room-left", (id: string) => setJoined(current => current.filter(item => item !== id)));
    socket.on("gift:message", (message: Message) => {
      const seen = active.current === message.id && document.visibilityState === "visible";
      persist(now => {
        if (now.messages.some(item => item.id === message.id && item.messageId === message.messageId && item.userId === message.userId)) {
          return seen && now.unread[message.id] ? { ...now, unread: { ...now.unread, [message.id]: 0 } } : now;
        }
        const messages = [...now.messages, message].slice(-300);
        let size = messages.reduce((sum, item) => sum + item.content.length + 250, 0);
        while (size > 2_000_000 && messages.length > 1) size -= messages.shift()!.content.length + 250;
        const unread = { ...now.unread };
        if (message.userId !== userId && !seen) unread[message.id] = (unread[message.id] ?? 0) + 1;
        return { messages, unread };
      });
    });
    return () => { clearTimeout(timer); socket.removeAllListeners(); socket.disconnect(); };
  }, [key, onChanged, token, userId]);

  useEffect(() => {
    if (!connection?.ready) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const watch = () => void ask<string[]>(connection.socket, "gift:watch", { ids: idsKey ? idsKey.split(",") : [] })
      .then(value => { if (!cancelled) setJoined(value); }, () => { if (!cancelled) retry = setTimeout(watch, 1000); });
    watch();
    return () => { cancelled = true; clearTimeout(retry); };
  }, [connection, idsKey, revision]);

  return { socket: connection?.ready ? connection.socket : undefined, revision, joined, chat, storageError };
}

type Live = ReturnType<typeof useGiftLive>;

function GiftTerms({ segments, numbered }: { segments: GiftClaimOrder["segments"]; numbered: boolean }) {
  return <div className="gift-live-terms" aria-label="送心约定">
    {segments.map(item => <div className="gift-live-terms__segment" key={item.suborderId ?? item.segmentIndex}>
      {numbered && <div className="gift-live-terms__section">子订单 {item.segmentIndex + 1}
        {item.agreedGiftTimes === undefined ? "" : ` · 共 ${item.agreedGiftTimes} 次`}</div>}
      <dl className="gift-live-terms__facts">
        <div><dt>日出要求</dt><dd>{item.agreedDailyGiftTimes ?? "—"} <small>次/日</small></dd></div>
        <div><dt>送心报酬</dt><dd>{item.wageCents === undefined ? "—" : `¥${formatCentsAsYuan(item.wageCents)}`} <small>/次</small></dd></div>
        <div className="gift-live-terms__window"><dt>预计周期</dt><dd>
          <time dateTime={item.startDate}>{item.startDate}</time><span>至</span><time dateTime={item.endDate}>{item.endDate}</time>
        </dd></div>
      </dl>
    </div>)}
  </div>;
}

export function GiftLiveOrder({ order, live, userId, desktop, onLegacyClaim, children }: {
  order: GiftClaimOrder; live: Live; userId: string; desktop: boolean;
  onLegacyClaim: (segment: GiftClaimOrder["segments"][number], daily: number) => void; children: React.ReactNode;
}) {
  const [detailSnapshot, setDetailSnapshot] = useState<{ revision: number; data?: GiftClaimOrder }>();
  const detail = detailSnapshot?.data;
  const [selection, setSelection] = useState<Selection>();
  const [selectionError, setSelectionError] = useState("");
  const [selectionAttempt, setSelectionAttempt] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [daily, setDaily] = useState<Record<number, number | null>>({});
  const [received, setReceived] = useState<Record<number, number | null>>({});
  const [part, setPart] = useState<number>();
  const [termsOpen, setTermsOpen] = useState(false);
  const operation = useRef<{ fingerprint: string; requestId: string }>(undefined);
  const id = order.id;
  const { revision, socket } = live;
  useEffect(() => {
    const controller = new AbortController();
    void employeeRequest<GiftClaimOrder>(`club/gift-claims/${id}`, "GET", undefined, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) setDetailSnapshot({ revision, data });
      }, () => {
        if (!controller.signal.aborted) setDetailSnapshot({ revision });
      });
    return () => controller.abort();
  }, [id, revision]);

  const publicParts = (detail ?? order).segments.filter(segment => segment.openToClaim);
  const index = publicParts.some(segment => segment.segmentIndex === part) ? part!
    : (publicParts.find(segment => segment.acceptingClaims !== false && segment.publicRemainingGiftTimes > 0) ?? publicParts[0])?.segmentIndex;
  const segment = publicParts.find(item => item.segmentIndex === index);
  const hasAssignment = segment?.shares.some(share => share.netGiftTimes > 0);
  const state = selection?.segments.find(item => segment?.suborderId && item.suborderId ? item.suborderId === segment.suborderId : item.index === index);
  const remaining = state ? state.capacity - state.applicants.reduce((total, applicant) => total + (applicant.awardedTotal ?? 0), 0) : 0;
  const mine = state?.applicants.find(applicant => applicant.userId === userId);
  const isManual = order.manualSelection === true;
  const dispatcher = order.isDispatcher === true;
  const summarizedSegment = order.segments.find(item => item.segmentIndex === index);
  const confirmed = !!(state?.confirmed || summarizedSegment?.confirmed || segment?.confirmed);
  const currentDetail = detailSnapshot?.revision === revision ? detail : undefined;
  const currentSegment = currentDetail ? segment : summarizedSegment ?? segment;
  const readOnly = confirmed || (currentDetail ?? order).acceptingClaims === false || currentSegment?.acceptingClaims === false || currentSegment?.publicRemainingGiftTimes === 0;
  const selectionSocket = readOnly || !detail ? undefined : socket;
  const selectionRevision = readOnly ? 0 : revision;
  const canLoadSelection = readOnly || detailSnapshot?.revision === revision;

  useEffect(() => {
    if (index === undefined || !isManual || !canLoadSelection) return;
    const controller = new AbortController();
    setSelectionError("");
    const request = selectionSocket
      ? ask<Selection>(selectionSocket, "gift:view", { id })
      : employeeRequest<Selection>(`club/gift-claims/${id}/candidates`, "GET", undefined, controller.signal);
    void request.then(data => {
      if (!controller.signal.aborted) setSelection(current => !current || data.revision >= current.revision ? data : current);
    }, () => { if (!controller.signal.aborted) setSelectionError("候选名单读取失败"); });
    return () => controller.abort();
  }, [id, index, isManual, canLoadSelection, selectionSocket, selectionRevision, selectionAttempt]);

  async function act(command: object) {
    if (pending || readOnly || state?.locked || index === undefined) return;
    const selector = segment?.suborderId ? { suborderId: segment.suborderId } : { index };
    const fingerprint = JSON.stringify([selector, command]);
    if (operation.current?.fingerprint !== fingerprint) operation.current = { fingerprint, requestId: crypto.randomUUID() };
    setPending(true);
    setError("");
    try {
      const data = await ask<Selection>(socket, "gift:select", { id, ...selector, ...command, requestId: operation.current.requestId });
      setSelection(current => !current || data.revision >= current.revision ? data : current);
      operation.current = undefined;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作未完成");
      await employeeRequest<Selection>(`club/gift-claims/${id}/candidates`)
        .then(data => setSelection(current => !current || data.revision >= current.revision ? data : current), () => {});
    }
    finally { setPending(false); }
  }

  const amount = index === undefined ? null : daily[index];
  const visibleOrder = detail ?? order;
  const specialRequirements = visibleOrder.specialRequirements?.trim();
  const multipleSegments = visibleOrder.segments.length > 1;
  const compactTerms = desktop && multipleSegments;
  const terms = compactTerms ? [segment ?? visibleOrder.segments[0]] : visibleOrder.segments;
  const observedHeartsInput = segment && <InputNumber aria-label="接单实际实收爱心（颗）" min={0} max={Number.MAX_SAFE_INTEGER} precision={0}
    value={received[segment.segmentIndex]} onChange={value => setReceived(current => ({ ...current, [segment.segmentIndex]: value }))} />;
  return <>
    <section className="gift-live-center" aria-label="派单详情">
      <header className="gift-live-summary">
        <div className="gift-live-summary__heading">
          <h2>{order.requestedGiftTimes} <span>次送心</span>
            {order.promotionalGiftTimes ? <small>另赠 {order.promotionalGiftTimes} 次</small> : null}
          </h2>
          {confirmed && <Tag color="blue">{state?.confirmed && mine?.selected ? `分配已确认 · 你获分日 ${mine.awardedDaily ?? 0}` : "分配已确认"}</Tag>}
          {desktop && <Button className="gift-live-summary__details" data-multiple={compactTerms || undefined}
            type="link" size="small" onClick={() => setTermsOpen(true)}>{compactTerms ? "查看全部子订单" : "查看订单约定"}</Button>}
        </div>
        <dl className="gift-live-summary__people">
          <div><dt>派单人</dt><dd>{detail?.dispatcherNickname || order.dispatcherUserId}</dd></div>
          <div><dt>老板</dt><dd>{visibleOrder.customerNickname ?? (detail ? "未填写昵称" : "—")}</dd></div>
        </dl>
        {terms.length > 0 && <GiftTerms segments={terms} numbered={multipleSegments} />}
        {termsOpen && desktop && <Modal open title="订单约定" footer={null} onCancel={() => setTermsOpen(false)}
          styles={{ body: { maxHeight: "65dvh", overflowY: "auto" } }}>
          <GiftTerms segments={visibleOrder.segments} numbered={multipleSegments} />
          {specialRequirements && <dl className="gift-live-summary__requirements"><dt>特殊要求</dt><dd>{specialRequirements}</dd></dl>}
        </Modal>}
        {specialRequirements && <dl className="gift-live-summary__requirements">
          <dt>特殊要求</dt>
          <dd>{desktop ? <Tooltip title={specialRequirements} trigger={["hover", "focus"]}>
            <Tag color="gold" tabIndex={0}>{specialRequirements}</Tag>
          </Tooltip> : <Tag color="gold">{specialRequirements}</Tag>}</dd>
        </dl>}
        {publicParts.length > 1 && <p><label>公开抢单的子订单 <select value={index} onChange={event => setPart(Number(event.target.value))}>
          {publicParts.map(item => <option key={item.suborderId ?? item.segmentIndex} value={item.segmentIndex}>子订单 {item.segmentIndex + 1}</option>)}
        </select></label></p>}
        {currentSegment?.claimBlockReason && <p role="status">{currentSegment.claimBlockReason}</p>}
        {segment && !readOnly && segment.publicRemainingGiftTimes > 0 && !order.claimBlockReason && (isManual ? state && !state.locked : true) &&
          <form className="gift-live-apply" onSubmit={event => {
            event.preventDefault();
            if (!Number.isSafeInteger(amount) || !amount || amount <= (isManual ? 0 : segment.myPublicRequestedDailyGiftTimes ?? 0)) return;
            if (isManual) void act({ action: "apply", dailyGiftTimes: amount, actualReceivedHearts: received[segment.segmentIndex] ?? undefined });
            else onLegacyClaim(segment, amount);
          }}>
            {mine ? <Tag color="blue">已报日 {mine.dailyGiftTimes}，等待派单确认</Tag> : <>
              <InputNumber aria-label={isManual && hasAssignment ? "每日可额外送的次数" : "每日可送次数"}
                placeholder={isManual && hasAssignment ? "额外日量" : "报日量"} min={1} precision={0} value={amount}
                onChange={value => setDaily(current => ({ ...current, [segment.segmentIndex]: value }))} />
              <Button type="primary" htmlType="submit" disabled={!amount || pending || (isManual && !socket)}>抢单</Button>
              {isManual && (desktop ? <Popover title="接单实际实收爱心（颗）" trigger="click" content={observedHeartsInput}>
                <Button type="text" size="small">接单观察（选填）</Button>
              </Popover> : <details><summary>接单观察（选填）</summary>{observedHeartsInput}</details>)}
            </>}
          </form>}
        {error && <Alert type="error" showIcon title={error} />}
        {children}
      </header>
      <GiftChat id={id} live={live} userId={userId} />
    </section>
    <aside className="gift-live-candidates" aria-label="接单候选人">
      <h3>接单候选人</h3>
      {publicParts.length > 1 && index !== undefined && <p>子订单 {index + 1}</p>}
      {selectionError ? <Alert type="warning" title={selectionError}
        action={<Button size="small" onClick={() => setSelectionAttempt(value => value + 1)}>重试</Button>} />
      : isManual && state && (!confirmed || state.confirmed) ? <>
        {state.locked && <p>{confirmed ? "分配已确认" : state.claimBlockReason ?? (state.closed ? "接单已关闭" : "没有待分配的公开份额")}</p>}
        {state.applicants.length ? <ol role="list">{state.applicants.map((applicant, position) => {
          const unavailable = readOnly || state.locked || (!applicant.selected && remaining === 0);
          const content = <>
            <span className="gift-live-candidate__name">{applicant.nickname || applicant.userId}</span>
            <span className="gift-live-candidate__amount">
              报 {applicant.dailyGiftTimes}{applicant.awardedDaily !== undefined ? ` / 分 ${applicant.awardedDaily}` : ""}
            </span>
          </>;
          return <li className="gift-live-candidate-row" key={applicant.userId} data-selected={applicant.selected} data-unavailable={unavailable}>
            <span className="gift-live-candidate__rank" aria-hidden="true">{position + 1}</span>
            {dispatcher ? <button className="gift-live-candidate" type="button" aria-pressed={applicant.selected}
              disabled={pending || !socket || unavailable}
              onClick={() => void act({ action: "select", userId: applicant.userId, selected: !applicant.selected, revision: selection!.revision })}>
              {content}
            </button> : <div className="gift-live-candidate">{content}{applicant.selected && <span className="gift-live-candidate__status">已选</span>}</div>}
          </li>;
        })}</ol> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无人报数" />}
        {dispatcher && !readOnly && !state.locked && <div className="gift-live-actions">
          <Button disabled={pending || !socket || !state.applicants.length} onClick={() => void act({ action: "auto", revision: selection!.revision })}>按顺序选够</Button>
          <Button type="primary" disabled={pending || !socket || remaining > 0 || !state.applicants.some(item => item.selected)}
            onClick={() => void act({ action: "confirm", revision: selection!.revision })}>确认分配</Button>
        </div>}
      </> : <p>{!publicParts.length ? "本单暂无公开份额" : isManual ? "正在读取候选名单…" : "本单尚未启用候选分配。"}</p>}
    </aside>
  </>;
}

function GiftChat({ id, live, userId }: { id: string; live: Live; userId: string }) {
  const [draft, setDraft] = useState("");
  const [picture, setPicture] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<{ content: string; messageId: string }>(undefined);
  const composing = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const messages = live.chat.messages.filter(message => message.id === id);
  const ready = !!live.socket && live.joined.includes(id);
  useEffect(() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; }, [messages.at(-1)?.messageId]);

  async function send() {
    const content = picture || draft.trim();
    if (!ready || !content || sending) return;
    if (request.current?.content !== content) request.current = { content, messageId: crypto.randomUUID() };
    setSending(true);
    setError("");
    try {
      await ask(live.socket, "gift:chat", { id, kind: picture ? "image" : "text", ...request.current });
      if (picture) setPicture(""); else setDraft("");
      request.current = undefined;
    } catch { setError("发送未确认，请重试"); }
    finally { setSending(false); }
  }

  return <section className="gift-live-chat" aria-label="聊天沟通">
    <header><h3>聊天沟通</h3>{!ready && <small>实时聊天连接中</small>}</header>
    <div className="gift-live-messages" ref={scroll} role="log">
      <div className="gift-live-messages__content">
        {!messages.length && <p className="gift-live-empty">暂无消息</p>}
        {messages.map(message => <div className="gift-live-message" key={`${message.userId}:${message.messageId}`} data-mine={message.userId === userId}>
          <small>{message.nickname} · {new Date(message.time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</small>
          {message.kind === "image" ? <img src={message.content} alt="聊天图片" loading="lazy" /> : <p>{message.content}</p>}
        </div>)}
      </div>
    </div>
    <form className="gift-live-compose" onSubmit={event => { event.preventDefault(); void send(); }}>
      {live.storageError && <small role="status">浏览器存储不可用，刷新后可能丢失本地记录。</small>}
      {error && <small role="alert">{error}</small>}
      <div className="gift-live-composer">
        {picture ? <div className="gift-live-composer__preview">
          <img src={picture} alt="待发送图片" />
          <Button type="text" shape="circle" icon={<CloseOutlined />} aria-label="移除图片" title="移除图片"
            disabled={sending} onClick={() => setPicture("")} />
        </div> :
          <Input.TextArea className="gift-live-composer__input" variant="borderless" placeholder="输入消息…" aria-label="聊天消息"
            value={draft} maxLength={2000} autoSize={{ minRows: 2, maxRows: 5 }}
            disabled={sending} onChange={event => setDraft(event.target.value)}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={event => {
              if (event.key !== "Enter" || event.shiftKey || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
              event.preventDefault(); void send();
            }} />}
        <div className="gift-live-composer__toolbar">
          <label className="gift-live-attach" title="添加图片"><PlusOutlined aria-hidden="true" /><input aria-label="选择聊天图片" type="file" accept="image/png,image/jpeg,image/webp" disabled={sending}
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              if (file.size > 500_000 || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
                setError("请选择 500 KB 以内的 PNG、JPEG 或 WebP 图片");
                return;
              }
              const reader = new FileReader();
              reader.onload = () => { if (typeof reader.result === "string") { setPicture(reader.result); setError(""); } };
              reader.onerror = () => setError("无法读取图片");
              reader.readAsDataURL(file);
            }} /></label>
          <Button className="gift-live-composer__send" type="primary" htmlType="submit" shape="circle" icon={<ArrowUpOutlined />}
            aria-label="发送" title="发送" loading={sending} disabled={!ready || (!picture && !draft.trim())} />
        </div>
      </div>
    </form>
  </section>;
}
