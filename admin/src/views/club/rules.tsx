import { useEffect, useState } from "react";
import { Link, useOutletContext } from "react-router";
import { Alert, Button, Card, Descriptions, Empty, Flex, Form, Grid, InputNumber, Modal, Select, Spin, Table, Tag, Typography, type TableColumnsType } from "antd";
import { EditOutlined } from "@ant-design/icons";
import {
  COMMISSION_BASES, commissionBasisLabel, commissionUnit, deliveryPeriodPreferenceLabel, estimateReceivedHearts, formatCentsAsYuan, parseYuanAsCents,
  type CommissionBasis, type CommissionRule,
} from "@sky-club/common";
import { ListFilterBar, type ListFilterField } from "@sky-club/common/list-filters";
import { ListPagination } from "@sky-club/common/pagination";
import { getCommissionRule, getDispatchHistory, saveCommissionRule, type AdminClub, type DispatchPricingRow } from "@/api/club.api";
import type { AdminClubContext } from "../home";
import { sourceLabels } from "./dashboard-shared";
import ClubPromotions from "./promotions";
import { useListSearchParams, usePageCorrection } from "./list-search-params";

type RuleFields = { amount: string | null };
type DispatchHistoryFilters = { source?: DispatchPricingRow["source"]; basis?: CommissionBasis; version?: number | null };

const dispatchHistoryFields: ListFilterField<DispatchHistoryFilters>[] = [
  { name: "source", label: "订单来源", width: 145, control: <Select allowClear placeholder="全部来源"
    options={Object.entries(sourceLabels).map(([value, label]) => ({ value, label }))} /> },
  { name: "basis", label: "计抽口径", width: 145, control: <Select allowClear placeholder="全部计抽口径"
    options={COMMISSION_BASES.map(value => ({ value, label: commissionBasisLabel[value] }))} /> },
  { name: "version", label: "规则版本", width: 122, control: <InputNumber<number>
    placeholder="输入版本号" min={1} max={Number.MAX_SAFE_INTEGER} precision={0} /> },
];

function fee(cents: number, basis: CommissionBasis) {
  return `¥${formatCentsAsYuan(cents)}/${commissionUnit(basis)}`;
}

function errorText(error: unknown, fallback: string) {
  return error && typeof error === "object" && "message" in error && typeof error.message === "string" ? error.message : fallback;
}

export default function Rules() {
  const { club, loadFailed, reload } = useOutletContext<AdminClubContext>();
  const selected = club?.permissions.includes("CLUB_COMMISSION_MANAGE") ? club : null;

  return <Flex vertical gap="middle" aria-label="抽成规则">
    <Typography.Title level={4} style={{ margin: 0 }}>抽成规则</Typography.Title>
    {loadFailed ? <Alert type="error" showIcon title="俱乐部加载失败" action={<Button onClick={reload}>重试</Button>} />
      : club === undefined ? <Spin aria-label="加载俱乐部" />
      : selected ? <>
        <Typography.Text strong>{selected.name}</Typography.Text>
        <ClubRules club={selected} />
        <ClubPromotions />
      </> : <Empty description="当前账号未获团抽配置权限" />}
  </Flex>;
}

