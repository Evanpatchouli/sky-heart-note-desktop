import ReactECharts from "echarts-for-react";
import type { DashboardStatusStats } from "@sky-club/common";
import { dashboardOrderStatuses } from "@sky-club/common";

interface StatusDistributionChartProps {
  data: DashboardStatusStats[];
  loading?: boolean;
}

export default function StatusDistributionChart({ data, loading }: StatusDistributionChartProps) {
  const option = {
    title: {
      text: "订单状态分布",
      left: "center",
      textStyle: {
        fontSize: 16,
        fontWeight: 500,
      },
    },
    tooltip: {
      trigger: "item",
      formatter: "{b}: {c} ({d}%)",
    },
    legend: {
      orient: "vertical",
      right: 10,
      top: "center",
      type: "scroll",
    },
    series: [
      {
        name: "订单状态",
        type: "pie",
        radius: ["40%", "70%"],
        center: ["40%", "50%"],
        avoidLabelOverlap: false,
        itemStyle: {
          borderRadius: 10,
          borderColor: "#fff",
          borderWidth: 2,
        },
        label: {
          show: false,
          position: "center",
        },
        emphasis: {
          label: {
            show: true,
            fontSize: 20,
            fontWeight: "bold",
          },
        },
        labelLine: {
          show: false,
        },
        data: data.map(item => ({
          value: item.count,
          name: dashboardOrderStatuses[item.status] || item.status,
        })),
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
