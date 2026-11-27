import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowRightOutlined, SearchOutlined, SwapOutlined } from "@ant-design/icons";
import { Button, Empty } from "antd";
import type { ClubDashboard, DashboardOrderRow } from "@sky-club/common";
import { dashboardOrderUrl, orderActionDetails, orderMoney, orderPerson, orderProgress, orderStatus, sourceLabels } from "../club/dashboard-shared";

type Operations = NonNullable<ClubDashboard["operations"]>;
type Finance = NonNullable<ClubDashboard["finance"]>;

function AttentionSearch() {
  const navigate = useNavigate();
  return <form className="bi-attention-search" aria-label="搜索全部待办" onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const params = new URLSearchParams({ metric: "attention" });
    for (const name of ["recipientGameAccount", "source"]) {
      const value = form.get(name)?.toString().trim();
      if (value) params.set(name, value);
    }
    void navigate(`/dashboard?${params}`);
  }}>
    <input name="recipientGameAccount" aria-label="收心游戏账号" placeholder="收心游戏账号" maxLength={120} />
    <select name="source" aria-label="待办订单来源">
      <option value="">全部来源</option>
      {Object.entries(sourceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
    <Button icon={<SearchOutlined />} htmlType="submit">搜索待办</Button>
  </form>;
}

function ProgressCell({ row }: { row: DashboardOrderRow }) {
  const { label, percent } = orderProgress(row);
  return <><span>{label}</span>{percent !== undefined && <progress aria-label="履约进度" max={100} value={percent} />}</>;
}

export function AttentionPanel({ operations }: { operations: Operations }) {
  const [sort, setSort] = useState<"none" | "ascending" | "descending">("none");
  const { attention, attentionOrders } = operations;
  const preview = sort === "none" ? attention : [...attention].sort((a, b) => {
    const left = orderProgress(a).percent, right = orderProgress(b).percent;
    if (left === undefined || right === undefined) return Number(left === undefined) - Number(right === undefined);
    return sort === "ascending" ? left - right : right - left;
  });
  return <section className="bi-work-panel" aria-labelledby="attention-heading">
    <div className="bi-panel-header"><div><h2 id="attention-heading">派单与履约待办</h2>
      <p>共 {attentionOrders} 笔 · 最近 {attention.length} 笔预览</p></div>
      <Link to={dashboardOrderUrl({ metric: "attention" })}>全部待办 <ArrowRightOutlined /></Link>
    </div>
    <div className="bi-preview-tools"><AttentionSearch />
      {preview.length > 1 && <label className="bi-preview-sort">预览排序
        <select value={sort} onChange={event => setSort(event.target.value as typeof sort)}>
          <option value="none">最近订单</option><option value="ascending">进度升序</option><option value="descending">进度降序</option>
        </select>
      </label>}
    </div>
    {preview.length ? <table className="bi-table bi-attention-table">
      <thead><tr><th>收心游戏账号 / 订单号</th><th>来源</th><th>派单人</th><th>当前状态</th>
        <th aria-sort={sort}><button type="button" title="按预览订单的履约进度排序" onClick={() => setSort(sort === "ascending" ? "descending" : sort === "descending" ? "none" : "ascending")}>
          履约进度 <SwapOutlined rotate={90} /></button></th><th>操作</th></tr></thead>
      <tbody>{preview.map(row => <tr key={row.orderId}>
        <td className="bi-identity"><strong>{row.recipientGameAccount || "未登记游戏账号"}</strong><small>{row.orderId}</small></td>
        <td data-label="来源">{sourceLabels[row.source]}</td>
        <td data-label="派单人">{orderPerson(row.dispatcherNickname, row.dispatcherUserId, "待分配")}</td>
        <td data-label="当前状态">{orderStatus(row)} {orderActionDetails(row)}</td>
        <td data-label="履约进度"><ProgressCell row={row} /></td>
        <td className="bi-row-action"><Link to={dashboardOrderUrl({ metric: "attention", order: row.orderId })}>查看详情</Link></td>
      </tr>)}</tbody>
    </table> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无待处理订单" />}
  </section>;
}

export function SettlementPanel({ finance }: { finance: Finance }) {
  return <section className="bi-work-panel" aria-labelledby="settlement-heading">
    <div className="bi-panel-header"><div><h2 id="settlement-heading">结算核对</h2><p>按次送心订单 · 当前可结单</p></div>
      <Link to="/club/settlements">财务核对 <ArrowRightOutlined /></Link></div>
    <div className="bi-settlement-body">
      <Link className="bi-settlement-summary" to={dashboardOrderUrl({ metric: "ready_to_close" })}>
        <span>待结单净实收</span><strong>{orderMoney(finance.readyNetCents)}</strong>
        <span>查看待结单 {finance.readyOrders} 笔 <ArrowRightOutlined /></span>
      </Link>
      {finance.ready.length ? <table className="bi-table bi-settlement-table"><thead><tr>
        <th>待结订单号</th><th>净实收</th><th>操作</th>
      </tr></thead><tbody>{finance.ready.map(row => <tr key={row.orderId}>
        <td>{row.orderId}</td><td>{orderMoney(row.netReceivedCents)}</td>
        <td><Link to={`/club/settlements?order=${encodeURIComponent(row.orderId)}`}>核对订单</Link></td>
      </tr>)}</tbody></table> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无待结单订单" />}
    </div>
  </section>;
}
