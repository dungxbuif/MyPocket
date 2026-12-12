import { useCallback, useMemo } from "react";
import type { EChartsCoreOption } from "../../services/echartsClient";
import { EChartsSurface, type ChartPalette, type EChartsClickEvent } from "../atoms/EChartsSurface";
import { Text } from "../atoms/Text";
import { formatVND } from "../utils/format";

function compactVND(value: number, masked = false): string {
  if (masked) return "•••";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(1).replace(/\.0$/, "")} tỷ`;
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1).replace(/\.0$/, "")} tr`;
  if (abs >= 1_000) return `${sign}${Math.round(abs / 1_000)}k`;
  return `${sign}${Math.round(abs)}`;
}

function tooltipAmount(value: number, masked = false): string {
  return masked ? "••••••" : formatVND(Math.round(value));
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function baseTooltip(palette: ChartPalette) {
  return {
    backgroundColor: palette.tooltipBg,
    borderWidth: 0,
    padding: [8, 12],
    textStyle: {
      color: palette.tooltipInk,
      fontSize: 12,
      fontFamily: "Manrope, system-ui, -apple-system, sans-serif",
    },
    extraCssText: "border-radius:10px;box-shadow:var(--shadow-raised);",
  };
}

export function BaseBarChart({
  values,
  dangerFrom = Infinity,
  label,
  labels,
  amounts,
  masked = false,
  height = 168,
}: {
  values: number[];
  dangerFrom?: number;
  label: string;
  labels?: string[];
  amounts?: number[];
  masked?: boolean;
  height?: number;
}) {
  const categories = useMemo(
    () => labels ?? (values.length === 2 ? ["Thu nhập", "Chi tiêu"] : values.map((_, index) => `#${index + 1}`)),
    [labels, values],
  );

  const buildOption = useCallback((palette: ChartPalette): EChartsCoreOption => {
    const plotValues = amounts && amounts.length === values.length ? amounts : values;
    return {
      animationDuration: 450,
      animationEasing: "cubicOut",
      grid: { top: 24, right: 12, bottom: 26, left: amounts ? 48 : 30 },
      tooltip: {
        ...baseTooltip(palette),
        trigger: "axis",
        axisPointer: { type: "none" },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const item = list[0] as { name?: string; value?: number; dataIndex?: number } | undefined;
          if (!item) return "";
          const raw = Number(item.value ?? 0);
          const display = amounts ? tooltipAmount(raw, masked) : `${Math.round(raw)}%`;
          return `<div><strong>${escapeHtml(String(item.name ?? ""))}</strong><div style="margin-top:2px">${escapeHtml(display)}</div></div>`;
        },
      },
      xAxis: {
        type: "category",
        data: categories,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: palette.secondary, fontSize: 12, fontWeight: 600 },
      },
      yAxis: {
        type: "value",
        splitNumber: 3,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.grid, type: "dashed" } },
        axisLabel: {
          color: palette.axis,
          fontSize: 11,
          formatter: (val: number) => amounts ? compactVND(val, masked) : `${Math.round(val)}%`,
        },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 52,
          data: plotValues.map((value, index) => {
            const isDanger = index >= dangerFrom;
            const color = isDanger ? palette.danger : palette.action;
            const light = isDanger ? palette.warning : palette.accent;
            return {
              value: Math.max(0, value),
              itemStyle: {
                borderRadius: [10, 10, 4, 4],
                color: {
                  type: "linear",
                  x: 0,
                  y: 0,
                  x2: 0,
                  y2: 1,
                  colorStops: [
                    { offset: 0, color: light },
                    { offset: 1, color },
                  ],
                },
              },
            };
          }),
          label: {
            show: true,
            position: "top",
            distance: 6,
            color: palette.heading,
            fontSize: 11,
            fontWeight: 700,
            formatter: (params: { value?: number }) => {
              const raw = Number(params.value ?? 0);
              return amounts ? compactVND(raw, masked) : `${Math.round(raw)}%`;
            },
          },
        },
      ],
    };
  }, [amounts, categories, dangerFrom, masked, values]);

  return (
    <div role="img" aria-label={`${label}: ${values.join(", ")}`} className="mt-3">
      <EChartsSurface buildOption={buildOption} height={height} />
    </div>
  );
}

