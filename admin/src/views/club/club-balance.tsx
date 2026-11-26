import { useEffect, useState } from "react";
import { Alert, Button, Flex, Input, Select, Table, Typography } from "antd";
import { serviceBusinessLabels, USER_ID_PATTERN, type ClubLedgerAccount, type ClubLedgerEntry, type ClubLedgerPage, type ServiceBusinessType } from "@sky-club/common";
import { getClubLedger } from "@/api/club-finance.api";
import { orderMoney, postingLabel } from "./dashboard-shared";

export default function ClubBalanceCard({ revision, onOpen }: {
  revision: number;
  onOpen: (id: string, business?: ServiceBusinessType, calculationId?: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [memberId, setMemberId] = useState<string>();
  const [account, setAccount] = useState<ClubLedgerAccount>("all");
  const [cursors, setCursors] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: ClubLedgerPage; error?: string }>();
  const after = cursors.at(-1);
  const key = `${account}/${memberId ?? ""}/${after ?? ""}/${attempt}/${revision}`;
  const current = result?.key === key ? result : undefined;
  const data = current?.data;

  useEffect(() => {
    let active = true;
    getClubLedger(account, memberId, after).then(value => { if (active) setResult({ key, data: value }); })
      .catch(error => { if (active) setResult({ key, error: error?.message || "入账流水加载失败" }); });
    return () => { active = false; };
  }, [key, account, memberId, after]);

  return <Flex vertical gap="middle" aria-label="全部入账流水">
    <form onSubmit={event => {
      event.preventDefault();
      if (USER_ID_PATTERN.test(query)) { setAccount("member"); setMemberId(query); setCursors([]); }
    }}>
      <Flex wrap gap="small">
        <Select<ClubLedgerAccount> aria-label="流水账户" value={account} style={{ width: 126 }}
          options={[{ value: "all", label: "全部账户" }, { value: "club", label: "团费账户" }, { value: "member", label: "个人账户" }]}
          onChange={value => { setAccount(value); setMemberId(undefined); setCursors([]); }} />
        <Input aria-label="团员四位 ID" placeholder="团员四位 ID" maxLength={4} value={query}
          style={{ width: 146 }} onChange={event => setQuery(event.target.value.trim().toUpperCase())} />
        <Button htmlType="submit" disabled={!USER_ID_PATTERN.test(query)}>查询个人流水</Button>
        <Button onClick={() => setAttempt(value => value + 1)}>刷新流水</Button>
      </Flex>
    </form>
    {data?.balanceCents != null ? <Typography.Text strong>
      {memberId ? `个人已入账余额 · ${memberId}` : "团费已入账净额"} {orderMoney(data.balanceCents)}
    </Typography.Text> : null}
    {current?.error ? <Alert type="error" showIcon title={current.error} action={<Button onClick={() => setAttempt(value => value + 1)}>重试</Button>} /> :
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
    {after || data?.nextCursor ? <Flex gap="small">
      <Button disabled={!after} onClick={() => setCursors(value => value.slice(0, -1))}>上一页</Button>
      <Button disabled={!data?.nextCursor} onClick={() => {
        if (data?.nextCursor) setCursors(value => [...value, data.nextCursor!]);
      }}>下一页</Button>
    </Flex> : null}
  </Flex>;
}
