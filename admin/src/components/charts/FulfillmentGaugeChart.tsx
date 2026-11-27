import ReactECharts from "echarts-for-react";

interface FulfillmentGaugeChartProps {
  rate: number;
  loading?: boolean;
}

export default function FulfillmentGaugeChart({ rate, loading }: FulfillmentGaugeChartProps) {
  const option = {
    title: {
      text: "履约完成率",
      left: "center",
      textStyle: {
        fontSize: 16,
        fontWeight: 500,
      },
    },
    series: [
      {
        type: "gauge",
        center: ["50%", "60%"],
        startAngle: 200,
        endAngle: -20,
        min: 0,
        max: 100,
        splitNumber: 10,
        itemStyle: {
          color: "#1890ff",
        },
        progress: {
          show: true,
          width: 30,
        },
        pointer: {
          show: false,
        },
        axisLine: {
          lineStyle: {
            width: 30,
          },
        },
        axisTick: {
          distance: -45,
          splitNumber: 5,
          lineStyle: {
            width: 2,
            color: "#999",
          },
        },
        splitLine: {
          distance: -52,
          length: 14,
          lineStyle: {
            width: 3,
            color: "#999",
          },
        },
        axisLabel: {
          distance: -20,
          color: "#999",
          fontSize: 12,
        },
        anchor: {
          show: false,
        },
        title: {
          show: false,
        },
        detail: {
          valueAnimation: true,
          width: "60%",
          lineHeight: 40,
          borderRadius: 8,
          offsetCenter: [0, "0%"],
          fontSize: 36,
          fontWeight: "bolder",
          formatter: "{value}%",
          color: "inherit",
        },
        data: [
          {
            value: rate,
          },
        ],
      },
    ],
  };

  return (
    <ReactECharts
      option={option}
      style={{ height: "280px", width: "100%" }}
      showLoading={loading}
      opts={{ renderer: "svg" }}
    />
  );
}
