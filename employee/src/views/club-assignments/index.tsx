import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { AppstoreOutlined, ArrowLeftOutlined, BarsOutlined, CalendarOutlined, OrderedListOutlined, TableOutlined } from "@ant-design/icons";
import { Alert, Button, Empty, Flex, Input, Select, Spin } from "antd";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { RequestError, useAuthSession } from "@sky-club/common/web-auth";
import { DEFAULT_PAGE_SIZE, ListPagination } from "@sky-club/common/pagination";
import { ListFilterBar, type ListFilterField } from "@sky-club/common/list-filters";
import Header from "#/components/Header";
import { employeeRequest } from "#/service/request";
import { useWorkspaceScroll } from "../workspace-scroll";
import AssignmentDetail from "./assignment-detail";
import { AssignmentDates, businessToday } from "./date-views";
import PersonalScheduleDialog from "./personal-schedule";
import { AssignmentKanban, AssignmentList, AssignmentTable, assignmentSortColumns, type TableSort } from "./record-views";
import { type AssignmentRow, type PersonalSchedule, type ScheduleDates, assignmentStatuses, requestMessage } from "./types";
import "./assignments.css";

type Club = { name: string };
type OrderPage = {
  items: AssignmentRow[];
  total: number;
  summary: { allOrders: number; accepted: string; delivered: string; hearts: string; known: number; unknown: number; unknownOrders: number; giftOrders: number };
};

const views = [
  { id: "timeline", label: "时间轴", icon: OrderedListOutlined },
  { id: "list", label: "列表", icon: BarsOutlined },
  { id: "calendar", label: "日历", icon: CalendarOutlined },
  { id: "table", label: "表格", icon: TableOutlined },
  { id: "kanban", label: "看板", icon: AppstoreOutlined },
] as const;
type View = (typeof views)[number]["id"];
type Preferences = { search: string; status: string; date: string; sort: TableSort };
type AssignmentFilters = { search?: string; status?: string; sort?: TableSort["key"]; direction?: "asc" | "desc" };
const defaultAssignmentFilters: AssignmentFilters = { search: "", status: "", sort: "name", direction: "asc" };
const defaultSort: TableSort = { key: "name", descending: false };
const assignmentFields: ListFilterField<AssignmentFilters>[] = [
  { name: "search", label: "关键词", width: 240, control: <Input allowClear maxLength={120} placeholder="收心号、单号或派单人" /> },
  { name: "status", label: "承接状态", width: 140, control: <Select options={[
    { value: "", label: "全部状态" },
    ...Object.entries(assignmentStatuses).map(([value, label]) => ({ value, label })),
  ]} /> },
];
const tableFields: ListFilterField<AssignmentFilters>[] = [
  ...assignmentFields,
  { name: "sort", label: "排序字段", width: 144, advanced: true,
    control: <Select options={assignmentSortColumns.map(({ key, label }) => ({ value: key, label }))} /> },
  { name: "direction", label: "排序方向", width: 120, advanced: true,
    control: <Select options={[{ value: "asc", label: "升序" }, { value: "desc", label: "降序" }]} /> },
];

function defaultPreferences(key: string): Preferences {
  const fallback: Preferences = { search: "", status: "", date: businessToday(), sort: defaultSort };
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as Partial<Preferences> | null;
    if (!saved) return fallback;
    const date = saved.date && /^\d{4}-\d{2}-\d{2}$/.test(saved.date) && Number.isFinite(Date.parse(saved.date)) ? saved.date : fallback.date;
    const status = saved.status && Object.hasOwn(assignmentStatuses, saved.status) ? saved.status : "";
    const sort = saved.sort && assignmentSortColumns.some(column => column.key === saved.sort?.key) && typeof saved.sort.descending === "boolean" ? saved.sort : fallback.sort;
    return { date, status, sort, search: typeof saved.search === "string" ? saved.search.trim().slice(0, 120) : "" };
  } catch { return fallback; }
}

