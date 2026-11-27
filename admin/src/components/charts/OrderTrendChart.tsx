import ReactECharts from "echarts-for-react";
import type { DashboardTrendData } from "@sky-club/common";

interface OrderTrendChartProps {
  data: DashboardTrendData[];
  loading?: boolean;
}

export default function OrderTrendChart({ data, loading }: OrderTrendChartProps) {
  const option = {
    title: {
      text: "订单趋势",
      left: "center",
      textStyle: {
        fontSize: 16,
        fontWeight: 500,
      },
    },
    tooltip: {
      trigger: "axis",
      axisPointer: {
        type: "cross",
        label: {
          backgroundColor: "#6a7985",
        },
      },
    },
    legend: {
      data: ["新增订单", "完成订单"],
      bottom: 10,
    },
    grid: {
      left: "3%",
      right: "4%",
      bottom: "15%",
      containLabel: true,
    },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: data.map(item => item.date),
      axisLabel: {
        rotate: 45,
        formatter: (value: string) => {
          const date = new Date(value);
          return `${date.getMonth() + 1}/${date.getDate()}`;
        },
      },
    },
    yAxis: {
      type: "value",
      name: "订单数",
    },
    series: [
      {
        name: "新增订单",
        type: "line",
        smooth: true,
        data: data.map(item => item.newOrders),
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(24, 144, 255, 0.3)" },
              { offset: 1, color: "rgba(24, 144, 255, 0.05)" },
            ],
          },
        },
        itemStyle: {
          color: "#1890ff",
        },
      },
      {
        name: "完成订单",
        type: "line",
        smooth: true,
        data: data.map(item => item.completedOrders),
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(82, 196, 26, 0.3)" },
              { offset: 1, color: "rgba(82, 196, 26, 0.05)" },
            ],
          },
        },
        itemStyle: {
          color: "#52c41a",
        },
      },
    ],
  };

  return (
    <ReactECharts
      option={option}
      style={{ height: "300px", width: "100%" }}
      showLoading={loading}
      opts={{ renderer: "svg" }}
    />
  );
}
