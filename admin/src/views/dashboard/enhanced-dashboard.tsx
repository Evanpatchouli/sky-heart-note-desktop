import { useEffect, useState } from "react";
import { Link, useOutletContext } from "react-router";
import { Alert, Button, Card, Col, Empty, Flex, Row, Spin, Statistic, Typography, Space } from "antd";
import {
  RiseOutlined,
  FallOutlined,
  TrophyOutlined,
  DollarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
} from "@ant-design/icons";
import { formatCentsAsYuan, type ClubDashboard } from "@sky-club/common";
import { getDashboard } from "@/api/club-dashboard.api";
import { useLoginStore } from "@/auth/store";
import type { AdminClubContext } from "../home";
import { dashboardOrderUrl, orderActionDetails, orderPerson, orderProgress, orderStatus, sourceLabels } from "../club/dashboard-shared";
import AnimatedNumber from "@/components/AnimatedNumber";
import OrderTrendChart from "@/components/charts/OrderTrendChart";
import StatusDistributionChart from "@/components/charts/StatusDistributionChart";
import SourceComparisonChart from "@/components/charts/SourceComparisonChart";
import FulfillmentGaugeChart from "@/components/charts/FulfillmentGaugeChart";
import HeatmapCalendarChart from "@/components/charts/HeatmapCalendarChart";
import TopMembersChart from "@/components/charts/TopMembersChart";

const money = (cents: number) => `${cents < 0 ? "−" : ""}¥${formatCentsAsYuan(Math.abs(cents))}`;

export default function EnhancedDashboard() {
  const token = useLoginStore(state => state.token);
  const { club, loadFailed, reload } = useOutletContext<AdminClubContext>();

  if (loadFailed) return <Alert type="error" showIcon title="俱乐部加载失败" action={<Button onClick={reload}>重试</Button>} />;
  if (club === undefined) return <Spin aria-label="加载俱乐部" />;

  const canReadOrders = !!club?.permissions.includes("CLUB_ORDERS_READ");
  const canReadFinance = !!club?.permissions.includes("CLUB_FINANCE_READ");
  if (!canReadOrders && !canReadFinance) return <Empty description="当前账号没有订单或财务查看权限" />;

  return <DashboardContent key={token} clubName={club?.name} canReadOrders={canReadOrders} canReadFinance={canReadFinance} />;
}