function preferredView(key: string) {
  try { return sessionStorage.getItem(key); } catch { return null; }
}

export default function ClubAssignments() {
  const { id: userId } = useAuthSession();
  return <><Header /><AssignmentsPage key={userId} userId={userId} /></>;
}

function AssignmentsPage({ userId }: { userId: string }) {
  const [club, setClub] = useState<Club | null>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    employeeRequest<Club | null>("club", "GET", undefined, controller.signal)
      .then(items => { if (!controller.signal.aborted) setClub(items); })
      .catch(err => { if (!controller.signal.aborted) setError(requestMessage(err)); });
    return () => controller.abort();
  }, [attempt]);

  if (!error && club) return <ClubOrders userId={userId} clubName={club.name} />;
  return <main className="club-claim-page assignment-page">
    <Flex className="assignment-heading" align="center" justify="space-between" gap="small" wrap><h1>我的承接</h1></Flex>
    {error ? <Alert type="error" showIcon title={error}
      action={<Button onClick={() => { setError(""); setAttempt(value => value + 1); }}>重试</Button>} />
      : club === undefined ? <Spin aria-label="加载俱乐部" />
        : <Empty description="当前账号尚无有效团员身份" />}
    <Link className="assignment-workspace-link" to="/workspace">个人工作台</Link>
  </main>;
}

