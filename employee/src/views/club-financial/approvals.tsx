import { useEffect, useState } from "react";
import { Alert, Button, Card, Flex, Form, Input, Modal, Select, Tabs, Typography } from "antd";
import type { ClubAdjustmentDecision, ClubAdjustmentList, ClubAdjustmentRecord } from "@sky-club/common";
import type { ListFilterField } from "@sky-club/common/list-filters";
import { useAuthSession } from "@sky-club/common/web-auth";
import FilteredRecordList from "#/components/FilteredRecordList";
import Header from "#/components/Header";
import { employeeRequest } from "#/service/request";
import { requestMessage } from "../club-assignments/types";
import { AdjustmentSummary, money } from "./adjustment-summary";
import SettlementCorrectionApprovals from "./settlement-correction-approvals";
import { WithdrawalReviews } from "./withdrawals";

const route = "club/financial-adjustments";
type Decision = { row: ClubAdjustmentRecord; decision: ClubAdjustmentDecision };
type AdjustmentFilters = { orderId?: string; kind?: ClubAdjustmentRecord["kind"] };
const adjustmentFields: ListFilterField<AdjustmentFilters>[] = [
  { name: "orderId", label: "订单号", width: 190, control: <Input allowClear placeholder="输入订单号" maxLength={24} /> },
  { name: "kind", label: "调整类型", width: 140, control: <Select allowClear placeholder="全部类型"
    options={[{ value: "member_penalty", label: "罚款" }, { value: "customer_compensation", label: "额外补偿" }]} /> },
];

export default function AdjustmentApprovals() {
  const { token } = useAuthSession();
  return <>
    <Header />
    <main className="club-claim-page">
      <Typography.Title level={2}>调整审批</Typography.Title>
      <Tabs key={token} items={[
        { key: "adjustments", label: "罚款与补偿", children: <PendingApprovals /> },
        { key: "settlements", label: "结单更正", children: <SettlementCorrectionApprovals /> },
        { key: "withdrawals", label: "提现审批", children: <WithdrawalReviews /> },
      ]} />
    </main>
  </>;
}

function PendingApprovals() {
  const [data, setData] = useState<ClubAdjustmentList>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<Decision>();
  const [result, setResult] = useState("");
  const refresh = () => setAttempt(value => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    employeeRequest<ClubAdjustmentList>(route, "GET", undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(reason => { if (!controller.signal.aborted) setError(requestMessage(reason)); });
    return () => controller.abort();
  }, [attempt]);

  return <Flex vertical gap="middle">
    {result ? <Alert type="success" showIcon title={result} /> : null}
    <FilteredRecordList<ClubAdjustmentRecord, AdjustmentFilters> label="待审批调整" fields={adjustmentFields} defaults={{}}
      items={data?.records} error={error} refresh={refresh} empty="暂无待确认调整"
      matches={(row, { orderId, kind }) => {
        const id = orderId?.trim().toLowerCase();
        return (!id || !!row.orderId?.toLowerCase().includes(id)) && (!kind || kind === row.kind);
      }}
      renderItem={row => <Card size="small" key={row.id}>
        <AdjustmentSummary row={row} names={data?.memberNames ?? {}} showOrder />
        <Flex gap="small" wrap="wrap">
          <Button type="primary" onClick={() => { setResult(""); setPending({ row, decision: "approved" }); }}>批准</Button>
          <Button danger onClick={() => { setResult(""); setPending({ row, decision: "rejected" }); }}>驳回</Button>
        </Flex>
      </Card>} />
    {pending ? <ReviewAdjustment action={pending} close={() => setPending(undefined)} onSaved={record => {
      setPending(undefined);
      setData(previous => previous ? { ...previous, records: previous.records.filter(row => row.id !== record.id) } : previous);
      setResult(record.status === "rejected" ? "调整已驳回" : record.kind === "member_penalty" ? "罚款已生效" : "补偿已批准，待派单人登记实退");
      refresh();
    }} /> : null}
  </Flex>;
}

function ReviewAdjustment({ action, close, onSaved }: { action: Decision; close: () => void; onSaved: (record: ClubAdjustmentRecord) => void }) {
  const [form] = Form.useForm<{ reason?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const approved = action.decision === "approved";
  const label = action.row.kind === "member_penalty" ? "罚款" : "额外补偿";

  async function submit(fields: { reason?: string }) {
    if (busy) return;
    const reason = fields.reason?.trim();
    setBusy(true);
    setError("");
    try {
      onSaved(await employeeRequest<ClubAdjustmentRecord>(`${route}/${action.row.id}/decision`, "PATCH", {
        expectedRevision: action.row.revision, decision: action.decision, ...(reason ? { reason } : {}),
      }));
    } catch (issue) {
      setError(requestMessage(issue));
    } finally {
      setBusy(false);
    }
  }

  return <Modal open title={`${approved ? "批准" : "驳回"}${label}`} okText={approved ? "确认批准" : "确认驳回"}
    cancelText="取消" onOk={form.submit} confirmLoading={busy} onCancel={() => { if (!busy) close(); }}>
    <Typography.Paragraph>{label} {money(action.row.amountCents)} · {action.row.reason}</Typography.Paragraph>
    {approved ? <Typography.Paragraph type="secondary">{action.row.kind === "member_penalty"
      ? "罚款批准后生效，随订单结单扣记并归入团费。" : "批准后由本单派单人核实线下退款并登记。"}</Typography.Paragraph> : null}
    <Form form={form} layout="vertical" onFinish={submit} disabled={busy}>
      <Form.Item name="reason" label="审核说明（选填）"><Input.TextArea maxLength={240} /></Form.Item>
      {error ? <Alert type="error" showIcon title={error} /> : null}
    </Form>
  </Modal>;
}
