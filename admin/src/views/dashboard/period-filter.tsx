import { useState } from "react";
import { Button, Popover } from "antd";
import { CalendarOutlined, DownOutlined } from "@ant-design/icons";
import type { DashboardPeriod } from "@sky-club/common";

import { dayMs, presets, type PeriodSelection } from "./use-dashboard-period";

function CustomDates({ period, today, apply }: {
  period: DashboardPeriod; today: string; apply: (period: DashboardPeriod) => void;
}) {
  const [startDate, setStart] = useState(period.startDate);
  const [endDate, setEnd] = useState(period.endDate);
  const length = (Date.parse(endDate) - Date.parse(startDate)) / dayMs + 1;
  const valid = startDate && endDate && length >= 1 && length <= 90 && endDate <= today;
  return <form className="bi-date-form" onSubmit={event => {
    event.preventDefault();
    if (valid) apply({ startDate, endDate });
  }}>
    <strong>自定义分析周期</strong>
    <label>开始日期<input type="date" required max={today} value={startDate} onChange={e => setStart(e.target.value)} /></label>
    <label>结束日期<input type="date" required min={startDate} max={today} value={endDate} onChange={e => setEnd(e.target.value)} /></label>
    <small>按北京时间统计，最多可选 90 天。</small>
    <Button htmlType="submit" type="primary" disabled={!valid}>应用日期</Button>
  </form>;
}

export function PeriodFilter({ selection, period, today, onChange }: {
  selection: PeriodSelection; period: DashboardPeriod; today: string; onChange: (selection: PeriodSelection) => void;
}) {
  const [open, setOpen] = useState(false);
  return <div className="bi-period-control" role="group" aria-label="分析周期">
    <CalendarOutlined aria-hidden />
    {presets.map(days => <button type="button" key={days} aria-pressed={selection === days}
      onClick={() => { setOpen(false); onChange(days); }}>近 {days} 天</button>)}
    <Popover trigger="click" placement="bottomRight" open={open} onOpenChange={setOpen} destroyOnHidden
      content={<CustomDates key={period.startDate + period.endDate} period={period} today={today}
        apply={value => { onChange(value); setOpen(false); }} />}>
      <button type="button" aria-expanded={open} aria-pressed={typeof selection !== "number"}>自定义 <DownOutlined /></button>
    </Popover>
  </div>;
}
