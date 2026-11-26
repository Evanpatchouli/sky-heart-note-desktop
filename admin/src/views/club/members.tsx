import { useEffect, useState } from "react";
import { Link, useOutletContext } from "react-router";
import { Alert, App, Button, Card, Drawer, Empty, Flex, Form, Grid, Input, Modal, Radio, Select, Spin, Table, Tag, Typography, type TableColumnsType } from "antd";
import { serviceBusinessLabels } from "@sky-club/common";
import { ListFilterBar, type ListFilterField } from "@sky-club/common/list-filters";
import { ListPagination } from "@sky-club/common/pagination";
import { getClubMemberOrders, getClubMembers, setClubMemberDispatcher, type ClubMember, type ClubMemberOrderSort, type MemberOrderBusiness, type MemberOrderResponsibility, type MemberOrderSource } from "@/api/club.api";
import type { AdminClubContext } from "../home";
import { sourceLabels } from "./dashboard-shared";
import { useListSearchParams, usePageCorrection } from "./list-search-params";

type MemberRecordSelection = { member: ClubMember; responsibility: MemberOrderResponsibility };
type MemberFilters = { q?: string; dispatcher?: "all" | "marked" | "unmarked"; sort?: ClubMemberOrderSort };
type MemberOrderFilters = { business?: MemberOrderBusiness; source?: MemberOrderSource };

const businessLabels = { heart_delivery: "送心", ...serviceBusinessLabels } satisfies Record<MemberOrderBusiness, string>;
const businesses = Object.keys(businessLabels) as MemberOrderBusiness[];
const responsibilityLabels = { dispatcher: "负责派单", executor: "参与承接" };
const memberSortOptions: { value: ClubMemberOrderSort; label: string }[] = [
  { value: "id", label: "按团员 ID 排序" },
  { value: "dispatcher-desc", label: "负责派单从多到少" },
  { value: "dispatcher-asc", label: "负责派单从少到多" },
  { value: "executor-desc", label: "参与承接从多到少" },
  { value: "executor-asc", label: "参与承接从少到多" },
];
const memberDefaults: MemberFilters = { dispatcher: "all", sort: "id" };
const memberFilterFields: ListFilterField<MemberFilters>[] = [
  { name: "q", label: "团员昵称或 ID", width: 190, control: <Input allowClear placeholder="输入团员昵称或 ID" maxLength={120} /> },
  { name: "dispatcher", label: "派单标记", width: 145, control: <Select options={[
    { value: "all", label: "全部派单标记" }, { value: "marked", label: "已标记派单" }, { value: "unmarked", label: "未标记" },
  ]} /> },
  { name: "sort", label: "排序", width: 170, control: <Select options={memberSortOptions} /> },
];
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
  const { params, page, pageSize, update, changePage } = useListSearchParams();
  const search = params.get("q")?.trim().slice(0, 120) || undefined;
  const dispatcherParam = params.get("dispatcher");
  const filter = dispatcherParam === "marked" || dispatcherParam === "unmarked" ? dispatcherParam : undefined;
  const sortParam = params.get("sort");
  const sort = memberSortOptions.find(option => option.value === sortParam)?.value ?? "id";
  const [result, setResult] = useState<{ key: string; data?: Awaited<ReturnType<typeof getClubMembers>>; error?: string }>();
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<ClubMember | null>(null);
  const [dispatcher, setDispatcher] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const key = JSON.stringify([search, filter, sort, page, pageSize, revision]);
  const current = result?.key === key ? result : undefined;
  const selectedMember = current?.data?.items.find(member => member.userId === params.get("member"));
  const responsibility = params.get("responsibility");
  const selected: MemberRecordSelection | undefined = selectedMember && (responsibility === "dispatcher" || responsibility === "executor")
    ? { member: selectedMember, responsibility } : undefined;

  useEffect(() => {
    let active = true;
    getClubMembers({ q: search, dispatcher: filter, sort, page, pageSize }).then(data => { if (active) setResult({ key, data }); })
      .catch(error => { if (active) setResult({ key, error: error?.message || "团员清单加载失败" }); });
    return () => { active = false; };
  }, [key, search, filter, sort, page, pageSize]);
  usePageCorrection(page, pageSize, current?.data?.total, changePage);

  function refresh() {
    setRevision(value => value + 1);
  }

  function apply({ q, dispatcher, sort }: MemberFilters) {
    update({ q: q?.trim() || undefined, dispatcher: dispatcher === "all" ? undefined : dispatcher,
      sort: sort === "id" ? undefined : sort, page: undefined });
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
      refresh();
      void message.success("派单标记已更新");
    } catch (error) {
      setSaveError(error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : "派单标记保存失败");
    } finally {
      setSaving(false);
    }
  }

  function selectMember(member?: ClubMember, responsibility?: MemberOrderResponsibility) {
    update({ member: member?.userId, responsibility, memberBusiness: undefined, memberSource: undefined,
      memberOrdersPage: undefined, memberOrdersPageSize: undefined });
  }

  function countLink(member: ClubMember, responsibility: MemberOrderResponsibility) {
    const count = orderCount(member, responsibility);
    return count ? <Button type="link" size="small" style={{ paddingInline: 0 }}
      aria-label={`查看 ${memberName(member)}（${member.userId}）${responsibilityLabels[responsibility]}的 ${count} 笔订单`}
      onClick={() => selectMember(member, responsibility)}>{count} 笔</Button> : "0 笔";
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
    <ListFilterBar<MemberFilters> label="团员筛选" values={{ q: search, dispatcher: filter ?? "all", sort }} defaults={memberDefaults}
      fields={memberFilterFields} onSearch={apply} onClear={() => apply(memberDefaults)} onRefresh={refresh} refreshing={!current} />
    <Typography.Text type="secondary">笔数合计送心、代跑和陪玩订单。同一团员在同单承接多份，仅计一笔。</Typography.Text>
    {current?.error ? <Alert type="error" showIcon title={current.error} action={<Button onClick={refresh}>重试</Button>} />
      : <><Table rowKey="userId" columns={columns} dataSource={current?.data?.items ?? []} loading={!current} size="small"
        locale={{ emptyText: "没有符合条件的团员" }}
        expandable={md ? undefined : { columnWidth: 28, expandedRowRender: member => <Flex wrap gap="middle">
          <span>负责派单 {countLink(member, "dispatcher")}</span>
          <span>参与承接 {countLink(member, "executor")}</span>
        </Flex> }}
        pagination={false} />
        {current?.data ? <ListPagination page={page} pageSize={pageSize} total={current.data.total} onChange={changePage} label="团员分页" /> : null}
      </>}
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
      open={!!selected} onClose={() => selectMember()} size={md ? 560 : "100%"} destroyOnHidden>
      {selected ? <MemberOrders key={`${selected.member.userId}/${selected.responsibility}`} selection={selected} canReadOrders={canReadOrders} /> : null}
    </Drawer>
  </>;
}

