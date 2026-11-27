import { useMemo, useState, type KeyboardEvent } from "react";
import type { DashboardAnalytics } from "@sky-club/common";
import type { EChartsOption } from "echarts";
import { Chart, EmptyChart } from "./chart-surface";
import { axisLabel, colors, numberText } from "./chart-style";

type Orders = NonNullable<DashboardAnalytics["orders"]>;
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];
const shades = ["#edf2f7", "#cfdffb", "#99bcf5", "#6195e9", "#386cce", "#234b9c"];
function intensity(value: number, max: number) {
  return value > 0 ? Math.ceil(value * (shades.length - 1) / max) : 0;
}
function Scale({ max }: { max: number }) {
  return <div className="bi-heat-scale" aria-label={`颜色由浅至深，0 至 ${max} 笔`}>
    <small>0</small>{shades.map(color => <i key={color} style={{background: color}} />)}<small>{numberText(max)} 笔</small>
  </div>;
}
export default function HeatmapCalendarChart({ data }: { data: Orders["days"] }) {
  const [point, setPoint] = useState<string>();
  const months = useMemo(() => {
    const groups = new Map<string, { date: string; count: number; weekday: number; week: number }[]>();
    for (const day of data) {
      const month = day.date.slice(0, 7);
      const days = groups.get(month) ?? [];
      const weekday = (new Date(day.date + "T00:00:00Z").getUTCDay() + 6) % 7;
      const last = days.at(-1);
      const week = last ? last.week + Number(weekday < last.weekday) : 1;
      days.push({ date: day.date, count: day.newOrders, weekday, week });
      groups.set(month, days);
    }
    return [...groups];
  }, [data]);
  const max = Math.max(0, ...data.map(day => day.newOrders));
  if (!max) return <EmptyChart>所选周期暂无送心订单活动</EmptyChart>;
  const peak = data.find(day => day.newOrders === max)!;
  const active = data.find(day => day.date === point) ?? peak;
  const focusDate = (event: KeyboardEvent<HTMLButtonElement>, date: string) => {
    const offsets: Record<string, number> = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 };
    const offset = offsets[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const next = data[data.findIndex(day => day.date === date) + offset];
    if (next) event.currentTarget.closest(".bi-calendar-scroll")?.querySelector<HTMLButtonElement>(`[data-date="${next.date}"]`)?.focus();
  };
  return <>
    <div className="bi-calendar-stats"><small>活跃天数</small><strong>{data.filter(day => day.newOrders > 0).length}<em> / {data.length} 天</em></strong></div>
    <div className="bi-calendar-scroll">
      <div className="bi-calendar-rows" aria-hidden="true">{weekdays.map(day => <small key={day}>{day}</small>)}</div>
      {months.map(([month, days]) => <div className="bi-calendar-month" key={month}>
        <small>{Number(month.slice(5))} 月</small>
        <div className="bi-calendar-grid">
          {days.map(day => <button type="button" key={day.date} data-date={day.date}
            aria-label={`${day.date} 新增 ${day.count} 笔`} aria-pressed={active.date === day.date}
            tabIndex={active.date === day.date ? 0 : -1}
            style={{ gridRow: day.weekday + 1, gridColumn: day.week, background: shades[intensity(day.count, max)] }}
            onPointerEnter={() => setPoint(day.date)} onFocus={() => setPoint(day.date)} onClick={() => setPoint(day.date)}
            onKeyDown={event => focusDate(event, day.date)} />)}
        </div>
      </div>)}
    </div>
    <div className="bi-heat-footer"><span>{active.date} · <b>{numberText(active.newOrders)} 笔</b></span><Scale max={max} /></div>
  </>;
}

export function HourlyHeatmap({ data }: { data: Orders["hours"] }) {
  const max = Math.max(0, ...data.map(cell => cell.count));
  const option = useMemo<EChartsOption>(() => {
    const points = Array.from({ length: 7 * 24 }, (_, index) => [index % 7, Math.floor(index / 7), 0]);
    data.forEach(cell => { points[cell.hour * 7 + cell.weekday - 1][2] = cell.count; });
    return {
      grid: { left: 36, top: 10, bottom: 30, right: 5 },
      xAxis: { type: "category", data: weekdays.map(day => "周" + day), axisLabel, axisTick: { show: false }, axisLine: { show: false } },
      yAxis: { type: "category", inverse: true, data: Array.from({length: 24}, (_, hour) => hour),
        axisLabel: { ...axisLabel, interval: 2, formatter: (hour: string) => hour.padStart(2, "0") + " 时" },
        axisTick: { show: false }, axisLine: { show: false } },
      visualMap: { show: false, type: "piecewise", dimension: 2,
        pieces: shades.flatMap((color, index) => {
          const min = index === 0 ? 0 : 1 + Math.floor(max * (index - 1) / (shades.length - 1));
          const upper = Math.floor(max * index / (shades.length - 1));
          return min <= upper ? [{ min, max: upper, color }] : [];
        }) },
      tooltip: { position: "inside", formatter: param => {
        const item = Array.isArray(param) ? param[0] : param;
        const [weekday, hour, count] = item.value as number[];
        return `星期${weekdays[weekday]} ${String(hour).padStart(2,"0")}:00–${String(hour).padStart(2,"0")}:59\n新增 ${count} 笔`;
      } },
      series: [{ type: "heatmap", data: points, itemStyle: { borderColor: "#fff", borderWidth: 1.3, borderRadius: 2 },
        emphasis: { itemStyle: { borderColor: colors.blue, borderWidth: 2 } } }],
    };
  }, [data, max]);
  return max ? <><Chart option={option} label="送心订单按创建星期与小时分布" height={252} />
    <Scale max={max} /></> : <EmptyChart>所选周期暂无送心订单活动</EmptyChart>;
}