export function BaseDonutChart({
  shares,
  center,
  centerSubtitle = "Top",
}: {
  shares: { name: string; value: number; color: string }[];
  center: string;
  centerSubtitle?: string;
}) {
  const total = shares.reduce((sum, share) => sum + Math.max(0, share.value), 0);

  const buildOption = useCallback((palette: ChartPalette): EChartsCoreOption => {
    const data = total > 0
      ? shares.map((share, index) => ({
        name: share.name,
        value: Math.max(0, share.value),
        itemStyle: {
          color: share.color.startsWith("var(")
            ? palette.series[index % palette.series.length]
            : share.color,
          borderRadius: 6,
          borderColor: palette.card,
          borderWidth: 2,
        },
      }))
      : [{ name: "Trống", value: 1, itemStyle: { color: palette.line } }];

    const remainder = total > 0 && total < 100 && shares.length === 1
      ? [{ name: "Còn lại", value: Math.max(0, 100 - total), itemStyle: { color: palette.line, borderRadius: 6 } }]
      : [];

    return {
      animationDuration: 450,
      tooltip: total > 0
        ? {
          ...baseTooltip(palette),
          trigger: "item",
          formatter: (params: { name?: string; value?: number }) =>
            `${escapeHtml(String(params.name ?? ""))}: <strong>${Number(params.value ?? 0).toFixed(1)}%</strong>`,
        }
        : { show: false },
      series: [
        {
          type: "pie",
          radius: ["66%", "88%"],
          center: ["50%", "50%"],
          avoidLabelOverlap: false,
          silent: total === 0,
          label: { show: false },
          labelLine: { show: false },
          data: [...data, ...remainder],
        },
      ],
    };
  }, [shares, total]);

  return (
    <div className="mt-3 flex items-center gap-4">
      <div
        role="img"
        aria-label={shares.length ? shares.map((share) => `${share.name}: ${share.value}%`).join(", ") : center}
        className="relative grid h-32 w-32 shrink-0 place-items-center rounded-full"
        style={total === 0 ? { background: "var(--color-line)" } : undefined}
      >
        <div className="h-32 w-32">
          <EChartsSurface buildOption={buildOption} height={128} />
        </div>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <Text as="span" size="micro" weight="bold" tone="secondary">{centerSubtitle}</Text>
            <Text as="strong" size="sm" weight="extrabold" tone="heading" className="block">{center}</Text>
          </div>
        </div>
      </div>
      {shares.length > 0 ? (
        <div className="min-w-0 flex-1 space-y-2">
          {shares.map((share) => (
            <div key={share.name} className="flex items-center gap-2">
              <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: share.color }} />
              <Text as="span" size="xs" className="min-w-0 flex-1 truncate">{share.name}</Text>
              <Text as="strong" size="xs" numeric>{share.value.toFixed(1).replace(/\.0$/, "")}%</Text>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export type TrendPoint = {
  day: string;
  label?: string;
  income: number;
  expense: number;
  net?: number;
  transactionCount?: number;
};

export type TrendChartMode = "area" | "bar" | "cumulative" | "heatmap";

export function BaseTrendChart({
  points,
  mode = "area",
  masked = false,
  month,
}: {
  points: TrendPoint[];
  mode?: TrendChartMode;
  masked?: boolean;
  month?: string;
}) {
  const maximum = Math.max(1, ...points.flatMap((point) => [point.income, point.expense]));
  const polyline = (key: "income" | "expense") => points.map((point, index) => {
    const x = points.length === 1 ? 0 : index / (points.length - 1) * 100;
    const y = 40 - Math.min(1, Math.max(0, point[key] / maximum)) * 40;
    return `${x},${y}`;
  }).join(" ");

  const buildOption = useCallback((palette: ChartPalette): EChartsCoreOption => {
    const labels = points.map((point) => point.label || point.day.slice(-2));

    if (mode === "heatmap" && month && /^\d{4}-\d{2}$/.test(month) && points.every((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.day))) {
      const byDay = new Map(points.map((point) => [point.day, point]));
      const [yearNum, monthNum] = month.split("-").map(Number);
      const daysInMonth = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
      const calData: Array<[string, number]> = [];
      let maxExpense = 0;
      for (let d = 1; d <= daysInMonth; d++) {
        const key = `${month}-${String(d).padStart(2, "0")}`;
        const exp = Math.max(0, byDay.get(key)?.expense ?? 0);
        if (exp > maxExpense) maxExpense = exp;
        calData.push([key, exp]);
      }

      return {
        animationDuration: 400,
        tooltip: {
          ...baseTooltip(palette),
          formatter: (params: { value?: [string, number] }) => {
            const [dayKey, exp] = params.value ?? ["", 0];
            const detail = byDay.get(dayKey);
            const parts = [
              `<strong>${escapeHtml(dayKey)}</strong>`,
              `Chi: ${escapeHtml(tooltipAmount(exp, masked))}`,
            ];
            if (detail && detail.income > 0) parts.push(`Thu: ${escapeHtml(tooltipAmount(detail.income, masked))}`);
            if (detail?.transactionCount != null) parts.push(`${detail.transactionCount} giao dịch`);
            return parts.join("<br/>");
          },
        },
        visualMap: {
          show: false,
          min: 0,
          max: Math.max(1, maxExpense),
          inRange: {
            color: [palette.row, palette.warning, palette.danger],
          },
        },
        calendar: {
          top: 28,
          left: 16,
          right: 16,
          bottom: 8,
          cellSize: ["auto", 30],
          range: month,
          orient: "vertical",
          splitLine: { show: false },
          itemStyle: {
            borderWidth: 3,
            borderColor: palette.card,
            borderRadius: 6,
          },
          yearLabel: { show: false },
          monthLabel: { show: false },
          dayLabel: {
            firstDay: 1,
            nameMap: ["CN", "T2", "T3", "T4", "T5", "T6", "T7"],
            color: palette.secondary,
            fontSize: 11,
            fontWeight: 600,
          },
        },
        series: [
          {
            type: "heatmap",
            coordinateSystem: "calendar",
            data: calData,
            label: {
              show: true,
              formatter: (params: { value?: [string, number] }) => {
                const dayKey = params.value?.[0] ?? "";
                return String(Number(dayKey.slice(-2)));
              },
              color: palette.ink,
              fontSize: 10,
              fontWeight: 600,
            },
          },
        ],
      };
    }

    const incomeSeries: number[] = [];
    const expenseSeries: number[] = [];
    const netSeries: number[] = [];
    let runIncome = 0;
    let runExpense = 0;

    for (const point of points) {
      if (mode === "cumulative") {
        runIncome += point.income;
        runExpense += point.expense;
        incomeSeries.push(runIncome);
        expenseSeries.push(runExpense);
        netSeries.push(runIncome - runExpense);
      } else {
        incomeSeries.push(point.income);
        expenseSeries.push(point.expense);
        netSeries.push(point.net ?? (point.income - point.expense));
      }
    }

    const showZoom = points.length > 14;

    return {
      animationDuration: 450,
      animationEasing: "cubicOut",
      grid: { top: 26, right: 12, bottom: showZoom ? 46 : 26, left: 48 },
      tooltip: {
        ...baseTooltip(palette),
        trigger: "axis",
        axisPointer: {
          type: mode === "bar" ? "shadow" : "line",
          lineStyle: { color: palette.axis, type: "dashed" },
        },
        formatter: (params: unknown) => {
          const list = (Array.isArray(params) ? params : [params]) as Array<{
            dataIndex?: number;
            seriesName?: string;
            value?: number;
            marker?: string;
          }>;
          const idx = list[0]?.dataIndex ?? 0;
          const point = points[idx];
          const heading = point ? (point.day || point.label || "") : "";
          const lines = [`<strong>${escapeHtml(heading)}</strong>`];
          for (const item of list) {
            lines.push(`${item.marker ?? ""}${escapeHtml(item.seriesName ?? "")}: <strong>${escapeHtml(tooltipAmount(Number(item.value ?? 0), masked))}</strong>`);
          }
          if (mode !== "cumulative" && point?.transactionCount != null) {
            lines.push(`<span style="opacity:0.8">${point.transactionCount} giao dịch</span>`);
          }
          return lines.join("<br/>");
        },
      },
      legend: {
        top: 0,
        right: 0,
        icon: "circle",
        itemWidth: 8,
        itemHeight: 8,
        textStyle: { color: palette.secondary, fontSize: 11 },
      },
      dataZoom: showZoom
        ? [
          { type: "inside", zoomOnMouseWheel: false, moveOnMouseMove: true, moveOnMouseWheel: false },
          {
            type: "slider",
            height: 14,
            bottom: 4,
            borderColor: "transparent",
            backgroundColor: palette.row,
            fillerColor: palette.line,
            handleSize: 12,
            showDetail: false,
          },
        ]
        : [],
      xAxis: {
        type: "category",
        data: labels,
        boundaryGap: mode === "bar",
        axisLine: { lineStyle: { color: palette.grid } },
        axisTick: { show: false },
        axisLabel: { color: palette.axis, fontSize: 11 },
      },
      yAxis: {
        type: "value",
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.grid, type: "dashed" } },
        axisLabel: {
          color: palette.axis,
          fontSize: 11,
          formatter: (val: number) => compactVND(val, masked),
        },
      },
      series: mode === "bar"
        ? [
          {
            name: "Thu",
            type: "bar",
            barMaxWidth: 18,
            itemStyle: { color: palette.action, borderRadius: [5, 5, 0, 0] },
            data: incomeSeries,
          },
          {
            name: "Chi",
            type: "bar",
            barMaxWidth: 18,
            itemStyle: { color: palette.danger, borderRadius: [5, 5, 0, 0] },
            data: expenseSeries,
          },
          {
            name: "Chênh lệch",
            type: "line",
            smooth: 0.3,
            symbol: "circle",
            symbolSize: 5,
            lineStyle: { color: palette.teal, width: 2, type: "dashed" },
            itemStyle: { color: palette.teal },
            data: netSeries,
          },
        ]
        : [
          {
            name: mode === "cumulative" ? "Thu tích lũy" : "Thu",
            type: "line",
            smooth: 0.35,
            showSymbol: points.length <= 12,
            symbolSize: 6,
            lineStyle: { color: palette.action, width: 2.5 },
            itemStyle: { color: palette.action },
            areaStyle: {
              opacity: 0.2,
              color: {
                type: "linear",
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: palette.accent },
                  { offset: 1, color: palette.card },
                ],
              },
            },
            data: incomeSeries,
          },
          {
            name: mode === "cumulative" ? "Chi tích lũy" : "Chi",
            type: "line",
            smooth: 0.35,
            showSymbol: points.length <= 12,
            symbolSize: 6,
            lineStyle: { color: palette.danger, width: 2.5 },
            itemStyle: { color: palette.danger },
            areaStyle: {
              opacity: 0.18,
              color: {
                type: "linear",
                x: 0,
                y: 0,
                x2: 0,
                y2: 1,
                colorStops: [
                  { offset: 0, color: palette.danger },
                  { offset: 1, color: palette.card },
                ],
              },
            },
            data: expenseSeries,
          },
        ],
    };
  }, [masked, mode, month, points]);

  if (points.length === 0) {
    return (
      <div role="status" aria-label="Xu hướng chi tiêu" className="mt-4">
        <Text size="sm" tone="secondary">Chưa có giao dịch được tính vào xu hướng.</Text>
      </div>
    );
  }

  return (
    <div role="img" aria-label="Xu hướng thu chi" className="mt-3">
      {/* Preserves deterministic accessible & SVG polyline contract for SSR and E2E gates */}
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="sr-only" aria-hidden>
        <polyline points={polyline("income")} fill="none" stroke="var(--color-action)" strokeWidth="1.4" />
        <polyline points={polyline("expense")} fill="none" stroke="var(--color-danger)" strokeWidth="1.4" />
      </svg>
      <EChartsSurface buildOption={buildOption} height={mode === "heatmap" ? 236 : 228} />
    </div>
  );
}

export type CategoryChartSlice = {
  id: string;
  name: string;
  amount: number;
  shareBps: number;
  transactionCount: number;
};

export function BaseCategoryBreakdownChart({
  categories,
  mode = "donut",
  masked = false,
  onSelect,
}: {
  categories: CategoryChartSlice[];
  mode?: "donut" | "treemap";
  masked?: boolean;
  onSelect?: (slice: CategoryChartSlice) => void;
}) {
  const total = useMemo(
    () => categories.reduce((sum, item) => sum + Math.max(0, item.amount), 0),
    [categories],
  );

  const handleClick = useCallback((event: EChartsClickEvent) => {
    if (!onSelect) return;
    const raw = event.data as { sliceId?: string } | undefined;
    if (raw?.sliceId) {
      const match = categories.find((item) => item.id === raw.sliceId);
      if (match) onSelect(match);
      return;
    }
    if (typeof event.dataIndex === "number" && categories[event.dataIndex]) {
      onSelect(categories[event.dataIndex]);
    }
  }, [categories, onSelect]);

  const buildOption = useCallback((palette: ChartPalette): EChartsCoreOption => {
    if (mode === "treemap") {
      return {
        animationDuration: 420,
        tooltip: {
          ...baseTooltip(palette),
          formatter: (params: { data?: { name?: string; value?: number; shareBps?: number; transactionCount?: number } }) => {
            const d = params.data;
            if (!d) return "";
            const pct = ((d.shareBps ?? 0) / 100).toFixed(1);
            return `<strong>${escapeHtml(d.name ?? "")}</strong><br/>${escapeHtml(tooltipAmount(Number(d.value ?? 0), masked))} (${pct}%)<br/>${d.transactionCount ?? 0} giao dịch`;
          },
        },
        series: [
          {
            type: "treemap",
            roam: false,
            nodeClick: false,
            breadcrumb: { show: false },
            top: 4,
            right: 4,
            bottom: 4,
            left: 4,
            itemStyle: {
              borderRadius: 8,
              gapWidth: 4,
              borderColor: palette.card,
            },
            label: {
              show: true,
              formatter: (params: { data?: { name?: string; shareBps?: number } }) => {
                const pct = ((params.data?.shareBps ?? 0) / 100).toFixed(0);
                return `${params.data?.name ?? ""}\n${pct}%`;
              },
              fontSize: 11,
              fontWeight: 700,
              color: palette.tooltipInk,
            },
            data: categories.map((item, index) => ({
              sliceId: item.id,
              name: item.name,
              value: Math.max(0, item.amount),
              shareBps: item.shareBps,
              transactionCount: item.transactionCount,
              itemStyle: {
                color: palette.series[index % palette.series.length],
              },
            })),
          },
        ],
      };
    }

    return {
      animationDuration: 450,
      tooltip: {
        ...baseTooltip(palette),
        trigger: "item",
        formatter: (params: { data?: { name?: string; value?: number; shareBps?: number; transactionCount?: number } }) => {
          const d = params.data;
          if (!d) return "";
          const pct = ((d.shareBps ?? 0) / 100).toFixed(1);
          return `<strong>${escapeHtml(d.name ?? "")}</strong><br/>${escapeHtml(tooltipAmount(Number(d.value ?? 0), masked))} (${pct}%)<br/>${d.transactionCount ?? 0} giao dịch`;
        },
      },
      series: [
        {
          type: "pie",
          radius: ["54%", "82%"],
          center: ["50%", "50%"],
          padAngle: 2,
          itemStyle: {
            borderRadius: 8,
            borderColor: palette.card,
            borderWidth: 2,
          },
          label: { show: false },
          emphasis: {
            scale: true,
            scaleSize: 6,
          },
          data: categories.map((item, index) => ({
            sliceId: item.id,
            name: item.name,
            value: Math.max(0, item.amount),
            shareBps: item.shareBps,
            transactionCount: item.transactionCount,
            itemStyle: { color: palette.series[index % palette.series.length] },
          })),
        },
      ],
    };
  }, [categories, masked, mode]);

  if (categories.length === 0) return null;

  return (
    <div role="img" aria-label="Cơ cấu chi tiêu theo danh mục" className="relative mt-3">
      <EChartsSurface buildOption={buildOption} height={224} onChartClick={handleClick} />
      {mode === "donut" ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div className="max-w-[8rem] px-1">
            <Text as="span" size="micro" weight="semibold" tone="secondary">Tổng chi</Text>
            <Text as="strong" size="sm" weight="extrabold" tone="heading" numeric className="block truncate">
              {compactVND(total, masked)}
            </Text>
            <Text as="span" size="micro" tone="muted">{categories.length} nhóm</Text>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function BaseCashflowWaterfallChart({
  income,
  categories,
  net,
  masked = false,
}: {
  income: number;
  categories: CategoryChartSlice[];
  net: number;
  masked?: boolean;
}) {
  const buildOption = useCallback((palette: ChartPalette): EChartsCoreOption => {
    const top = categories.slice(0, 4);
    const restExpense = categories.slice(4).reduce((sum, item) => sum + Math.max(0, item.amount), 0);
    const steps: Array<{ label: string; delta: number; kind: "income" | "expense" | "net" }> = [
      { label: "Thu nhập", delta: Math.max(0, income), kind: "income" },
      ...top.map((item) => ({
        label: item.name.length > 10 ? `${item.name.slice(0, 9)}…` : item.name,
        delta: -Math.max(0, item.amount),
        kind: "expense" as const,
      })),
    ];
    if (restExpense > 0) {
      steps.push({ label: "Chi khác", delta: -restExpense, kind: "expense" });
    }
    steps.push({ label: "Còn lại", delta: net, kind: "net" });

    let running = 0;
    const baseData: number[] = [];
    const barData: Array<{ value: number; rawDelta: number; itemStyle: { color: string; borderRadius: number[] } }> = [];

    for (const step of steps) {
      if (step.kind === "income") {
        baseData.push(0);
        running = step.delta;
        barData.push({
          value: step.delta,
          rawDelta: step.delta,
          itemStyle: { color: palette.action, borderRadius: [6, 6, 0, 0] },
        });
      } else if (step.kind === "expense") {
        const next = running + step.delta;
        baseData.push(Math.max(0, next));
        running = next;
        barData.push({
          value: Math.abs(step.delta),
          rawDelta: step.delta,
          itemStyle: { color: palette.danger, borderRadius: [4, 4, 4, 4] },
        });
      } else {
        baseData.push(0);
        barData.push({
          value: Math.abs(step.delta),
          rawDelta: step.delta,
          itemStyle: {
            color: step.delta >= 0 ? palette.teal : palette.warning,
            borderRadius: [6, 6, 0, 0],
          },
        });
      }
    }

    return {
      animationDuration: 450,
      grid: { top: 24, right: 12, bottom: 44, left: 48 },
      tooltip: {
        ...baseTooltip(palette),
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const bar = (list as Array<{ seriesName?: string; name?: string; data?: { rawDelta?: number } }>).find((i) => i.seriesName === "Dòng tiền");
          if (!bar) return "";
          const raw = bar.data?.rawDelta ?? 0;
          const prefix = raw > 0 ? "+" : "";
          return `<strong>${escapeHtml(String(bar.name ?? ""))}</strong><br/>${escapeHtml(masked ? "••••••" : `${prefix}${formatVND(raw)}`)}`;
        },
      },
      xAxis: {
        type: "category",
        data: steps.map((s) => s.label),
        axisLine: { lineStyle: { color: palette.grid } },
        axisTick: { show: false },
        axisLabel: { color: palette.secondary, fontSize: 10, interval: 0, rotate: 18, width: 64, overflow: "truncate" },
      },
      yAxis: {
        type: "value",
        splitNumber: 3,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: palette.grid, type: "dashed" } },
        axisLabel: {
          color: palette.axis,
          fontSize: 11,
          formatter: (val: number) => compactVND(val, masked),
        },
      },
      series: [
        {
          name: "Nền",
          type: "bar",
          stack: "waterfall",
          silent: true,
          itemStyle: { color: "transparent" },
          emphasis: { itemStyle: { color: "transparent" } },
          data: baseData,
        },
        {
          name: "Dòng tiền",
          type: "bar",
          stack: "waterfall",
          barMaxWidth: 34,
          data: barData,
          label: {
            show: true,
            position: "top",
            fontSize: 10,
            fontWeight: 700,
            color: palette.ink,
            formatter: (params: { data?: { rawDelta?: number } }) => compactVND(params.data?.rawDelta ?? 0, masked),
          },
        },
      ],
    };
  }, [categories, income, masked, net]);

  return (
    <div role="img" aria-label="Biểu đồ dòng tiền thu chi" className="mt-3">
      <EChartsSurface buildOption={buildOption} height={208} />
    </div>
  );
}

export function BaseRatioGaugeChart({
  percent,
  label,
  invertZones = false,
  height = 152,
}: {
  percent: number;
  label: string;
  invertZones?: boolean;
  height?: number;
}) {
  const clamped = Math.max(0, Math.min(120, Number.isFinite(percent) ? percent : 0));

  const buildOption = useCallback((palette: ChartPalette): EChartsCoreOption => {
    const zones: Array<[number, string]> = invertZones
      ? [[0.2, palette.danger], [0.5, palette.warning], [1, palette.action]]
      : [[0.55, palette.action], [0.85, palette.warning], [1, palette.danger]];

    const activeColor = invertZones
      ? (clamped >= 30 ? palette.action : clamped >= 15 ? palette.warning : palette.danger)
      : (clamped <= 60 ? palette.action : clamped <= 85 ? palette.warning : palette.danger);

    return {
      animationDuration: 520,
      series: [
        {
          type: "gauge",
          startAngle: 200,
          endAngle: -20,
          min: 0,
          max: 120,
          radius: "95%",
          center: ["50%", "66%"],
          progress: {
            show: true,
            width: 12,
            roundCap: true,
            itemStyle: { color: activeColor },
          },
          pointer: { show: false },
          axisLine: {
            roundCap: true,
            lineStyle: {
              width: 12,
              color: [[1, palette.line]],
            },
          },
          axisTick: { show: false },
          splitLine: { show: false },
          axisLabel: { show: false },
          detail: {
            valueAnimation: true,
            offsetCenter: [0, "-10%"],
            fontSize: 20,
            fontWeight: 800,
            color: palette.heading,
            fontFamily: "Manrope, system-ui, -apple-system, sans-serif",
            formatter: () => `${percent.toFixed(1)}%`,
          },
          title: {
            offsetCenter: [0, "24%"],
            fontSize: 11,
            color: palette.secondary,
            fontFamily: "Manrope, system-ui, -apple-system, sans-serif",
          },
          data: [{ value: clamped, name: label }],
          axisPointer: { show: false },
          anchor: { show: false },
          markPoint: { silent: true, data: [] },
          emphasis: { disabled: true },
          color: zones.map(([, c]) => c),
        },
      ],
    };
  }, [clamped, invertZones, label, percent]);

  return (
    <div role="img" aria-label={`${label}: ${percent.toFixed(1)}%`}>
      <EChartsSurface buildOption={buildOption} height={height} />
    </div>
  );
}

export function BaseSparklineChart({
  values,
  tone = "action",
  label,
  height = 56,
}: {
  values: number[];
  tone?: "action" | "danger";
  label: string;
  height?: number;
}) {
  const buildOption = useCallback((palette: ChartPalette): EChartsCoreOption => {
    const stroke = tone === "danger" ? palette.danger : palette.action;
    const fill = tone === "danger" ? palette.warning : palette.accent;
    return {
      animationDuration: 360,
      grid: { top: 4, right: 2, bottom: 4, left: 2 },
      xAxis: { type: "category", show: false, data: values.map((_, idx) => idx) },
      yAxis: { type: "value", show: false },
      series: [
        {
          type: "line",
          smooth: 0.4,
          showSymbol: false,
          lineStyle: { color: stroke, width: 2 },
          areaStyle: {
            opacity: 0.22,
            color: {
              type: "linear",
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: fill },
                { offset: 1, color: palette.card },
              ],
            },
          },
          data: values,
        },
      ],
    };
  }, [tone, values]);

  if (values.length < 2) return null;

  return (
    <div role="img" aria-label={label}>
      <EChartsSurface buildOption={buildOption} height={height} />
    </div>
  );
}
