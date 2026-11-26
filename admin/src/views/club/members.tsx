import { useDeferredValue, useEffect, useState } from "react";
import { Link, useOutletContext } from "react-router";
import { Alert, App, Button, Card, Drawer, Empty, Flex, Form, Grid, Input, Modal, Radio, Select, Spin, Table, Tag, Typography, type TableColumnsType } from "antd";
import { SearchOutlined } from "@ant-design/icons";
import { serviceBusinessLabels } from "@sky-club/common";
import { getClubMemberOrders, getClubMembers, setClubMemberDispatcher, type ClubMember, type MemberOrderBusiness, type MemberOrderResponsibility } from "@/api/club.api";
import type { AdminClubContext } from "../home";
import { sourceLabels } from "./dashboard-shared";

type MemberFilter = "all" | "marked" | "unmarked";
type MemberSort = "id" | `${MemberOrderResponsibility}-${"asc" | "desc"}`;
type MemberRecordSelection = { member: ClubMember; responsibility: MemberOrderResponsibility };

const businessLabels = { heart_delivery: "送心", ...serviceBusinessLabels } satisfies Record<MemberOrderBusiness, string>;
const businesses = Object.keys(businessLabels) as MemberOrderBusiness[];
const responsibilityLabels = { dispatcher: "负责派单", executor: "参与承接" };
const memberOrderStatuses: Record<string, string> = {
  draft: "草稿", pending_assignment: "待分配派单人", pending_dispatch: "待派单", pending: "待派单",
  published: "已派发", claimed: "已承接", completed: "已完成", stopped: "已停单", cancelled: "已取消",
};

function memberName(member: ClubMember) {
  return member.nickname || "未设置昵称";
}

function orderCount(member: ClubMember, responsibility: MemberOrderResponsibility) {
  return businesses.reduce((count, business) => count + member.orderCounts[business][responsibility], 0);
}

export default function Members() {
  const { club, loadFailed, reload } = useOutletContext<AdminClubContext>();

  return <Flex vertical gap="middle" aria-label="团员管理">
    <Typography.Title level={4} style={{ margin: 0 }}>团员管理</Typography.Title>
    {loadFailed ? <Alert type="error" showIcon title="俱乐部加载失败" action={<Button onClick={reload}>重试</Button>} />
      : club === undefined ? <Spin aria-label="加载俱乐部" />
      : club?.permissions.includes("CLUB_MEMBERS_MANAGE") ? <MemberList canReadOrders={club.permissions.includes("CLUB_ORDERS_READ")} />
      : <Empty description="当前账号未获团员管理权限" />}
  </Flex>;
}