function MemberOrders({ selection: { member, responsibility }, canReadOrders }: { selection: MemberRecordSelection; canReadOrders: boolean }) {
  const { params, page, pageSize, update, changePage } = useListSearchParams("memberOrdersPage", "memberOrdersPageSize");
  const defaultBusiness = businesses.find(item => member.orderCounts[item][responsibility] > 0) ?? "heart_delivery";
  const business = businesses.find(item => item === params.get("memberBusiness")) ?? defaultBusiness;
  const sourceParam = params.get("memberSource");
  const source = sourceParam && Object.hasOwn(sourceLabels, sourceParam) ? sourceParam as MemberOrderSource : undefined;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; records?: Awaited<ReturnType<typeof getClubMemberOrders>>; error?: string }>();
  const key = JSON.stringify([business, source, page, pageSize, revision]);
  const current = result?.key === key ? result : undefined;
  const { userId } = member;
  const refresh = () => setRevision(value => value + 1);

  useEffect(() => {
    let active = true;
    getClubMemberOrders(userId, { business, responsibility, source, page, pageSize }).then(records => { if (active) setResult({ key, records }); })
      .catch(error => { if (active) setResult({ key, error: error?.message || "订单记录加载失败" }); });
    return () => { active = false; };
  }, [userId, business, responsibility, source, page, pageSize, key]);
  usePageCorrection(page, pageSize, current?.records?.total, changePage);

  function apply(values: MemberOrderFilters) {
    update({ memberBusiness: values.business === defaultBusiness ? undefined : values.business,
      memberSource: values.source, memberOrdersPage: undefined });
  }

  return <Flex vertical gap="middle">
    <ListFilterBar<MemberOrderFilters> label="团员订单筛选" values={{ business, source }} defaults={{ business: defaultBusiness }} fields={[
      { name: "business", label: "业务板块", width: 150, control: <Select<MemberOrderBusiness>
        options={businesses.map(value => ({ value, label: `${businessLabels[value]} · ${member.orderCounts[value][responsibility]} 笔` }))} /> },
      { name: "source", label: "订单来源", width: 140, control: <Select<MemberOrderSource> allowClear placeholder="全部来源"
        options={Object.entries(sourceLabels).map(([value, label]) => ({ value: value as MemberOrderSource, label }))} /> },
    ]} onSearch={apply} onClear={() => apply({})} onRefresh={refresh} refreshing={!current} />
    {current?.error ? <Alert type="error" showIcon title={current.error} action={<Button onClick={refresh}>重试</Button>} />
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
      }) : <Empty description="暂无符合条件的团员订单" />}
    {current?.records ? <ListPagination page={page} pageSize={pageSize} total={current.records.total} onChange={changePage} label="团员订单分页" /> : null}
  </Flex>;
}
