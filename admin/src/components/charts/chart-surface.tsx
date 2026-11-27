import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { init, use as registerCharts, type EChartsType } from "echarts/core";
import { BarChart, FunnelChart, GaugeChart, HeatmapChart, LineChart, PieChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";
import { chartFont, colors } from "./chart-style";

registerCharts([BarChart, FunnelChart, GaugeChart, HeatmapChart, LineChart, PieChart,
  GridComponent, LegendComponent, TooltipComponent, VisualMapComponent, SVGRenderer]);

export function Chart({ option, label, height = 228 }: { option: EChartsOption; label: string; height?: number }) {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const instance = init(element, undefined, { renderer: "svg" });
    chart.current = instance;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const { clientWidth, clientHeight } = element;
        if (clientWidth && clientHeight && (instance.getWidth() !== clientWidth || instance.getHeight() !== clientHeight)) {
          instance.resize();
        }
      });
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      instance.dispose();
      chart.current = null;
    };
  }, []);
  useEffect(() => {
    const instance = chart.current;
    if (!instance) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => instance.setOption({
      ...option, animation: !motion.matches, animationDuration: 260, animationDurationUpdate: 180,
      textStyle: { fontFamily: chartFont, color: colors.ink },
      tooltip: { renderMode: "richText", confine: true, triggerOn: "mousemove|click",
        backgroundColor: "#fff", borderColor: "#dce4ef", borderWidth: 1, padding: 10,
        textStyle: { fontFamily: chartFont, color: colors.ink, fontSize: 12 }, ...option.tooltip },
    }, { replaceMerge: ["series"] });
    update();
    motion.addEventListener("change", update);
    return () => motion.removeEventListener("change", update);
  }, [option]);
  return <div ref={container} role="img" aria-label={label} className="bi-chart-plot" style={{ height }} />;
}

export function EmptyChart({ children }: { children: ReactNode }) {
  return <div className="bi-chart-empty"><span aria-hidden="true">∅</span>{children}</div>;
}
export function ChartCard({ title, detail, children, action, span = 6 }: {
  title: string; detail: string; children: ReactNode; action?: ReactNode; span?: 4 | 5 | 6 | 7 | 8 | 12;
}) {
  return <article className={`bi-chart-card bi-chart-span-${span}`} aria-label={title}>
    <header className="bi-chart-head">
      <div><h3>{title}</h3><p>{detail}</p></div>{action}
    </header>
    {children}
  </article>;
}