function ClubRules({ club }: { club: AdminClub }) {
  const [rule, setRule] = useState<CommissionRule | null | undefined>(undefined);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [editVersion, setEditVersion] = useState<number | null>(null);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [form] = Form.useForm<RuleFields>();
  const cents = parseYuanAsCents(Form.useWatch("amount", form));
  const { md } = Grid.useBreakpoint();

  useEffect(() => {
    let active = true;
    setLoadError("");
    getCommissionRule().then(data => {
      if (active) setRule(data);
    }).catch(error => {
      if (active) setLoadError(errorText(error, "抽成规则加载失败"));
    });
    return () => { active = false; };
  }, [attempt]);

  function openForm() {
    setSaveError("");
    setSaved(false);
    setEditVersion(rule?.version ?? 0);
    form.setFieldsValue({ amount: rule?.basis === "gift_times" ? formatCentsAsYuan(rule.clubFeeCents) : null });
  }

  async function submit(values: RuleFields) {
    const amount = parseYuanAsCents(values.amount);
    if (amount === null || editVersion === null || saving) return;
    setSaving(true);
    setSaveError("");
    try {
      const data = await saveCommissionRule({ expectedVersion: editVersion, clubFeeCents: amount });
      setRule(data);
      setEditVersion(null);
      setSaved(true);
    } catch (error) {
      setSaveError(errorText(error, "规则保存失败"));
      if (error && typeof error === "object" && "status" in error && error.status === 409) {
        setAttempt(value => value + 1);
      }
    } finally {
      setSaving(false);
    }
  }

  return <>
    <Card title="当前规则" extra={rule !== undefined && !loadError
      ? <Button type="primary" icon={<EditOutlined />} onClick={openForm}>{rule ? "编辑规则" : "配置规则"}</Button> : undefined}>
      {loadError ? <Alert type="error" showIcon title={loadError} action={<Button onClick={() => setAttempt(value => value + 1)}>重试</Button>} />
        : rule === undefined ? <Spin aria-label="加载抽成规则" />
        : rule ? <Flex vertical gap="middle">
          <Descriptions size="small" column={md ? 3 : 1} items={[
            { key: "version", label: "规则版本", children: <Tag color={rule.basis === "gift_times" ? "green" : "default"}>V{rule.version} {rule.basis === "gift_times" ? "生效中" : "历史按颗规则"}</Tag> },
            { key: "basis", label: "抽成单位", children: commissionBasisLabel[rule.basis] },
            { key: "fee", label: "团抽金额", children: fee(rule.clubFeeCents, rule.basis) },
          ]} />
          <Typography.Text type="secondary">团抽按赠送次数计费，派单人设置本单每次派抽。首次派发时保存规则版本及派抽、团抽金额。</Typography.Text>
          {rule.basis === "gift_times" ? <CommissionPreview amount={rule.clubFeeCents} /> : null}
        </Flex> : <Empty description="尚未配置抽成规则" />}
      {saved ? <Alert type="success" showIcon title="新规则已启用" /> : null}
    </Card>
    {club.permissions.includes("CLUB_ORDERS_READ") ? <DispatchHistory club={club} /> : null}
    <Modal title={editVersion === 0 ? "配置抽成规则" : "编辑抽成规则"} open={editVersion !== null} forceRender
      onCancel={() => setEditVersion(null)} onOk={() => form.submit()} confirmLoading={saving}
      cancelButtonProps={{ disabled: saving }} closable={!saving} keyboard={!saving} mask={{ closable: !saving }}
      okText="确认启用" cancelText="取消" okButtonProps={{ disabled: (rule?.version ?? 0) !== editVersion || (rule?.basis === "gift_times" && rule.clubFeeCents === cents) }}>
      <Form form={form} layout="vertical" onFinish={submit} style={{ marginTop: 16 }}>
        <Form.Item label="将启用的版本"><Typography.Text>V{(editVersion ?? 0) + 1}</Typography.Text></Form.Item>
        <Form.Item name="amount" label="每次团抽（元/次）" rules={[
          { required: true, message: "请填写团抽金额" },
          { validator: (_, value: string | null) => value == null || parseYuanAsCents(value) !== null ? Promise.resolve() : Promise.reject(new Error("请填写非负金额，最多两位小数")) },
        ]}>
          <InputNumber<string> stringMode step="0.01" changeOnBlur={false} inputMode="decimal" style={{ width: "100%" }} />
        </Form.Item>
        <Flex vertical gap="small">
          {cents !== null ? <CommissionPreview amount={cents} /> : null}
          <Alert type="info" showIcon title="生效范围" description="首次派发时冻结每次抽成，原单及续段继续沿用首段抽成。" />
          {saveError ? <Alert type="error" showIcon title={saveError} role="alert" /> : null}
        </Flex>
      </Form>
    </Modal>
  </>;
}