function ClubOrders({ userId, clubName }: { userId: string; clubName: string }) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const requestedId = params.get("orderId");
  const selectedId = requestedId && /^[a-f0-9]{24}$/i.test(requestedId) ? requestedId : null;
  const route = "club/orders";
  const viewKey = `sky-club.employee.assignment-view.v1:${userId}`;
  const preferencesKey = `sky-club.employee.assignment-preferences.v1:${userId}`;
  const requestedView = params.get("view") ?? preferredView(viewKey);
  const view = views.find(item => item.id === requestedView)?.id ?? "timeline";
  const [preferences, setPreferences] = useState(() => defaultPreferences(preferencesKey));
  const [result, setResult] = useState<{ path: string; page: OrderPage }>();
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [detailReady, setDetailReady] = useState<string>();
  const [edit, setEdit] = useState<{ order: AssignmentRow; proposed: ScheduleDates }>();
  const [feedback, setFeedback] = useState("");
  const openedFrom = useRef<string | null>(null);
  const back = useRef<HTMLButtonElement>(null);
  const listView = view === "table" || view === "list";
  const path = `${route}?${new URLSearchParams({
    responsibility: "executor", assignmentView: listView ? view : "overview",
    ...(preferences.search ? { assignmentSearch: preferences.search } : {}),
    ...(preferences.status ? { assignmentStatus: preferences.status } : {}),
    ...(listView ? { page: String(pageNumber), pageSize: String(pageSize) } : {}),
    ...(view === "table" ? { assignmentSort: preferences.sort.key, assignmentDirection: preferences.sort.descending ? "desc" : "asc" } : {}),
  })}`;
  const page = result?.path === path ? result.page : undefined;
  const orders = page?.items;
  const viewContext = JSON.stringify([userId, "assignments", view, path]);
  const scroll = useWorkspaceScroll(selectedId ? `${userId}:assignments:detail:${selectedId}` : viewContext,
    selectedId ? detailReady === selectedId : !!orders);
  const horizontalContext = `horizontal:${viewContext}`;

  useEffect(() => {
    try { sessionStorage.setItem(viewKey, view); } catch { /* Optional UI preferences. */ }
  }, [view, viewKey]);

  useEffect(() => {
    try { sessionStorage.setItem(preferencesKey, JSON.stringify(preferences)); } catch { /* Optional UI preferences. */ }
  }, [preferences, preferencesKey]);

  useEffect(() => {
    if (selectedId) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    employeeRequest<OrderPage>(path, "GET", undefined, controller.signal).then(page => {
      if (!controller.signal.aborted) { setResult({ path, page }); setError(""); }
    }).catch(err => {
      if (controller.signal.aborted) return;
      if (err instanceof RequestError && [403, 404].includes(err.status)) setResult(undefined);
      setError(requestMessage(err));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [path, attempt, selectedId]);

  useLayoutEffect(() => {
    if (selectedId) {
      back.current?.focus({ preventScroll: true });
      return;
    }
    if (orders && openedFrom.current) {
      scroll.ref.current?.querySelector<HTMLElement>(`[data-assignment="${openedFrom.current}"]`)?.focus({ preventScroll: true });
      openedFrom.current = null;
    }
  }, [selectedId, orders, scroll.ref]);

  function reload() { setError(""); setAttempt(value => value + 1); }

  function applyFilters(values: AssignmentFilters) {
    setPageNumber(1);
    setPreferences(previous => ({
      ...previous,
      search: values.search?.trim() ?? "",
      status: values.status ?? "",
      sort: view === "table" ? { key: values.sort ?? defaultSort.key, descending: values.direction === "desc" } : previous.sort,
    }));
    reload();
  }

  function clearFilters() {
    setPageNumber(1);
    setPreferences(previous => ({ ...previous, search: "", status: "", sort: defaultSort }));
    reload();
  }

  function setView(nextView: View) {
    setPageNumber(1);
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete("clubId");
      next.set("view", nextView);
      return next;
    }, { state });
  }

  function handleTabKey(event: KeyboardEvent<HTMLDivElement>) {
    const index = views.findIndex(tab => tab.id === view);
    const positions: Record<string, number> = { ArrowLeft: (index + views.length - 1) % views.length,
      ArrowRight: (index + 1) % views.length, Home: 0, End: views.length - 1 };
    const next = views[positions[event.key]];
    if (!next) return;
    event.preventDefault();
    event.currentTarget.querySelector<HTMLElement>(`#assignment-tab-${next.id}`)?.focus({ preventScroll: true });
    setView(next.id);
  }

  function openOrder(orderId: string) {
    openedFrom.current = orderId;
    setDetailReady(undefined);
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete("clubId");
      next.set("view", view);
      next.set("orderId", orderId);
      return next;
    }, { state: { fromAssignmentList: true } });
  }

  function closeOrder() {
    openedFrom.current = selectedId;
    if (state?.fromAssignmentList) { void navigate(-1); return; }
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete("orderId");
      return next;
    }, { replace: true });
  }

  function saveSchedule(id: string, schedule: PersonalSchedule) {
    setResult(previous => previous && { ...previous, page: { ...previous.page,
      items: previous.page.items.map(order => order.id === id ? { ...order, personalSchedule: schedule } : order) } });
    if (schedule.startDate) setPreferences(previous => ({ ...previous, date: schedule.startDate! }));
  }

  function onDate(date: string) {
    setPageNumber(1);
    setPreferences(previous => ({ ...previous, date }));
  }

  const counts = page?.summary;

  return <main className="club-claim-page assignment-page" {...scroll}>
    {selectedId ? <div className="assignment-detail-page">
      <Button ref={back} className="assignment-back" icon={<ArrowLeftOutlined />} onClick={closeOrder}>返回我的承接</Button>
      <AssignmentDetail key={selectedId} route={`${route}/${encodeURIComponent(selectedId)}`} onSaved={reload}
        onScheduleSaved={schedule => saveSchedule(selectedId, schedule)} onReady={() => setDetailReady(selectedId)} />
    </div> : <>
      <Flex className="assignment-heading" align="center" justify="space-between" gap="small" wrap>
        <h1>我的承接</h1>
        <span>{clubName}</span>
      </Flex>
      <Flex className="assignment-summary" align="center" justify="space-between" gap="small" wrap>
        {counts ? <p>{counts.allOrders} 笔承接{counts.giftOrders > 0 && <>
          {" · "}本人已送 <strong>{String(counts.delivered)} / {String(counts.accepted)}</strong> 次
          {" · "}{counts.unknownOrders ? `实际到账未知${counts.known ? `（已知 ${String(counts.hearts)} 颗）` : ""}` : `实际到账 ${String(counts.hearts)} 颗`}
          {counts.unknown > 0 && ` · ${counts.unknown} 条到账未知`}
        </>}</p> : <span />}
        <Link className="assignment-workspace-link" to="/workspace">个人工作台</Link>
      </Flex>
      {error ? <Alert type="error" showIcon title={error} action={<Button onClick={reload}>重试</Button>} /> : null}
      {feedback ? <p className="assignment-feedback" role="status">{feedback}</p> : null}
      <section className="assignment-surface" aria-label="我的承接视图">
        <div role="tablist" aria-label="承接视图" className="assignment-tabs" onKeyDown={handleTabKey}>
          {views.map(({ id, label, icon: Icon }) => <button type="button" key={id} role="tab" id={`assignment-tab-${id}`}
            aria-controls="assignment-view" aria-selected={view === id} tabIndex={view === id ? 0 : -1} onClick={() => setView(id)}>
            <Icon aria-hidden="true" /><span>{label}</span>
          </button>)}
        </div>
        <div className="assignment-filter">
          <ListFilterBar<AssignmentFilters> label="筛选承接订单" fields={view === "table" ? tableFields : assignmentFields}
            values={{ search: preferences.search, status: preferences.status, sort: preferences.sort.key,
              direction: preferences.sort.descending ? "desc" : "asc" }} defaults={defaultAssignmentFilters}
            onSearch={applyFilters} onClear={clearFilters} onRefresh={reload} refreshing={loading} />
          {page ? <span className="assignment-filter-total" role="status">{page.total} 笔记录</span> : null}
        </div>
        <div id="assignment-view" role="tabpanel" aria-labelledby={`assignment-tab-${view}`}>
          {!page ? !error ? <p className="assignment-date-empty" role="status">正在读取承接订单…</p> : null
            : !page.summary.allOrders ? <Empty description="暂无承接订单" className="assignment-empty"><Link to="/claim-board">进入接单区</Link></Empty>
              : !page.items.length ? <Empty description="没有符合条件的承接记录" className="assignment-empty" />
                : view === "list" ? <AssignmentList orders={page.items} onOpen={openOrder} />
                  : view === "table" ? <AssignmentTable orders={page.items} onOpen={openOrder} sort={preferences.sort} scrollKey={horizontalContext}
                    onSort={sort => { setPageNumber(1); setPreferences(previous => ({ ...previous, sort })); }} />
                    : view === "kanban" ? <AssignmentKanban orders={page.items} onOpen={openOrder} scrollKey={horizontalContext} />
                      : <AssignmentDates mode={view} orders={page.items} date={preferences.date} scrollKey={horizontalContext} onDate={onDate} onOpen={openOrder}
                        onEdit={(order, proposed) => { setFeedback(""); setEdit({ order, proposed }); }} />}
          {listView && page ? <ListPagination page={pageNumber} pageSize={pageSize} total={page.total} label="我的承接分页"
            onChange={(page, size) => { setPageNumber(page); setPageSize(size); }} /> : null}
        </div>
      </section>
    </>}
    {edit ? <PersonalScheduleDialog route={`${route}/${edit.order.id}`} orderName={edit.order.recipientGameAccount}
      schedule={edit.order.personalSchedule} proposed={edit.proposed} onClose={() => setEdit(undefined)}
      onReload={() => { setEdit(undefined); reload(); }} onSaved={schedule => {
        saveSchedule(edit.order.id, schedule);
        setEdit(undefined);
        setFeedback("本人排期已保存");
      }} /> : null}
  </main>;
}