function MemberList({ canReadOrders }: { canReadOrders: boolean }) {
  const { message } = App.useApp();
  const { md } = Grid.useBreakpoint();
  const [result, setResult] = useState<{ revision: number; members?: ClubMember[]; error?: string }>();
  const [revision, setRevision] = useState(0);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim().toLowerCase());
  const [filter, setFilter] = useState<MemberFilter>("all");
  const [sort, setSort] = useState<MemberSort>("id");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<ClubMember | null>(null);
  const [dispatcher, setDispatcher] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [selected, setSelected] = useState<MemberRecordSelection | null>(null);

  useEffect(() => {
    let active = true;
    getClubMembers().then(members => { if (active) setResult({ revision, members }); })
      .catch(error => { if (active) setResult({ revision, error: error?.message || "团员清单加载失败" }); });
    return () => { active = false; };
  }, [revision]);

  function refresh() {
    setRevision(value => value + 1);
  }

  function edit(member: ClubMember) {
    setDispatcher(member.dispatcher);
    setSaveError("");
    setEditing(member);
  }

  async function save() {
    if (!editing || saving || dispatcher === editing.dispatcher) return;
    setSaving(true);
    setSaveError("");
    try {
      await setClubMemberDispatcher(editing.userId, dispatcher);
      setEditing(null);
      setPage(1);
      refresh();
      void message.success("派单标记已更新");
    } catch (error) {
      setSaveError(error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : "派单标记保存失败");
    } finally {
      setSaving(false);
    }
  }

  const current = result?.revision === revision ? result : undefined;
  const visible = (current?.members ?? []).filter(member =>
    (member.userId.toLowerCase().includes(deferredSearch) || member.nickname?.toLowerCase().includes(deferredSearch)) &&
    (filter === "all" || member.dispatcher === (filter === "marked")),
  );
  if (sort !== "id") {
    const role = sort.startsWith("dispatcher-") ? "dispatcher" : "executor";
    const direction = sort.endsWith("-asc") ? 1 : -1;
    visible.sort((a, b) => direction * (orderCount(a, role) - orderCount(b, role)) || a.userId.localeCompare(b.userId));
  }

  function countLink(member: ClubMember, responsibility: MemberOrderResponsibility) {
    const count = orderCount(member, responsibility);
    return count ? <Button type="link" size="small" style={{ paddingInline: 0 }}
      aria-label={`查看 ${memberName(member)}（${member.userId}）${responsibilityLabels[responsibility]}的 ${count} 笔订单`}
      onClick={() => setSelected({ member, responsibility })}>{count} 笔</Button> : "0 笔";
  }

  const columns: TableColumnsType<ClubMember> = [
    { title: "团员", key: "member", render: (_, member) => <Flex vertical>
      <Typography.Text strong style={{ overflowWrap: "anywhere" }}>{memberName(member)}</Typography.Text>
      <Typography.Text type="secondary">{member.userId}{member.active ? "" : " · 已停用"}</Typography.Text>
    </Flex> },
    { title: "派单标记", key: "dispatcher", render: (_, member) => <Flex align="center" wrap gap="small">
      {member.dispatcher ? <Tag color="blue" style={{ marginInlineEnd: 0 }}>派单</Tag> : <Typography.Text type="secondary">未标记</Typography.Text>}
      {!md && member.active ? <Button size="small" onClick={() => edit(member)}>编辑标记</Button> : null}
    </Flex> },
    { title: "负责派单", key: "dispatchCount", align: "right", responsive: ["md"], render: (_, member) => countLink(member, "dispatcher") },
    { title: "参与承接", key: "claimCount", align: "right", responsive: ["md"], render: (_, member) => countLink(member, "executor") },
    { title: "操作", key: "action", responsive: ["md"], width: 110, render: (_, member) =>
      member.active ? <Button onClick={() => edit(member)}>编辑标记</Button> : "—" },
  ];

  return <>
    <Flex wrap gap="small">
      <Input value={search} allowClear prefix={<SearchOutlined />} aria-label="搜索团员昵称或 ID" placeholder="搜索团员昵称或 ID"
        style={{ width: 200, maxWidth: "100%" }} onChange={event => { setSearch(event.target.value); setPage(1); }} />
      <Select<MemberFilter> aria-label="筛选派单标记" value={filter} style={{ width: 150 }}
        options={[{ value: "all", label: "全部派单标记" }, { value: "marked", label: "已标记派单" }, { value: "unmarked", label: "未标记" }]}
        onChange={value => { setFilter(value); setPage(1); }} />
      <Select<MemberSort> aria-label="团员排序" value={sort} style={{ width: 170 }}
        options={[
          { value: "id", label: "按团员 ID 排序" },
          { value: "dispatcher-desc", label: "负责派单从多到少" },
          { value: "dispatcher-asc", label: "负责派单从少到多" },
          { value: "executor-desc", label: "参与承接从多到少" },
          { value: "executor-asc", label: "参与承接从少到多" },
        ]} onChange={value => { setSort(value); setPage(1); }} />
      <Button onClick={refresh}>刷新团员</Button>
    </Flex>
    <Typography.Text type="secondary">笔数合计送心、代跑和陪玩订单。同一团员在同单承接多份，仅计一笔。</Typography.Text>
    {current?.error ? <Alert type="error" showIcon title={current.error} action={<Button onClick={refresh}>重试</Button>} />
      : <Table rowKey="userId" columns={columns} dataSource={visible} loading={!current} size="small"
        locale={{ emptyText: "没有符合条件的团员" }}
        expandable={md ? undefined : { columnWidth: 28, expandedRowRender: member => <Flex wrap gap="middle">
          <span>负责派单 {countLink(member, "dispatcher")}</span>
          <span>参与承接 {countLink(member, "executor")}</span>
        </Flex> }}
        pagination={{ current: Math.min(page, Math.max(1, Math.ceil(visible.length / 10))), pageSize: 10, onChange: setPage,
          simple: !md, showSizeChanger: false, showTotal: total => `共 ${total} 名团员` }} />}
    <Modal title="编辑派单标记" open={!!editing} onCancel={() => setEditing(null)} onOk={save} okText="确认保存" cancelText="取消"
      confirmLoading={saving} closable={!saving} keyboard={!saving} mask={{ closable: !saving }} cancelButtonProps={{ disabled: saving }}
      okButtonProps={{ disabled: !editing || editing.dispatcher === dispatcher }}>
      {editing ? <Form layout="vertical" style={{ marginTop: 16 }}>
        <Form.Item label="团员"><Typography.Text strong>{memberName(editing)}（{editing.userId}）</Typography.Text></Form.Item>
        <Form.Item label="派单标记" extra="客户可指定已标记的团员。客户未指定时，系统从派单候选中随机分配。有效团员也可直接派单或承接。">
          <Radio.Group aria-label="派单标记" value={dispatcher} disabled={saving} onChange={event => setDispatcher(event.target.value)}>
            <Radio value={true}>标记为派单人</Radio><Radio value={false}>不标记</Radio>
          </Radio.Group>
        </Form.Item>
        {saveError ? <Alert type="error" showIcon title={saveError} /> : null}
      </Form> : null}
    </Modal>
    <Drawer title={selected ? `${memberName(selected.member)}（${selected.member.userId}）· ${responsibilityLabels[selected.responsibility]}` : "团员订单记录"}
      open={!!selected} onClose={() => setSelected(null)} size={md ? 560 : "100%"} destroyOnHidden>
      {selected ? <MemberOrders key={`${selected.member.userId}/${selected.responsibility}`} selection={selected} canReadOrders={canReadOrders} /> : null}
    </Drawer>
  </>;
}

