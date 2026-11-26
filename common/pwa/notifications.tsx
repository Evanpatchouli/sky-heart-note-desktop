import { useEffect, useRef, useState, type ReactNode } from "react";
import { Select } from "antd";
import { getAppToken, RequestError, type WebApp } from "../web-auth/api";
import NotificationPush from "./notification-push";
import { notificationRequest } from "./notification-request";
import { DEFAULT_PAGE_SIZE, lastPage, ListPagination } from "../pagination";
import { ListFilterBar } from "../list-filters";
import "./notifications.css";

export { notificationRequest };

export interface InboxNotice {
  id: string;
  title: string;
  body?: string;
  type: "normal" | "important";
  target: "inbox" | "claim-board" | "client-order-assigned";
  href: string | null;
  orderId?: string;
  publishedAt: string;
  readAt: string | null;
}

type NoticePage = { items: InboxNotice[]; hasUnread: boolean; total: number };
type NoticeFilters = { kind: InboxNotice["type"] | "" };
const kindOptions = [
  { value: "", label: "全部通知类型" },
  { value: "important", label: "重要通知" },
  { value: "normal", label: "普通通知" },
];
const objectId = /^[0-9a-f]{24}$/i;
export const notificationReadEvent = "sky-club:notification-read";
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

export function NotificationBell({ app, token, icon, className }: {
  app: WebApp; token: string; icon?: ReactNode; className?: string;
}) {
  const query = new URLSearchParams(location.search);
  const linkedId = query.get("noticeId");
  const hasLink = query.get("notifications") === "1" || location.pathname === "/" && !!linkedId;
  const [open, setOpen] = useState(() => hasLink);
  const [selectedId, setSelectedId] = useState(() => hasLink && linkedId && objectId.test(linkedId) ? linkedId : "");
  const [selected, setSelected] = useState<InboxNotice>();
  const [page, setPage] = useState<NoticePage>();
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [kind, setKind] = useState<NoticeFilters["kind"]>("");
  const [refresh, setRefresh] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [unread, setUnread] = useState(false);
  const [error, setError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [marking, setMarking] = useState("");
  const [markError, setMarkError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    else if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  useEffect(() => {
    let request: AbortController | undefined;
    const load = () => {
      if (document.visibilityState === "hidden" || getAppToken(app) !== token) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const query = open ? new URLSearchParams({ page: String(pageNumber), pageSize: String(pageSize) })
        : new URLSearchParams({ limit: "1" });
      if (open && kind) query.set("kind", kind);
      notificationRequest<NoticePage>(app, token, "notifications?" + query, "GET", undefined, controller.signal)
        .then(data => {
          if (controller.signal.aborted || getAppToken(app) !== token) return;
          setUnread(data.hasUnread);
          if (open) {
            const end = lastPage(data.total, pageSize);
            if (pageNumber > end) setPageNumber(end);
            else { setPage(data); setError(""); }
          }
        }).catch(err => {
          if (open && !controller.signal.aborted && getAppToken(app) === token) setError(message(err, "通知加载失败"));
        }).finally(() => {
          if (open && !controller.signal.aborted && getAppToken(app) === token) setRefreshing(false);
        });
    };
    load();
    const timer = window.setInterval(load, 30_000);
    document.addEventListener("visibilitychange", load);
    window.addEventListener("focus", load);
    window.addEventListener(notificationReadEvent, load);
    return () => {
      request?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
      window.removeEventListener("focus", load);
      window.removeEventListener(notificationReadEvent, load);
    };
  }, [app, token, open, pageNumber, pageSize, kind, refresh]);

  useEffect(() => {
    if (!open || !selectedId) return;
    const controller = new AbortController();
    notificationRequest<InboxNotice>(app, token, "notifications/" + selectedId, "GET", undefined, controller.signal)
      .then(data => {
        if (!controller.signal.aborted && getAppToken(app) === token) { setSelected(data); setDetailError(""); }
      }).catch(err => {
        if (!controller.signal.aborted && getAppToken(app) === token) {
          setDetailError(message(err, "通知详情加载失败"));
        }
      });
    return () => controller.abort();
  }, [app, token, open, selectedId, refresh]);

  function changePage(next: number, size: number) {
    setPageNumber(next);
    setPageSize(size);
    setPage(undefined);
    reload();
  }

  function reload() {
    setRefreshing(true);
    setError("");
    setRefresh(value => value + 1);
  }

  function changeKind(next: NoticeFilters["kind"]) {
    setKind(next);
    changePage(1, pageSize);
  }

  async function markRead(notice: InboxNotice) {
    setMarking(notice.id);
    setMarkError("");
    try {
      await notificationRequest(app, token, `notifications/${notice.id}/read`, "PATCH");
      if (getAppToken(app) !== token) return;
      if (selectedId === notice.id && notice.type === "normal") {
        setSelected(undefined);
        setSelectedId("");
      }
      setRefresh(value => value + 1);
    } catch (err) {
      if (getAppToken(app) === token) setMarkError(message(err, "标记已读失败"));
    } finally {
      setMarking("");
    }
  }

  function close() {
    setOpen(false);
    setSelectedId("");
    setSelected(undefined);
    setDetailError("");
    if (hasLink) {
      query.delete("noticeId");
      query.delete("notifications");
      const search = query.size ? "?" + query : "";
      window.history.replaceState(window.history.state, "", window.location.pathname + search + window.location.hash);
    }
    button.current?.focus();
  }

  function noticeRow(notice: InboxNotice) {
    return <>
      <div className="sky-notice-summary">
        <strong>{notice.title}</strong>
        {notice.type === "important" ? <span className="sky-notice-priority">重要</span> : null}
        <span>{notice.readAt ? "已读" : "未读"}</span>
      </div>
      {notice.body ? <p>{notice.body}</p> : null}
      {notice.orderId ? <code>{notice.orderId}</code> : null}
      <time dateTime={notice.publishedAt}>{date.format(new Date(notice.publishedAt))}</time>
      <div className="sky-notice-actions">
        {notice.href ? <a href={notice.href}>{notice.target === "claim-board" ? "前往接单区" : "前往派单准备"}</a> : null}
        {notice.readAt === null ? <button type="button" disabled={!!marking} onClick={() => void markRead(notice)}>标为已读</button> : null}
      </div>
    </>;
  }

  const label = unread ? "通知，有未读" : "通知";
  return <>
    <button type="button" ref={button} className={["sky-notice-bell", className].filter(Boolean).join(" ")}
      aria-haspopup="dialog" aria-expanded={open} aria-label={label}
      onClick={() => { changePage(1, pageSize); setOpen(true); }}>
      {icon ?? "通知"}{unread ? <span aria-hidden="true" className="sky-notice-dot" /> : null}
    </button>
    <dialog ref={dialog} className="sky-notice-dialog" aria-label="通知" onClose={close}>
      <div className="sky-notice-dialog-heading">
        <h2>通知</h2>
        <button type="button" onClick={() => dialog.current?.close()}>关闭</button>
      </div>
      <NotificationPush app={app} token={token} open={open} />
      {selected ? <article aria-label="打开的通知" className="sky-notice-selected">{noticeRow(selected)}</article> : null}
      {detailError ? <p role="alert">{detailError}</p> : null}
      {markError ? <p role="alert">{markError}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <ListFilterBar<NoticeFilters> label="通知筛选" values={{ kind }} defaults={{ kind: "" }}
        fields={[{ name: "kind", label: "通知类型", width: 148, control: <Select options={kindOptions} /> }]}
        onSearch={({ kind }) => changeKind(kind)} onClear={() => changeKind("")} onRefresh={reload} refreshing={refreshing} />
      {page ? page.items.length ? <ul className="sky-notice-list">
        {page.items.filter(notice => notice.id !== selected?.id).map(notice => <li key={notice.id}>{noticeRow(notice)}</li>)}
      </ul> : <p>暂无通知。</p> : !error ? <p role="status">正在加载通知…</p> : null}
      {page && <ListPagination label="通知分页" page={pageNumber} pageSize={pageSize} total={page.total} onChange={changePage} />}
    </dialog>
  </>;
}

function message(error: unknown, fallback: string) {
  return error instanceof RequestError ? error.message : fallback;
}