function DashboardContent({ clubName, canReadOrders, canReadFinance }: { clubName?: string; canReadOrders: boolean; canReadFinance: boolean }) {
  const [data, setData] = useState<ClubDashboard>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") setRevision(value => value + 1); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, []);

  useEffect(() => {
    let active = true;
    let timer: number;
    async function poll() {
      try {
        if (document.visibilityState === "visible") {
          const value = await getDashboard();
          if (active) { setData(value); setError(""); }
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : "仪表盘加载失败");
      } finally {
        if (active) timer = window.setTimeout(() => void poll(), 30000);
      }
    }
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [canReadOrders, canReadFinance, revision]);

  if (error) return <Alert type="error" showIcon title={error} action={<Button onClick={() => setRevision(value => value + 1)}>重试</Button>} />;
  if (!data) return <Spin aria-label="加载运营仪表盘" size="large" tip="正在加载数据..." />;

  const operations = canReadOrders ? data.operations : undefined;
  const finance = canReadFinance ? data.finance : undefined;
  const analytics = data.analytics;

  return (
    <div style={{ padding: "16px 24px", background: "#f0f2f5", minHeight: "100vh" }}>
      <Flex justify="space-between" align="center" style={{ marginBottom: 24 }}>
        <div>
          <Typography.Title level={3} style={{ margin: 0 }}>
            俱乐部运营仪表盘
          </Typography.Title>
          <Typography.Text type="secondary">{clubName} · 数据分析中心</Typography.Text>
        </div>
        <Button type="primary" onClick={() => setRevision(value => value + 1)}>
          刷新数据
        </Button>
      </Flex>

      {/* 核心指标卡片 */}
      {operations && (
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          <Col xs={24} sm={12} lg={6}>
            <Card hoverable>
              <Statistic
                title="待派发订单"
                value={operations.pendingOrders}
                prefix={<ClockCircleOutlined />}
                suffix="笔"
                valueStyle={{ color: "#faad14" }}
              />
              <Link to={dashboardOrderUrl({ metric: "pending_dispatch" })}>查看详情 →</Link>
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <Card hoverable>
              <Statistic
                title="可承接次数"
                value={operations.claimableGiftTimes}
                prefix={<RiseOutlined />}
                suffix="次"
                valueStyle={{ color: "#1890ff" }}
              />
              <Link to={dashboardOrderUrl({ metric: "claimable" })}>查看详情 →</Link>
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <Card hoverable>
              <Statistic
                title="已履约次数"
                value={operations.deliveredGiftTimes}
                prefix={<CheckCircleOutlined />}
                suffix="次"
                valueStyle={{ color: "#52c41a" }}
              />
              <Link to={dashboardOrderUrl({ metric: "fulfilled" })}>查看详情 →</Link>
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={6}>
            <Card hoverable>
              <Statistic
                title="改价退款待办"
                value={operations.actionOrders}
                prefix={<FallOutlined />}
                suffix="笔"
                valueStyle={{ color: "#f5222d" }}
              />
              <Link to={dashboardOrderUrl({ metric: "action_required" })}>查看详情 →</Link>
            </Card>
          </Col>
        </Row>
      )}

      {/* 财务指标 */}
      {finance && analytics && (
        <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
          <Col xs={24} sm={12} lg={8}>
            <Card hoverable style={{ background: "linear-gradient(135deg, #667eea 0%, #764ba2 100%)", color: "white" }}>
              <Statistic
                title={<span style={{ color: "rgba(255,255,255,0.85)" }}>总收入</span>}
                value={analytics.totalRevenue}
                prefix={<DollarOutlined />}
                formatter={(value) => <AnimatedNumber value={Number(value)} format={(v) => money(v)} />}
                valueStyle={{ color: "white" }}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={8}>
            <Card hoverable style={{ background: "linear-gradient(135deg, #f093fb 0%, #f5576c 100%)", color: "white" }}>
              <Statistic
                title={<span style={{ color: "rgba(255,255,255,0.85)" }}>平均订单价值</span>}
                value={analytics.averageOrderValue}
                prefix={<TrophyOutlined />}
                formatter={(value) => <AnimatedNumber value={Number(value)} format={(v) => money(v)} />}
                valueStyle={{ color: "white" }}
              />
            </Card>
          </Col>
          <Col xs={24} sm={12} lg={8}>
            <Card hoverable style={{ background: "linear-gradient(135deg, #4facfe 0%, #00f2fe 100%)", color: "white" }}>
              <Statistic
                title={<span style={{ color: "rgba(255,255,255,0.85)" }}>团费余额</span>}
                value={finance.clubBalanceCents}
                formatter={(value) => <AnimatedNumber value={Number(value)} format={(v) => money(v)} />}
                valueStyle={{ color: "white" }}
              />
              <Link to="/club/settlements" style={{ color: "white", textDecoration: "underline" }}>
                查看财务 →
              </Link>
            </Card>
          </Col>
        </Row>
      )}

      {/* 图表区域 */}
      {analytics && (
        <>
          <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
            <Col xs={24} lg={16}>
              <Card>
                <OrderTrendChart data={analytics.trends} />
              </Card>
            </Col>
            <Col xs={24} lg={8}>
              <Card>
                <FulfillmentGaugeChart rate={analytics.fulfillmentRate} />
              </Card>
            </Col>
          </Row>

          <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
            <Col xs={24} lg={12}>
              <Card>
                <StatusDistributionChart data={analytics.statusStats} />
              </Card>
            </Col>
            <Col xs={24} lg={12}>
              <Card>
                {operations && <SourceComparisonChart data={operations.sources} />}
              </Card>
            </Col>
          </Row>

          {canReadOrders && analytics.topMembers.length > 0 && (
            <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
              <Col span={24}>
                <Card>
                  <TopMembersChart data={analytics.topMembers} />
                </Card>
              </Col>
            </Row>
          )}

          <Row gutter={[16, 16]} style={{ marginBottom: 24 }}>
            <Col span={24}>
              <Card>
                <HeatmapCalendarChart data={analytics.heatmap} />
              </Card>
            </Col>
          </Row>
        </>
      )}

      {/* 待办事项 */}
      {operations && (
        <Card
          title="派单与履约待办"
          extra={<Link to={dashboardOrderUrl({ metric: "attention" })}>全部待办（{operations.attentionOrders}）</Link>}
          style={{ marginBottom: 24 }}
        >
          {operations.attention.length ? (
            <Space direction="vertical" style={{ width: "100%" }} size="middle">
              {operations.attention.map(row => (
                <Card key={row.orderId} size="small" hoverable>
                  <Flex justify="space-between" align="center" gap="small" wrap>
                    <Flex vertical gap={4} style={{ overflowWrap: "anywhere" }}>
                      <Typography.Text strong style={{ fontSize: 16 }}>{row.recipientGameAccount}</Typography.Text>
                      <Typography.Text type="secondary">{row.orderId} · {sourceLabels[row.source]}</Typography.Text>
                    </Flex>
                    <Typography.Text>派单人 {orderPerson(row.dispatcherNickname, row.dispatcherUserId, "待分配")}</Typography.Text>
                    <Typography.Text>{orderProgress(row).label}</Typography.Text>
                    {orderStatus(row)}
                    {orderActionDetails(row)}
                    <Link to={dashboardOrderUrl({ metric: "attention", order: row.orderId })}>查看详情</Link>
                  </Flex>
                </Card>
              ))}
            </Space>
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无待处理订单" />
          )}
        </Card>
      )}

      {/* 结算核对 */}
      {finance && (
        <Card title="结算核对" extra={<Link to="/club/settlements">财务核对</Link>}>
          <Space direction="vertical" style={{ width: "100%" }}>
            <Link to={dashboardOrderUrl({ metric: "ready_to_close" })}>
              待结单 {finance.readyOrders} 笔 · 净实收 {money(finance.readyNetCents)}
            </Link>
            {finance.ready.length ? (
              finance.ready.map(row => (
                <Link key={row.orderId} to={`/club/settlements?order=${encodeURIComponent(row.orderId)}`}>
                  核对订单 {row.orderId} · {money(row.netReceivedCents)}
                </Link>
              ))
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无待结单订单" />
            )}
          </Space>
        </Card>
      )}
    </div>
  );
}
