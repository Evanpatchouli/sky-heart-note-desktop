import ReactECharts from "echarts-for-react";
import type { DashboardHeatmapData } from "@sky-club/common";

interface HeatmapCalendarChartProps {
  data: DashboardHeatmapData[];
  loading?: boolean;
}

export default function HeatmapCalendarChart({ data, loading }: HeatmapCalendarChartProps) {
  const year = new Date().getFullYear();
  const startDate = data.length > 0 ? data[0].date : `${year}-01-01`;
  const endDate = data.length > 0 ? data[data.length - 1].date : `${year}-12-31`;

  const heatmapData = data.map(item => [item.date, item.count]);

  const option = {
    title: {
      text: "订单活跃度热力图",
      left: "center",
      textStyle: {
        fontSize: 16,
        fontWeight: 500,
      },
    },
    tooltip: {
      formatter: (params: any) => {
        return `${params.value[0]}<br/>订单数: ${params.value[1]}`;
      },
    },
    visualMap: {
      min: 0,
      max: Math.max(...data.map(d => d.count), 10),
      type: "piecewise",
      orient: "horizontal",
      left: "center",
      bottom: 10,
      inRange: {
        color: ["#ebedf0", "#c6e48b", "#7bc96f", "#239a3b", "#196127"],
      },
      pieces: [
        { min: 0, max: 0, label: "无订单", color: "#ebedf0" },
        { min: 1, max: 2, label: "1-2", color: "#c6e48b" },
        { min: 3, max: 5, label: "3-5", color: "#7bc96f" },
        { min: 6, max: 10, label: "6-10", color: "#239a3b" },
        { min: 11, label: "10+", color: "#196127" },
      ],
    },
    calendar: {
      top: 60,
      left: 50,
      right: 30,
      cellSize: ["auto", 13],
      range: [startDate, endDate],
      itemStyle: {
        borderWidth: 0.5,
        borderColor: "#fff",
      },
      yearLabel: { show: false },
      dayLabel: {
        nameMap: ["日", "一", "二", "三", "四", "五", "六"],
      },
      monthLabel: {
        nameMap: "cn",
      },
    },
    series: [
      {
        type: "heatmap",
        coordinateSystem: "calendar",
        data: heatmapData,
      },
    ],
  };

  return (
    <ReactECharts
      option={option}
      style={{ height: "180px", width: "100%" }}
      showLoading={loading}
      opts={{ renderer: "svg" }}
    />
  );
}
