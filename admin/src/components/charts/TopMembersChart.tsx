import ReactECharts from "echarts-for-react";
import type { DashboardMemberStats } from "@sky-club/common";

interface TopMembersChartProps {
  data: DashboardMemberStats[];
  loading?: boolean;
}

export default function TopMembersChart({ data, loading }: TopMembersChartProps) {
  const sortedData = [...data].sort((a, b) => a.deliveredGiftTimes - b.deliveredGiftTimes);

  const option = {
    title: {
      text: "团员贡献排行 Top 10",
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
      formatter: (params: any) => {
        const item = params[0];
        const member = sortedData[item.dataIndex];
        return `${member.nickname || member.userId}<br/>
                履约次数: ${member.deliveredGiftTimes}<br/>
                订单数: ${member.ordersCount}`;
      },
    },
    grid: {
      left: "3%",
      right: "4%",
      bottom: "3%",
      top: "15%",
      containLabel: true,
    },
    xAxis: {
      type: "value",
      name: "履约次数",
    },
    yAxis: {
      type: "category",
      data: sortedData.map(item => item.nickname || item.userId),
      axisLabel: {
        formatter: (value: string) => {
          return value.length > 10 ? value.substring(0, 10) + "..." : value;
        },
      },
    },
    series: [
      {
        name: "履约次数",
        type: "bar",
        data: sortedData.map((item, index) => ({
          value: item.deliveredGiftTimes,
          itemStyle: {
            color: index < 3
              ? ["#f5222d", "#fa8c16", "#faad14"][index]
              : "#1890ff",
          },
        })),
        label: {
          show: true,
          position: "right",
          formatter: "{c}",
        },
        barMaxWidth: 30,
      },
    ],
  };

  return (
    <ReactECharts
      option={option}
      style={{ height: "400px", width: "100%" }}
      showLoading={loading}
      opts={{ renderer: "svg" }}
    />
  );
}
