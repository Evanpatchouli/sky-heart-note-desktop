import { useMemo } from "react";
import type { EChartsOption } from "echarts";
import { Chart } from "./chart-surface";
import { colors, gradient, numberText } from "./chart-style";

export default function FulfillmentGaugeChart({ delivered, agreed }: { delivered: number; agreed: number }) {
  const rate = agreed > 0 ? Math.round(delivered / agreed * 100) : null;
  const option = useMemo<EChartsOption>(() => ({
    tooltip: { formatter: () => `已履约 ${numberText(delivered)} 次\n约定赠送 ${numberText(agreed)} 次` },
    series: [{
      type: "gauge", startAngle: 215, endAngle: -35, min: 0, max: 100, center: ["50%", "57%"], radius: "84%",
      splitNumber: 10, axisLine: { roundCap: true, lineStyle: { width: 17, color: [[1, "#e7eef1"]] } },
      progress: { show: true, roundCap: true, width: 17, itemStyle: { color: gradient("#53ccc1", "#137b8e", true) } },
      pointer: { show: false }, axisLabel: { show: false }, axisTick: { show: false },
      splitLine: { distance: 5, length: 4, lineStyle: { width: 1, color: "#b7c8cc" } },
      detail: { offsetCenter: [0, "-4%"], formatter: () => rate == null ? "—" : `${rate}%`,
        fontSize: 33, fontWeight: 700, color: colors.ink },
      title: { offsetCenter: [0, "39%"], color: "#627287", fontSize: 11 },
      data: [{ value: Math.min(rate ?? 0, 100), name: rate === null ? "暂无约定次数" : "履约完成率" }],
    }],
  }), [rate, agreed, delivered]);
  return <>
    <Chart option={option} label={`履约完成率 ${rate === null ? "暂无约定次数" : rate + "%"}`} height={202} />
    <div className="bi-gauge-facts"><div><small><i style={{background: colors.mint}} />已履约</small>
      <b>{numberText(delivered)}<em>次</em></b></div>
      <div><small><i style={{background: "#bac9d2"}} />约定总量</small>
      <b>{numberText(agreed)}<em>次</em></b></div></div>
  </>;
}
