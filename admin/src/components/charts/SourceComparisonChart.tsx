import ReactECharts from "echarts-for-react";
import type { DashboardSourceTotals } from "@sky-club/common";

interface SourceComparisonChartProps {
  data: DashboardSourceTotals[];
  loading?: boolean;
}

export default function SourceComparisonChart({ data, loading }: SourceComparisonChartProps) {
  const sourceLabels: Record<string, string> = {
    direct_dispatch: "直接派单",
    client_order: "客户端下单",
  };

  const option = {
    title: {
      text: "订单来源对比",
      left: "center",
      textStyle: {
        fontSize: 16,
        fontWeight: 500,
      },
    },
    tooltip: {
      trigger: "axis",
      axisPointer: {
        type: "shadow",
      },
    },
    legend: {
      data: ["订单数", "约定次数", "已履约次数", "到账爱心数"],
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
      data: data.map(item => sourceLabels[item.source] || item.source),
    },
    yAxis: {
      type: "value",
    },
    series: [
      {
        name: "订单数",
        type: "bar",
        data: data.map(item => item.orders),
        itemStyle: { color: "#1890ff" },
      },
      {
        name: "约定次数",
        type: "bar",
        data: data.map(item => item.agreedGiftTimes),
        itemStyle: { color: "#722ed1" },
      },
      {
        name: "已履约次数",
        type: "bar",
        data: data.map(item => item.deliveredGiftTimes),
        itemStyle: { color: "#52c41a" },
      },
      {
        name: "到账爱心数",
        type: "bar",
        data: data.map(item => item.knownReceivedHearts),
        itemStyle: { color: "#fa541c" },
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
