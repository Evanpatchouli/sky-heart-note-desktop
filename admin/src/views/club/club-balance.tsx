import { useEffect, useState } from "react";
import { Alert, Button, Flex, Form, Input, Select, Table, Typography } from "antd";
import { serviceBusinessLabels, USER_ID_PATTERN, type ClubLedgerAccount, type ClubLedgerEntry, type ClubLedgerPage, type ServiceBusinessType } from "@sky-club/common";
import { ListPagination } from "@sky-club/common/pagination";
import { ListFilterBar, type ListFilterField } from "@sky-club/common/list-filters";
import { getClubLedger } from "@/api/club-finance.api";
import { orderMoney, postingLabel } from "./dashboard-shared";
import { useListSearchParams, usePageCorrection } from "./list-search-params";

type LedgerFilters = { account?: ClubLedgerAccount; memberId?: string };
const ledgerDefaults: LedgerFilters = { account: "all", memberId: "" };
const accountOptions: { value: ClubLedgerAccount; label: string }[] = [
  { value: "all", label: "全部账户" }, { value: "club", label: "团费账户" }, { value: "member", label: "个人账户" },
];

function LedgerAccountFilter({ value, onChange, ...props }: {
  id?: string; value?: ClubLedgerAccount; onChange?: (account: ClubLedgerAccount) => void;
}) {
  const form = Form.useFormInstance<LedgerFilters>();
  return <Select<ClubLedgerAccount> {...props} value={value} options={accountOptions} onChange={account => {
    onChange?.(account);
    form.setFieldValue("memberId", "");
  }} />;
}

const ledgerFields: ListFilterField<LedgerFilters>[] = [
  { name: "account", label: "流水账户", width: 132, control: <LedgerAccountFilter /> },
  { name: "memberId", label: "团员 ID", width: 140, control: <Input allowClear placeholder="团员四位 ID" maxLength={4} />,
    rules: [{ transform: (value?: string) => value?.trim().toUpperCase(), pattern: USER_ID_PATTERN, message: "请输入有效的团员四位 ID" }] },
];

export default function ClubBalanceCard({ revision, onOpen }: {
  revision: number;
  onOpen: (id: string, business?: ServiceBusinessType, calculationId?: string) => void;
}) {
  const { params, page, pageSize, update, changePage } = useListSearchParams("ledgerPage", "ledgerPageSize");
  const accountValue = params.get("ledgerAccount");
  const account = accountValue === "club" || accountValue === "member" ? accountValue : "all";
  const memberValue = params.get("ledgerMember") ?? "";
  const memberId = account === "member" && USER_ID_PATTERN.test(memberValue) ? memberValue : undefined;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: ClubLedgerPage; error?: string }>();
  const key = JSON.stringify([account, memberId, page, pageSize, attempt, revision]);
  const current = result?.key === key ? result : undefined;
  const data = current?.data;
  const refresh = () => setAttempt(value => value + 1);

  useEffect(() => {
    let active = true;
    getClubLedger({ account, memberUserId: memberId, page, pageSize }).then(value => { if (active) setResult({ key, data: value }); })
      .catch(error => { if (active) setResult({ key, error: error?.message || "入账流水加载失败" }); });
    return () => { active = false; };
  }, [key, account, memberId, page, pageSize]);
  usePageCorrection(page, pageSize, data?.total, changePage);

  function apply(values: LedgerFilters) {
    const id = values.memberId?.trim().toUpperCase() || undefined;
    update({ ledgerAccount: id ? "member" : values.account === "all" ? undefined : values.account,
      ledgerMember: id, ledgerPage: undefined });
  }

  return <Flex vertical gap="middle" aria-label="全部入账流水">
    <ListFilterBar<LedgerFilters> label="入账流水筛选" values={{ account, memberId: memberId ?? "" }} defaults={ledgerDefaults}
      fields={ledgerFields} onSearch={apply} onClear={() => apply(ledgerDefaults)} onRefresh={refresh} refreshing={!current} />
    {data?.balanceCents != null ? <Typography.Text strong>
      {memberId ? `个人已入账余额 · ${memberId}` : "团费已入账净额"} {orderMoney(data.balanceCents)}
    </Typography.Text> : null}
    {current?.error ? <Alert type="error" showIcon title={current.error} action={<Button onClick={refresh}>重试</Button>} /> :
      <Table<ClubLedgerEntry> rowKey={entry => `${entry.eventId}:${entry.memberUserId ?? "club"}`} dataSource={data?.items ?? []}
        loading={!current} size="small" pagination={false} locale={{ emptyText: memberId ? "该 ID 暂无入账流水" : "暂无入账流水" }} columns={[
          { title: "账户、科目及依据", render: (_, entry) => {
            const business = "businessType" in entry ? entry.businessType : undefined;
            const id = entry.memberUserId;
            const nickname = id ? data?.memberNames[id] : undefined;
            const accountName = !id ? "团费" : nickname ? `${nickname}（${id}）` : `团员 ${id}`;
            const calculation = "calculationId" in entry ? ("revisedCalculationId" in entry ? entry.revisedCalculationId : undefined) ?? entry.calculationId : undefined;
            return <Flex vertical style={{ overflowWrap: "anywhere" }}>
              <Typography.Text strong>{accountName} · {postingLabel(entry)}</Typography.Text>
              <Typography.Text type="secondary">{new Date(entry.occurredAt).toLocaleString("zh-CN")} · {entry.reason}</Typography.Text>
              <Typography.Text type="secondary">流水 {entry.eventId}</Typography.Text>
              {"withdrawalId" in entry ? <Typography.Text>提现申请 {entry.withdrawalId}{entry.transferReference ? ` · ${entry.transferReference}` : ""}</Typography.Text> : null}
              {"adjustmentId" in entry ? <Typography.Text>调整单 {entry.adjustmentId}</Typography.Text> : null}
              {entry.orderId ? <Button type="link" size="small" style={{ alignSelf: "flex-start", paddingInline: 0, whiteSpace: "normal", height: "auto", textAlign: "left" }}
                onClick={() => onOpen(entry.orderId!, business, calculation)}>核对{business ? serviceBusinessLabels[business] : "送心"}订单 {entry.orderId}</Button> : null}
            </Flex>;
          } },
          { title: "发生额", align: "right", width: 100, render: (_, entry) => <Typography.Text strong style={{ whiteSpace: "nowrap" }}>
            {entry.amountCents > 0 ? "+" : ""}{orderMoney(entry.amountCents)}
          </Typography.Text> },
        ]} />}
    {data ? <ListPagination page={page} pageSize={pageSize} total={data.total ?? 0} onChange={changePage} label="入账流水分页" /> : null}
  </Flex>;
}