function CommissionPreview({ amount }: { amount: number }) {
  const [giftTimes, setGiftTimes] = useState<number | null>(100);
  const total = giftTimes === null ? null : amount * giftTimes;
  return <Flex vertical gap="small">
    <Flex gap="small" align="center" wrap>
      <Typography.Text strong>团抽试算</Typography.Text>
      <InputNumber value={giftTimes} onChange={setGiftTimes} min={1} max={Math.floor(Number.MAX_SAFE_INTEGER / 2)} precision={0}
        aria-label="试算赠送次数" addonAfter="次" style={{ width: 144 }} />
    </Flex>
    {giftTimes !== null && Number.isSafeInteger(giftTimes) && giftTimes > 0 ? <Flex gap="middle" wrap>
      {(["normal", "double"] as const).map(period => <Flex key={period} vertical>
        <Typography.Text type="secondary">{deliveryPeriodPreferenceLabel[period]} · 预计到账 {estimateReceivedHearts(giftTimes, period) ?? "超出范围"} 颗</Typography.Text>
        <Typography.Text>团抽 {total !== null && Number.isSafeInteger(total) ? `¥${formatCentsAsYuan(total)}` : "超出可计算范围"}</Typography.Text>
      </Flex>)}
    </Flex> : null}
  </Flex>;
}