function MemberOrders({ selection: { member, responsibility }, canReadOrders }: { selection: MemberRecordSelection; canReadOrders: boolean }) {
  const [business, setBusiness] = useState<MemberOrderBusiness>(() => businesses.find(item => member.orderCounts[item][responsibility] > 0) ?? "heart_delivery");
  const [cursors, setCursors] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; records?: Awaited<ReturnType<typeof getClubMemberOrders>>; error?: string }>();
  const after = cursors.at(-1);
  const key = `${business}/${after ?? ""}/${revision}`;
  const current = result?.key === key ? result : undefined;
  const { userId } = member;

  useEffect(() => {
    let active = true;
    getClubMemberOrders(userId, business, responsibility, after).then(records => { if (active) setResult({ key, records }); })
      .catch(error => { if (active) setResult({ key, error: error?.message || "订单记录加载失败" }); });
    return () => { active = false; };
  }, [userId, business, responsibility, after, key]);

  return <Flex vertical gap="middle">
    <Select<MemberOrderBusiness> aria-label="订单记录业务" value={business} style={{ alignSelf: "flex-start", minWidth: 150 }}
      options={businesses.map(value => ({ value, label: `${businessLabels[value]} · ${member.orderCounts[value][responsibility]} 笔` }))}
      onChange={value => { setBusiness(value); setCursors([]); }} />
    {current?.error ? <Alert type="error" showIcon title={current.error} action={<Button onClick={() => setRevision(value => value + 1)}>重试</Button>} />
      : !current?.records ? <Spin aria-label="加载团员订单记录" />
      : current.records.items.length ? current.records.items.map(row => {
        const params: Record<string, string> = business === "heart_delivery" ? { order: row.id } : { business, serviceOrder: row.id };
        return <Card size="small" key={row.id}>
          <Flex justify="space-between" align="center" wrap gap="small">
            <Flex vertical style={{ minWidth: 0 }}>
              <Typography.Text strong>{sourceLabels[row.source]} · {memberOrderStatuses[row.status] ?? "状态待确认"}</Typography.Text>
              <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>{row.id}</Typography.Text>
              <Typography.Text type="secondary">{row.publishedAt ? "派发" : "建单"} {new Date(row.publishedAt ?? row.createdAt).toLocaleString("zh-CN")}</Typography.Text>
            </Flex>
            {canReadOrders ? <Link to={`/club/orders?${new URLSearchParams(params)}`}>订单详情</Link> : null}
          </Flex>
        </Card>;
      }) : <Empty description="此业务暂无对应订单" />}
    {after || current?.records?.nextCursor ? <Flex gap="small">
      <Button disabled={!after} onClick={() => setCursors(value => value.slice(0, -1))}>上一页</Button>
      <Button disabled={!current?.records?.nextCursor} onClick={() => {
        const next = current?.records?.nextCursor;
        if (next) setCursors(value => [...value, next]);
      }}>下一页</Button>
    </Flex> : null}
  </Flex>;
}
