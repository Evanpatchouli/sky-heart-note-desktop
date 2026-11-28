import { Descriptions, Flex, Grid, Tag, Typography } from "antd";
import { FilterableTable } from "@/components/FilterableTable";
import { commissionBasisLabel, deliveryPeriodPreferenceLabel, type DashboardOrderDetail, type GiftDayAllocation, type GiftWindow } from "@sky-club/common";
import { orderMoney, orderPerson, orderProgress, orderStatus, received, sourceLabels } from "./dashboard-shared";

function dateRange({ startDate, endDate }: GiftWindow) {
  return startDate === endDate ? startDate : `${startDate} 至 ${endDate}`;
}

function DailySchedule({ days }: { days: GiftDayAllocation[] }) {
  return days.map(day => <div key={day.startDate}>{dateRange(day)} · 每日 {day.dailyGiftTimes} 次</div>);
}

export default function OrderFacts({ row, onRefresh, refreshing }: {
  row: DashboardOrderDetail; onRefresh: () => void; refreshing: boolean;
}) {
  const { sm } = Grid.useBreakpoint();
  const columns = sm ? 2 : 1;
  const unit = row.priceUnit === "gift_times" ? "次" : "颗";
  const assigned = row.members.reduce((total, member) => total + member.assigned, 0);
  const scheduledMembers = row.members.filter(member => member.schedules?.length);
  const { pricing, finance } = row;
  const suborders = row.suborders ?? [];
  const suborderByIndex = new Map(suborders.map(suborder => [suborder.segmentIndex, suborder]));
  const suborderById = new Map(suborders.map(suborder => [suborder.id, suborder]));
  const dispatchByIndex = new Map(row.dispatchSegments.map(segment => [segment.segmentIndex, segment]));
  const pricingTitle = pricing.stage === "published" ? "派发时规则" : pricing.stage === "quote" ? "待派发报价" : "尚未报价";
  const commissionUnit = pricing.basis === "received_hearts" ? "到账颗" : "次";

  return <Flex vertical gap="middle">
    <Flex vertical gap={4}>
      <Flex wrap align="center" gap={8}><Typography.Title level={4} style={{ margin: 0, overflowWrap: "anywhere" }}>{row.title || row.recipientGameAccount}</Typography.Title>{orderStatus(row)}</Flex>
      <Typography.Text type="secondary" copyable style={{ overflowWrap: "anywhere" }}>{row.orderId}</Typography.Text>
    </Flex>
    <Descriptions title={row.priceUnit === "gift_times" ? "总订单派发信息" : "派发信息"} bordered size="small" column={columns} items={[
      { key: "source", label: "订单来源", children: sourceLabels[row.source] },
      { key: "customer", label: "老板", children: orderPerson(row.customerName, row.customerUserId, "未登记") },
      { key: "account", label: "收心游戏号", children: row.recipientGameAccount },
      { key: "dispatcher", label: "派单人", children: orderPerson(row.dispatcherNickname, row.dispatcherUserId, "待分配") },
      { key: "target", label: "派发安排", span: columns, children: row.dispatchSegments.length ?
        <Flex vertical gap="small">{row.dispatchSegments.map(segment => <div key={suborderByIndex.get(segment.segmentIndex)?.id ?? segment.segmentIndex}>
          {segment.window ? <>
            <Typography.Text strong>子订单 {segment.segmentIndex + 1}{segment.period && ` · ${deliveryPeriodPreferenceLabel[segment.period]}`}</Typography.Text>
            <div>{dateRange(segment.window)}{segment.dailyGiftTimes !== undefined && ` · 约定每日 ${segment.dailyGiftTimes} 次`}</div>
          </> : null}
          {segment.public && <div>公开抢单</div>}
          {segment.directed.map((target, index) => <div key={index}>
            {orderPerson(target.nickname, target.userId, "未登记")} {target.amount} {unit}（{target.accepted ? "已承接" : "待承接"}）
            {target.pendingSchedule?.length ? <DailySchedule days={target.pendingSchedule} /> : null}
          </div>)}
          {!segment.public && !segment.directed.length ? "暂无派发对象" : null}
        </div>)}</Flex> : row.dispatchStatus === "published" ? "暂无可核对的派发对象" : "待派发" },
    ]} />
    {suborders.length > 0 && <Descriptions title="送心子订单" bordered size="small" column={1}
      items={suborders.map(suborder => {
        const dispatch = dispatchByIndex.get(suborder.segmentIndex);
        const window = dispatch?.window ?? (suborder.startDate && suborder.endDate ? { startDate: suborder.startDate, endDate: suborder.endDate } : undefined);
        return { key: suborder.id, label: `子订单 ${suborder.segmentIndex + 1}`, children: <Flex vertical gap={4}>
          <div>{suborder.period ? `${deliveryPeriodPreferenceLabel[suborder.period]} · ` : ""}
            {suborder.kind === "promotion" ? `促销赠送 ${suborder.promotionalGiftTimes ?? 0} 次` : `付费 ${suborder.paidGiftTimes} 次`}
            {suborder.dailyGiftTimes === undefined ? "" : ` · 每日 ${suborder.dailyGiftTimes} 次`}
            {finance && suborder.unitPriceCents !== undefined && suborder.kind !== "promotion" ? ` · ${orderMoney(suborder.unitPriceCents)}/次` : ""}</div>
          <div>{window ? dateRange(window) : "待排期"} <Tag>{suborder.stoppedAt ? "已停送" : dispatch ? "已派发" : row.status === "cancelled" ? "已取消" : "待派发"}</Tag></div>
          <Typography.Text type="secondary" copyable style={{ overflowWrap: "anywhere" }}>{suborder.id}</Typography.Text>
        </Flex> };
      })} />}
    <div>
      <Typography.Title level={5}>承接与交付</Typography.Title>
      <Typography.Paragraph>{orderProgress(row).label} · 已承接 {assigned} {unit}
        {row.reportedGiftTimes !== null ? ` · 实际已送 ${row.reportedGiftTimes} 次` : ""}
        {row.claimableGiftTimes ? ` · 可承接 ${row.claimableGiftTimes} 次` : ""}
        {` · 到账 ${received(row.knownReceivedHearts, row.unknownReceivedLines, row.knownReceivedLines)}`}</Typography.Paragraph>
      <FilterableTable rowKey="userId" size="small" dataSource={row.members}
        onRefresh={onRefresh} refreshing={refreshing}
        listLabel="承接与交付明细" filterLabel="搜索送心员昵称或 ID" searchText={member => [member.nickname, member.userId].join(" ")}
        locale={{ emptyText: "暂无承接记录" }} columns={[
          { title: "送心员", key: "member", render: (_, member) => orderPerson(member.nickname, member.userId, "未登记") },
          ...(sm || row.priceUnit === "hearts" ? [{ title: "承接份额", dataIndex: "assigned", align: "right" as const,
            render: (value: number) => `${value} ${unit}` }] : [
            { title: "承接与履约", key: "performance", render: (_: unknown, member: DashboardOrderDetail["members"][number]) => <Flex vertical>
              <Typography.Text>承接 {member.assigned} 次</Typography.Text>
              <Typography.Text type="secondary">实际已送 {member.reportedGiftTimes} 次</Typography.Text>
              <Typography.Text type="secondary">计入履约 {member.deliveredGiftTimes} 次</Typography.Text>
            </Flex> },
          ]),
          ...(sm && row.priceUnit === "gift_times" ? [
            { title: "实际已送", dataIndex: "reportedGiftTimes", align: "right" as const, render: (value: number) => `${value} 次` },
            { title: "计入履约", dataIndex: "deliveredGiftTimes", align: "right" as const, render: (value: number) => `${value} 次` },
          ] : []),
          { title: "本人到账", key: "received", align: "right", render: (_, member) => received(member.knownReceivedHearts, member.unknownReceivedLines, member.knownReceivedLines) },
        ]} />
    </div>
    {scheduledMembers.length > 0 ?
      <Descriptions title="团员子订单排期" bordered size="small" column={1} items={
        scheduledMembers.map(member => ({
          key: member.userId, label: orderPerson(member.nickname, member.userId, "未登记"),
          children: <Flex vertical gap="small">{member.schedules.map(segment => <div key={segment.segmentIndex}>
            <Typography.Text strong>子订单 {segment.segmentIndex + 1}</Typography.Text>
            <DailySchedule days={segment.days} />
          </div>)}</Flex>,
        }))
      } /> : null}
    <Descriptions title={pricingTitle} bordered size="small" column={columns} items={[
      { key: "basis", label: "抽成口径", children: pricing.basis ? commissionBasisLabel[pricing.basis] : "待确认" },
      { key: "rule", label: pricing.stage === "unquoted" ? "当前规则版本" : "规则版本", children: pricing.ruleVersion === null ? "待确认" : `V${pricing.ruleVersion}` },
      { key: "revision", label: "报价版本", children: pricing.revision === null ? "待报价" : `V${pricing.revision}` },
      { key: "period", label: "时段偏好", children: pricing.periodPreference ? deliveryPeriodPreferenceLabel[pricing.periodPreference] : "未指定" },
      ...(finance ? [
        { key: "dispatchFee", label: "派抽", children: pricing.dispatchFeeCents == null ? "待确认" : `${orderMoney(pricing.dispatchFeeCents)} / ${commissionUnit}` },
        { key: "clubFee", label: "团抽", children: pricing.clubFeeCents == null ? "待确认" : `${orderMoney(pricing.clubFeeCents)} / ${commissionUnit}` },
      ] : []),
      { key: "segments", label: "原报价分段", span: columns, children: pricing.segments.length ? <Flex vertical gap={4}>
        {pricing.segments.map((segment, index) => <div key={index}>
          第 {index + 1} 段 · {deliveryPeriodPreferenceLabel[segment.period]} · 付费 {segment.paid} {unit}
          {segment.promotional ? ` · 赠送 ${segment.promotional} ${unit}` : ""}
          {segment.dailyGiftTimes === undefined ? "" : ` · 约定每日 ${segment.dailyGiftTimes} 次`}
          {segment.unitPriceCents === undefined ? "" : ` · ${orderMoney(segment.unitPriceCents)} / ${unit}`}
        </div>)}
      </Flex> : "暂无报价分段" },
    ]} />
    {finance ? <>
      <Descriptions title="收退款核对" bordered size="small" column={columns} items={[
        { key: "quote", label: "原报价", children: orderMoney(finance.quoteCents) },
        { key: "received", label: "原单实收", children: finance.originalReceivedCents === null ? "暂无记录" : orderMoney(finance.originalReceivedCents) },
        { key: "continuation", label: "续段实收", children: orderMoney(finance.continuationReceivedCents) },
        { key: "supplement", label: "改价实补", children: orderMoney(finance.supplementReceivedCents) },
        { key: "refundDue", label: "应退", children: orderMoney(finance.refundDueCents) },
        { key: "refunded", label: "实退", children: orderMoney(finance.refundedCents) },
        { key: "remaining", label: "剩余应退", children: orderMoney(finance.refundRemainingCents) },
        { key: "net", label: "净实收", children: <Typography.Text strong>{orderMoney(finance.netReceivedCents)}</Typography.Text> },
      ]} />
      {finance.changes.map(change => <Descriptions title="改价与退款依据" key={change.id} bordered size="small" column={columns} items={[
        { key: "reason", label: "原因", span: columns, children: change.reason ?? "暂无记录" },
        ...(change.suborderId ? [{ key: "suborder", label: "所属子订单", children:
          suborderById.has(change.suborderId) ? `子订单 ${suborderById.get(change.suborderId)!.segmentIndex + 1}` : change.suborderId }] : []),
        ...(change.amount === null ? [] : [{ key: "quantity", label: "涉及份额", children: `${change.amount} ${unit}` }]),
        ...(change.targetPeriod ? [{ key: "period", label: "时段变更", children: `${change.originalPeriod ? `${deliveryPeriodPreferenceLabel[change.originalPeriod]} → ` : ""}${deliveryPeriodPreferenceLabel[change.targetPeriod]}` }] : []),
        ...(change.targetUnitPriceCents !== undefined ? [
          { key: "unitPrice", label: "单价变更", children: `${change.originalUnitPriceCents === undefined ? "" : `${orderMoney(change.originalUnitPriceCents)} → `}${orderMoney(change.targetUnitPriceCents)} / ${unit}` },
        ] : []),
        ...(change.supplementDueCents === undefined ? [] : [{ key: "supplement", label: "提报差额", children: orderMoney(change.supplementDueCents) }]),
        ...(change.refundBasisCents === undefined ? [] : [{ key: "refund", label: "退款依据金额", children: orderMoney(change.refundBasisCents) }]),
        ...(change.refundedCents === undefined ? [] : [{ key: "refunded", label: "子订单实退", children: orderMoney(change.refundedCents) }]),
        ...(change.refundRemainingCents === undefined ? [] : [{ key: "refundRemaining", label: "子订单待退", children: orderMoney(change.refundRemainingCents) }]),
      ]} />)}
    </> : null}
  </Flex>;
}
