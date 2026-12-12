import { useEffect, useRef, useState } from "react";
import type { EChartsCoreOption } from "../../services/echartsClient";

export type ChartPalette = {
  action: string;
  accent: string;
  danger: string;
  warning: string;
  teal: string;
  ink: string;
  heading: string;
  secondary: string;
  muted: string;
  line: string;
  row: string;
  card: string;
  grid: string;
  axis: string;
  tooltipBg: string;
  tooltipInk: string;
  series: string[];
};

const PALETTE_VARS = {
  action: "--color-action",
  accent: "--color-accent",
  danger: "--color-danger",
  warning: "--color-warning",
  teal: "--color-teal",
  ink: "--color-ink",
  heading: "--color-heading",
  secondary: "--color-secondary",
  muted: "--color-muted",
  line: "--color-line",
  row: "--color-row",
  card: "--color-card",
  grid: "--color-chart-grid",
  axis: "--color-chart-axis",
  tooltipBg: "--color-chart-tooltip-bg",
  tooltipInk: "--color-chart-tooltip-ink",
} as const;

const SERIES_VARS = [
  "--color-chart-1",
  "--color-chart-2",
  "--color-chart-3",
  "--color-chart-4",
  "--color-chart-5",
  "--color-chart-6",
  "--color-chart-7",
  "--color-chart-8",
] as const;

const PALETTE_FALLBACKS = {
  action: "forestgreen",
  accent: "mediumseagreen",
  danger: "crimson",
  warning: "darkorange",
  teal: "teal",
  ink: "black",
  heading: "black",
  secondary: "dimgray",
  muted: "gray",
  line: "gainsboro",
  row: "whitesmoke",
  card: "white",
  grid: "lightgray",
  axis: "slategray",
  tooltipBg: "black",
  tooltipInk: "white",
} as const;

const SERIES_FALLBACKS = [
  "forestgreen",
  "teal",
  "darkorange",
  "crimson",
  "slateblue",
  "blueviolet",
  "steelblue",
  "mediumvioletred",
] as const;

export function readChartPalette(element: Element | null): ChartPalette {
  const styles = typeof window !== "undefined" && element
    ? window.getComputedStyle(element)
    : typeof window !== "undefined" && document.documentElement
      ? window.getComputedStyle(document.documentElement)
      : null;

  const token = (name: string, fallback: string) => {
    const raw = styles?.getPropertyValue(name).trim() || "";
    return raw && !raw.startsWith("var(") ? raw : fallback;
  };

  return {
    action: token(PALETTE_VARS.action, PALETTE_FALLBACKS.action),
    accent: token(PALETTE_VARS.accent, PALETTE_FALLBACKS.accent),
    danger: token(PALETTE_VARS.danger, PALETTE_FALLBACKS.danger),
    warning: token(PALETTE_VARS.warning, PALETTE_FALLBACKS.warning),
    teal: token(PALETTE_VARS.teal, PALETTE_FALLBACKS.teal),
    ink: token(PALETTE_VARS.ink, PALETTE_FALLBACKS.ink),
    heading: token(PALETTE_VARS.heading, PALETTE_FALLBACKS.heading),
    secondary: token(PALETTE_VARS.secondary, PALETTE_FALLBACKS.secondary),
    muted: token(PALETTE_VARS.muted, PALETTE_FALLBACKS.muted),
    line: token(PALETTE_VARS.line, PALETTE_FALLBACKS.line),
    row: token(PALETTE_VARS.row, PALETTE_FALLBACKS.row),
    card: token(PALETTE_VARS.card, PALETTE_FALLBACKS.card),
    grid: token(PALETTE_VARS.grid, PALETTE_FALLBACKS.grid),
    axis: token(PALETTE_VARS.axis, PALETTE_FALLBACKS.axis),
    tooltipBg: token(PALETTE_VARS.tooltipBg, PALETTE_FALLBACKS.tooltipBg),
    tooltipInk: token(PALETTE_VARS.tooltipInk, PALETTE_FALLBACKS.tooltipInk),
    series: SERIES_VARS.map((name, index) => token(name, SERIES_FALLBACKS[index])),
  };
}

export type EChartsClickEvent = {
  name?: string;
  seriesName?: string;
  dataIndex?: number;
  data?: unknown;
};

type EChartsModule = typeof import("../../services/echartsClient");
let echartsModulePromise: Promise<EChartsModule> | null = null;
function loadECharts(): Promise<EChartsModule> {
  if (!echartsModulePromise) {
    echartsModulePromise = import("../../services/echartsClient");
  }
  return echartsModulePromise;
}

export function EChartsSurface({
  buildOption,
  height,
  ariaLabel,
  className = "",
  onChartClick,
}: {
  buildOption: (palette: ChartPalette) => EChartsCoreOption;
  height: number;
  ariaLabel?: string;
  className?: string;
  onChartClick?: (event: EChartsClickEvent) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<ReturnType<EChartsModule["echarts"]["init"]> | null>(null);
  const buildRef = useRef(buildOption);
  const clickRef = useRef(onChartClick);
  const [ready, setReady] = useState(false);

  buildRef.current = buildOption;
  clickRef.current = onChartClick;

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    let disposed = false;
    let observer: ResizeObserver | null = null;

    void loadECharts().then(({ echarts }) => {
      if (disposed || !containerRef.current) return;
      const chart = echarts.init(containerRef.current, undefined, {
        renderer: "canvas",
        devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
      });
      instanceRef.current = chart;
      chart.on("click", (params) => {
        clickRef.current?.({
          name: typeof params.name === "string" ? params.name : undefined,
          seriesName: typeof params.seriesName === "string" ? params.seriesName : undefined,
          dataIndex: typeof params.dataIndex === "number" ? params.dataIndex : undefined,
          data: params.data,
        });
      });

      const palette = readChartPalette(containerRef.current);
      chart.setOption(buildRef.current(palette), { notMerge: true, lazyUpdate: true });
      setReady(true);

      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(() => {
          chart.resize();
        });
        observer.observe(containerRef.current);
      }
    });

    return () => {
      disposed = true;
      observer?.disconnect();
      if (instanceRef.current) {
        instanceRef.current.dispose();
        instanceRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const chart = instanceRef.current;
    const element = containerRef.current;
    if (!chart || !element) return;
    const palette = readChartPalette(element);
    chart.setOption(buildOption(palette), { notMerge: true, lazyUpdate: true });
  }, [buildOption, ready]);

  return (
    <div
      ref={containerRef}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      data-testid="echarts-surface"
      className={`w-full overflow-hidden ${className}`}
      style={{ height: `${height}px` }}
    />
  );
}
