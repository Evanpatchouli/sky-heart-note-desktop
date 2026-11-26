import { useEffect, useState } from "react";
import { Alert, Button, Card, Col, Flex, Row, Spin, Typography } from "antd";
import type { ClubFinanceOverview } from "@sky-club/common";
import { getClubFinanceOverview } from "@/api/club-finance.api";
import { orderMoney } from "./dashboard-shared";

export default function FinanceOverview({ revision, onRefresh }: { revision: number; onRefresh: () => void }) {
  const [result, setResult] = useState<{ revision: number; data?: ClubFinanceOverview; error?: string }>();
  const current = result?.revision === revision ? result : undefined;
  useEffect(() => {
    let live = true;
    getClubFinanceOverview().then(data => { if (live) setResult({ revision, data }); })
      .catch(error => { if (live) setResult({ revision, error: error?.message || "财务概览加载失败" }); });
    return () => { live = false; };
  }, [revision]);
  return <Flex vertical gap="small" aria-label="财务概览">
    <Flex justify="space-between" align="center" wrap gap="small">
      <Typography.Text strong>财务概览 · 送心、代跑及陪玩</Typography.Text>
      <Button size="small" onClick={onRefresh}>刷新财务概览</Button>
    </Flex>
    {current?.error ? <Alert type="error" showIcon title={current.error} action={<Button onClick={onRefresh}>重试</Button>} /> : !current?.data ?
      <Spin aria-label="加载财务概览" /> : <Row gutter={[12, 12]}>
        {[
          { title: "客户实收", value: orderMoney(current.data.receivedCents) },
          { title: "退款后净实收", value: orderMoney(current.data.netReceivedCents) },
          { title: "待结单金额", value: orderMoney(current.data.readyNetCents), note: `${current.data.readyOrders} 笔 · 净实收` },
          { title: "团费已入账净额", value: orderMoney(current.data.clubBalanceCents) },
        ].map(({ title, value, note }) => <Col key={title} xs={12} md={6}>
          <Card size="small" style={{ height: "100%" }}><Flex vertical gap={4}>
            <Typography.Text type="secondary">{title}</Typography.Text>
            <Typography.Text strong style={{ fontSize: 20, overflowWrap: "anywhere" }}>{value}</Typography.Text>
            {note ? <Typography.Text type="secondary">{note}</Typography.Text> : null}
          </Flex></Card>
        </Col>)}
      </Row>}
  </Flex>;
}