function DispatchHistory({ club }: { club: AdminClub }) {
  const { params, page, pageSize, update, changePage } = useListSearchParams("snapshotPage", "snapshotPageSize");
  const sourceValue = params.get("snapshotSource");
  const source = sourceValue && Object.hasOwn(sourceLabels, sourceValue) ? sourceValue as DispatchPricingRow["source"] : undefined;
  const basis = COMMISSION_BASES.find(value => value === params.get("snapshotBasis"));
  const versionValue = Number(params.get("snapshotVersion"));
  const version = Number.isSafeInteger(versionValue) && versionValue > 0 ? versionValue : undefined;
  const [result, setResult] = useState<{ key: string; data?: Awaited<ReturnType<typeof getDispatchHistory>>; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  const canReadFinance = club.permissions.includes("CLUB_FINANCE_READ");
  const key = JSON.stringify([source, basis, version, page, pageSize, attempt, canReadFinance]);
  const current = result?.key === key ? result : undefined;
  const refresh = () => setAttempt(value => value + 1);

  useEffect(() => {
    let active = true;
    getDispatchHistory({ source, basis, version, page, pageSize }).then(data => {
      if (active) setResult({ key, data });
    }).catch(err => {
      if (active) setResult({ key, error: errorText(err, "规则快照加载失败") });
    });
    return () => { active = false; };
  }, [source, basis, version, page, pageSize, key]);
  usePageCorrection(page, pageSize, current?.data?.total, changePage);

  function apply(values: DispatchHistoryFilters) {
    const version = values.version;
    update({ snapshotSource: values.source, snapshotBasis: values.basis,
      snapshotVersion: version && Number.isSafeInteger(version) && version > 0 ? String(version) : undefined, snapshotPage: undefined });
  }

  function dispatcher(row: DispatchPricingRow) {
    if (!row.dispatcherUserId) return "未记录";
    return row.dispatcherNickname ? `${row.dispatcherNickname}（${row.dispatcherUserId}）` : row.dispatcherUserId;
  }

  const columns: TableColumnsType<DispatchPricingRow> = [
    { title: "订单", key: "order", render: (_, row) => <Flex vertical>
      <Link to={`/club/orders?order=${encodeURIComponent(row.id)}`} style={{ overflowWrap: "anywhere" }}>{row.recipientGameAccount || "送心订单"}</Link>
      <Typography.Text type="secondary" style={{ overflowWrap: "anywhere" }}>{row.id}</Typography.Text>
    </Flex> },
    { title: "来源", dataIndex: "source", responsive: ["md"], render: (source: DispatchPricingRow["source"]) => sourceLabels[source] },
    { title: "派单人", key: "dispatcher", responsive: ["lg"], render: (_, row) => dispatcher(row) },
    { title: "计抽口径", dataIndex: "basis", responsive: ["md"], render: (basis: CommissionBasis) => commissionBasisLabel[basis] },
    { title: "版本", dataIndex: "version", responsive: ["md"], render: (version: number) => `V${version}` },
    ...(canReadFinance ? [{ title: "派抽", key: "dispatchFee", responsive: ["lg"], render: (_: unknown, row: DispatchPricingRow) => row.dispatchFeeCents === undefined ? "—" : fee(row.dispatchFeeCents, row.basis) } satisfies TableColumnsType<DispatchPricingRow>[number]] : []),
    { title: "团抽", key: "clubFee", render: (_, row) => <Typography.Text style={{ whiteSpace: "nowrap" }}>{fee(row.clubFeeCents, row.basis)}</Typography.Text> },
  ];

  return <Flex vertical gap="small" component="section">
    <Typography.Title level={5} style={{ margin: 0 }}>已派发送心订单的规则快照</Typography.Title>
    <ListFilterBar<DispatchHistoryFilters> label="规则快照筛选" values={{ source, basis, version: version ?? null }}
      fields={dispatchHistoryFields} onSearch={apply} onClear={() => apply({})} onRefresh={refresh} refreshing={!current} />
    {current?.error ? <Alert type="error" showIcon title={current.error} action={<Button onClick={refresh}>重试</Button>} />
      : <Table rowKey="id" size="small" columns={columns} dataSource={current?.data?.items ?? []} loading={!current} pagination={false} locale={{ emptyText: "暂无符合条件的规则快照" }}
        expandable={{
          columnWidth: 32,
          expandedRowRender: row => <Descriptions size="small" column={1} items={[
            { key: "source", label: "订单来源", children: sourceLabels[row.source] },
            { key: "dispatcher", label: "派单人", children: dispatcher(row) },
            { key: "publishedAt", label: "首次派发", children: row.publishedAt ? new Date(row.publishedAt).toLocaleString("zh-CN") : "未记录" },
            { key: "version", label: "规则版本", children: `V${row.version}` },
            { key: "basis", label: "计抽口径", children: commissionBasisLabel[row.basis] },
            ...(!canReadFinance || row.revision === undefined ? [] : [{ key: "revision", label: "报价修订", children: `V${row.revision}` }]),
            ...(!canReadFinance || row.dispatchFeeCents === undefined ? [] : [{ key: "dispatchFee", label: "派抽", children: fee(row.dispatchFeeCents, row.basis) }]),
            ...(canReadFinance ? row.segments ?? [] : []).map((segment, index) => ({
              key: `segment-${index}`, label: `${deliveryPeriodPreferenceLabel[segment.period]} · ${segment.hearts} 颗${segment.giftHearts ? ` · 加赠 ${segment.giftHearts} 颗` : ""}`,
              children: `¥${formatCentsAsYuan(segment.unitPriceCents)}/颗`,
            })),
            ...(canReadFinance ? row.giftSegments ?? [] : []).map((segment, index) => ({
              key: `gift-segment-${index}`,
              label: `${deliveryPeriodPreferenceLabel[segment.period]} · 计费 ${segment.paidGiftTimes} 次${segment.promotionalGiftTimes ? ` · 加赠 ${segment.promotionalGiftTimes} 次` : ""} · ${segment.dailyGiftTimes} 次/日`,
              children: fee(segment.unitPriceCents, "gift_times"),
            })),
          ]} />,
        }} />}
    {current?.data ? <ListPagination page={page} pageSize={pageSize} total={current.data.total} onChange={changePage} label="规则快照分页" /> : null}
  </Flex>;
}
