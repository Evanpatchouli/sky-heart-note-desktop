import { useEffect, useState } from "react";
import { Card, Flex, Input, Select, Typography } from "antd";
import { clubPenaltyPostingLabel, clubSettlementPostingLabel, serviceBusinessLabels, servicePostingLabel, type ClubBalanceEntry, type PersonalClubBalance } from "@sky-club/common";
import type { ListFilterField } from "@sky-club/common/list-filters";
import { Link } from "react-router";
import { useAuthSession } from "@sky-club/common/web-auth";
import FilteredRecordList from "#/components/FilteredRecordList";
import Header from "#/components/Header";
import { employeeRequest } from "#/service/request";
import { requestMessage } from "../club-assignments/types";
import { money, showDate } from "./adjustment-summary";
import { Withdrawals } from "./withdrawals";

const balancePostingLabels = {
  ...clubSettlementPostingLabel, ...servicePostingLabel, withdrawal_payment: "提现实付", member_penalty: "已生效罚款",
  customer_compensation: "额外补偿实退", compensation_cash_correction: "补偿实退更正",
} satisfies Record<ClubBalanceEntry["kind"], string>;

type BalanceFilters = { orderId?: string; kind?: ClubBalanceEntry["kind"] };
const balanceFilterFields: ListFilterField<BalanceFilters>[] = [
  { name: "orderId", label: "订单号", width: 190, control: <Input allowClear placeholder="输入订单号" maxLength={24} /> },
  { name: "kind", label: "入账科目", width: 150, control: <Select allowClear placeholder="全部科目"
    options={Object.entries(balancePostingLabels).map(([value, label]) => ({ value, label }))} /> },
];

function OrderLink({ entry }: { entry: ClubBalanceEntry }) {
  if (!entry.orderId) return null;
  if ("businessType" in entry) {
    const route = entry.kind === "service_dispatch_fee" ? "/club/dispatch" : "/club/assignments";
    const params = new URLSearchParams({ business: entry.businessType, serviceOrder: entry.orderId });
    return <Link to={`${route}?${params}`}>查看{serviceBusinessLabels[entry.businessType]}订单</Link>;
  }
  const dispatch = entry.kind === "dispatch_fee" || entry.kind === "personal_discount";
  if (!dispatch && entry.kind !== "member_reward") return null;
  const route = dispatch ? "/club/dispatch" : "/club/assignments";
  return <Link to={`${route}?orderId=${encodeURIComponent(entry.orderId)}`}>查看送心订单</Link>;
}

export default function MemberBalance() {
  const { token } = useAuthSession();
  return <>
    <Header />
    <main className="club-claim-page">
      <Typography.Title level={2}>个人余额</Typography.Title>
      <BalanceEntries key={token} />
    </main>
  </>;
}

function BalanceEntries() {
  const [data, setData] = useState<PersonalClubBalance>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const refresh = () => setAttempt(value => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    employeeRequest<PersonalClubBalance>("club/balance", "GET", undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(reason => { if (!controller.signal.aborted) setError(requestMessage(reason)); });
    return () => controller.abort();
  }, [attempt]);

  return <Flex vertical gap="middle"><Withdrawals onSaved={refresh} /><Card size="small" title="已入账余额">
    <Flex vertical gap="middle">
      {!error && data ? <Typography.Title level={3} style={{ margin: 0 }}>{money(data.balanceCents)}</Typography.Title> : null}
      <FilteredRecordList<ClubBalanceEntry, BalanceFilters> label="个人入账流水" fields={balanceFilterFields} defaults={{}}
        items={data?.entries} error={error} empty="暂无入账流水" refresh={refresh}
        matches={(entry, { orderId, kind }) => {
          const id = orderId?.trim().toLowerCase();
          return (!id || !!entry.orderId?.toLowerCase().includes(id)) && (!kind || kind === entry.kind);
        }}
        renderItem={entry => <Card size="small" key={entry.eventId}>
          <Flex vertical>
            <Typography.Text strong>{balancePostingLabels[entry.kind]}
              {"correctionRequestId" in entry && entry.kind !== "compensation_cash_correction" ? "（日报更正）" : ""} · {money(entry.amountCents)}</Typography.Text>
            <Typography.Text>{entry.reason}</Typography.Text>
            {"withdrawalId" in entry ? <Typography.Text type="secondary" copyable>提现申请 {entry.withdrawalId}</Typography.Text> : null}
            {entry.orderId ? <Typography.Text type="secondary" copyable>{entry.orderId}</Typography.Text> : null}
            <OrderLink entry={entry} />
            <Typography.Text type="secondary">{showDate(entry.occurredAt)}</Typography.Text>
          </Flex>
        </Card>} />
    </Flex>
  </Card>
    {!error && data?.pendingPenalties.length ? <Card size="small" title="未入账的罚款">
      <Flex gap="small" vertical>{data.pendingPenalties.map(penalty => <div key={penalty.id}>
        <Typography.Text strong>{money(penalty.amountCents)} · {penalty.reason}</Typography.Text>
        <div>{clubPenaltyPostingLabel[penalty.penaltyPosting]}</div>
        {penalty.decidedAt ? <div>{showDate(penalty.decidedAt)}</div> : null}
      </div>)}</Flex>
    </Card> : null}
  </Flex>;
}
