import { AppstoreOutlined, LeftOutlined, PlusOutlined, RightOutlined, UnorderedListOutlined } from "@ant-design/icons";
import { Alert, Button, Empty, Input, Select, Skeleton, Tabs } from "antd";
import { ListFilterBar } from "@sky-club/common/list-filters";
import { ListPagination } from "@sky-club/common/pagination";
import type { Order } from "./index";
import "./workspace.css";

const columns = ["active", "exception", "closed"] as const;
type Column = (typeof columns)[number];
export type DispatchStage = Column | "pending";
export type DispatchView = "board" | "list";
export const dispatchStages: Record<DispatchStage, string> = { active: "履约中", exception: "异常", closed: "已结单", pending: "待派发" };
export const dispatchSources = { direct_dispatch: "直接派单", client_order: "客户端下单" } as const;
export type WorkspaceFilters = { search?: string; source?: Order["source"]; through?: string; stage?: DispatchStage; filter?: "pending" | "change" };
type WorkspaceOrder = Order & { stage: DispatchStage; exception?: string; closedAt?: string };
type OrderPage = { items: WorkspaceOrder[]; page: number; total: number };
export type WorkspaceResult = { through: string; latestThrough: string; total: number; pending: number; list?: OrderPage; columns?: Record<Column, OrderPage> };

const stageOptions = Object.entries(dispatchStages).map(([value, label]) => ({ value, label }));
const sourceOptions = Object.entries(dispatchSources).map(([value, label]) => ({ value, label }));
const emptyDescription: Record<Column, string> = { active: "暂无履约中的订单", exception: "暂无异常订单", closed: "暂无已结单的订单" };
const closedDate = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium" });

function OrderRows({ orders, onOpen }: { orders: WorkspaceOrder[]; onOpen: (order: WorkspaceOrder) => void }) {
  return <ul className="dispatch-order-rows">
    {orders.map(order => <li key={order.id}>
      <button type="button" className="dispatch-order-row" onClick={() => onOpen(order)}>
        <strong>{order.title || order.recipientGameAccount}</strong>
        <span className="dispatch-order-stage" data-stage={order.stage}>{order.exception ?? dispatchStages[order.stage]}</span>
        <span className="dispatch-order-meta">
          {order.title ? <>收心号 {order.recipientGameAccount} · </> : null}
          {order.requestedGiftTimes === undefined ? `${order.fulfillmentHearts ?? order.requestedHearts} 颗` : `${order.requestedGiftTimes} 次`}
          {" · "}{dispatchSources[order.source]}
          {order.closedAt ? ` · ${closedDate.format(new Date(order.closedAt))} 结单` : ""}
        </span>
        <code className="club-order-number">{order.id}</code>
      </button>
    </li>)}
  </ul>;
}

export function DispatchWorkspace({ view, filters, result, error, pageSize, onView, onFilters, onReload, onPage, onOpen, onCreate, onPending }: {
  view: DispatchView;
  filters: WorkspaceFilters;
  result?: WorkspaceResult;
  error?: string;
  pageSize: number;
  onView: (view: DispatchView) => void;
  onFilters: (filters: WorkspaceFilters) => void;
  onReload: () => void;
  onPage: (page: number, size: number, column?: Column) => void;
  onOpen: (order: WorkspaceOrder) => void;
  onCreate: () => void;
  onPending: () => void;
}) {
  const rows = result?.list;
  const board = result?.columns;
  const contents = <>
      <div className="dispatch-workspace-filter">
        <ListFilterBar<WorkspaceFilters> label="筛选派发记录" values={filters} fields={[
          { name: "search", label: "关键词", width: 236, control: <Input allowClear maxLength={120} placeholder="订单标题、收心号或单号" /> },
          ...(view === "list" ? [{ name: "stage" as const, label: "订单状态", width: 132,
            control: <Select allowClear placeholder="全部状态" options={stageOptions} /> }] : []),
          { name: "source", label: "订单来源", width: 132, control: <Select allowClear placeholder="全部来源" options={sourceOptions} /> },
          { name: "through", label: "异常核对至", width: 148, control: <Input type="date" max={result?.latestThrough} /> },
          { name: "filter", label: "派发记录", width: 132, advanced: !filters.filter,
            control: <Select allowClear placeholder="全部记录" options={[
              { value: "pending", label: "尚有待派发份额" }, { value: "change", label: "有改价记录" },
            ]} /> },
        ]} onSearch={onFilters} onClear={() => onFilters({})} onRefresh={onReload} refreshing={!result && !error} />
        {result ? <span className="dispatch-workspace-through">履约异常核对至 {result.through}（北京时间）</span> : null}
      </div>
      {error ? <Alert className="dispatch-workspace-feedback" type="error" showIcon title={error} action={<Button onClick={onReload}>重试</Button>} />
        : !result ? <div className="dispatch-workspace-feedback" role="status" aria-label="加载派单"><Skeleton active title={false} paragraph={{ rows: 3 }} /></div>
          : board ? <div className="dispatch-workspace-board" aria-label="派单看板">
            {columns.map(column => {
              const page = board[column];
              const lastPage = Math.max(1, Math.ceil(page.total / pageSize));
              return <section className="dispatch-board-column" key={column} data-stage={column} aria-label={dispatchStages[column]}>
                <header><h2>{dispatchStages[column]}</h2><span>{page.total} 笔</span></header>
                {page.items.length ? <OrderRows orders={page.items} onOpen={onOpen} /> : <p className="dispatch-board-empty">{emptyDescription[column]}</p>}
                {lastPage > 1 ? <div className="dispatch-board-pages" aria-label={`${dispatchStages[column]}分页`}>
                  <Button type="text" icon={<LeftOutlined />} aria-label={`${dispatchStages[column]}上一页`} disabled={page.page <= 1}
                    onClick={() => onPage(page.page - 1, pageSize, column)} />
                  <span>{page.page} / {lastPage}</span>
                  <Button type="text" icon={<RightOutlined />} aria-label={`${dispatchStages[column]}下一页`} disabled={page.page >= lastPage}
                    onClick={() => onPage(page.page + 1, pageSize, column)} />
                </div> : null}
              </section>;
            })}
          </div> : rows ? <div className="dispatch-workspace-list" aria-label="派单列表">
            {rows.items.length ? <OrderRows orders={rows.items} onOpen={onOpen} /> : <Empty description="没有符合条件的派单记录" />}
            {rows.total ? <ListPagination page={rows.page} pageSize={pageSize} total={rows.total} label="派发订单分页"
              onChange={(page, size) => onPage(page, size)} /> : null}
          </div> : null}
  </>;
  return <>
    <div className="dispatch-workspace-summary">
      <p role="status">{result ? `${rows?.total ?? result.total} 笔派单` : "我负责派发的订单"}</p>
      <div className="dispatch-workspace-actions">
        <Button onClick={onPending}>待派发{result ? `（${result.pending}）` : ""}</Button>
        <Button type="primary" icon={<PlusOutlined />} onClick={onCreate}>新建直接派单草稿</Button>
      </div>
    </div>
    <section className="dispatch-workspace" aria-label="送心派单视图">
      <Tabs activeKey={view} onChange={next => onView(next as DispatchView)} animated={false} items={[
        { key: "board", label: <><AppstoreOutlined /> 看板</>, children: view === "board" ? contents : null },
        { key: "list", label: <><UnorderedListOutlined /> 列表</>, children: view === "list" ? contents : null },
      ]} />
    </section>
  </>;
}
