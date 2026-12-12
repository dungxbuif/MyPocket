import { useState } from "react";
import { BarChart3, Info, ListRestart, type LucideIcon } from "lucide-react";

import { BaseBarChart, BaseRatioGaugeChart, BaseSparklineChart } from "./BaseCharts";
import { AnimatedAmount } from "../atoms/AnimatedAmount";
import { BaseButton } from "../atoms/BaseButton";
import { SectionTitle } from "../atoms/SectionTitle";
import { SegmentedControl } from "../atoms/SegmentedControl";
import { StatusBadge } from "../atoms/StatusBadge";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import type { InsiderSummary } from "../../services/insider";
import type { MonthSummary } from "../../services/months";

export function OverviewMoneyInsiderCard({ value, masked, onOpen }: { value: InsiderSummary; masked: boolean; onOpen: () => void }) {
  const topCategory = value.top_categories[0];
  const change = value.expense_change_bps == null ? "Chưa có kỳ gốc" : `${value.expense_change_bps >= 0 ? "+" : ""}${(value.expense_change_bps / 100).toFixed(1)}%`;
  const ratioPercent = value.spending_income_ratio_bps == null ? null : value.spending_income_ratio_bps / 100;

  return (
    <SurfaceCard radius="reference" padding="lg" className="overflow-hidden">
      <SectionTitle title="Money Insider" action="↻" onAction={onOpen} />
      <div className="mt-4 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Text size="lg" weight="bold" tone="heading" className="truncate">{topCategory?.name ?? "Chi tiêu"}</Text>
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-line text-secondary" aria-label="Thông tin phân tích"><Info size={15} /></span>
        </div>
        {value.expense_change_bps != null ? (
          <StatusBadge
            tone={value.expense_change_bps > 0 ? "danger" : "success"}
            label={change}
          />
        ) : null}
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 border-b border-line pb-4 sm:grid-cols-[1fr_auto] sm:items-center">
        <div>
          <Text size="sm" tone="secondary">Tổng đã chi</Text>
          <div className="mt-1">
            <AnimatedAmount
              amount={topCategory?.amount ?? value.expense}
              masked={masked}
              size="2xl"
              weight="extrabold"
              tone="danger"
            />
          </div>
          <Text size="xs" tone="secondary" className="mt-1">{change} so với kỳ trước</Text>
        </div>
        {ratioPercent != null ? (
          <div className="w-36 justify-self-end">
            <BaseRatioGaugeChart percent={ratioPercent} label="Chi / Thu" height={116} />
          </div>
        ) : null}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-4">
        <div>
          <Text size="sm" weight="bold" tone="heading">Tháng này</Text>
          <Text size="sm" tone="secondary" className="mt-1">Trung bình</Text>
          <div className="mt-1">
            <AnimatedAmount
              amount={value.average_daily_expense}
              masked={masked}
              suffix=" đ/ngày"
              size="lg"
              weight="extrabold"
              tone="heading"
            />
          </div>
        </div>
        <div className="flex items-end justify-end">
          <Text size="sm" tone="secondary" className="text-right">
            {ratioPercent == null ? "Chưa có thu nhập để tính tỷ lệ" : `Chi/thu ${ratioPercent.toFixed(1)}%`}
          </Text>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-2 gap-3">
        <BaseButton variant="secondary" size="md" onClick={onOpen}>Xem chi tiết</BaseButton>
        <BaseButton variant="primary" size="md" onClick={onOpen}>Mở báo cáo</BaseButton>
      </div>
    </SurfaceCard>
  );
}

export function OverviewReportCard({
  summary,
  week,
  sparkline = [],
  masked,
  onOpen,
}: {
  summary: MonthSummary;
  week: { income: number; expense: number };
  sparkline?: number[];
  masked: boolean;
  onOpen: () => void;
}) {
  const [period, setPeriod] = useState<"week" | "month">("month");
  const values = period === "month" ? { income: summary.income, expense: summary.expense } : week;
  const max = Math.max(values.income, values.expense, 1);
  const netRate = values.income > 0 ? ((values.income - values.expense) / values.income) * 100 : null;

  return (
    <SurfaceCard radius="reference" padding="lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle title="Báo cáo tháng này" action="Xem báo cáo" onAction={onOpen} />
        {netRate != null ? (
          <StatusBadge
            tone={netRate >= 20 ? "success" : netRate >= 0 ? "muted" : "danger"}
            label={netRate >= 0 ? `Dư ${netRate.toFixed(0)}%` : `Vượt ${Math.abs(netRate).toFixed(0)}%`}
          />
        ) : null}
      </div>
      <div className="mt-4">
        <SegmentedControl
          value={period}
          options={[{ value: "week", label: "Tuần" }, { value: "month", label: "Tháng" }]}
          onChange={setPeriod}
        />
      </div>
      <BaseBarChart
        values={[Math.round(values.income / max * 100), Math.round(values.expense / max * 100)]}
        amounts={[values.income, values.expense]}
        labels={["Thu", "Chi"]}
        dangerFrom={1}
        label="Thu và chi"
        masked={masked}
        height={152}
      />
      {sparkline.length >= 2 ? (
        <div className="mt-2">
          <Text size="xs" tone="secondary">Nhịp chi tiêu gần đây</Text>
          <BaseSparklineChart values={sparkline} tone="danger" label="Nhịp chi tiêu gần đây" height={52} />
        </div>
      ) : null}
      <div className="mt-3 grid grid-cols-2 gap-3">
        <ReportMetric icon={BarChart3} label="Thu" amount={values.income} masked={masked} tone="action" />
        <ReportMetric icon={ListRestart} label="Chi" amount={values.expense} masked={masked} tone="danger" />
      </div>
    </SurfaceCard>
  );
}

function ReportMetric({ icon: Icon, label, amount, masked, tone }: { icon: LucideIcon; label: string; amount: number; masked: boolean; tone: "action" | "danger" }) {
  return (
    <SurfaceCard padding="sm" tone="muted" elevation="flat" radius="md">
      <div className="flex items-center gap-2">
        <Icon size={15} className={tone === "action" ? "text-action" : "text-danger"} />
        <Text size="xs" tone="secondary">{label}</Text>
      </div>
      <div className="mt-1">
        <AnimatedAmount amount={amount} masked={masked} size="sm" weight="bold" tone={tone} />
      </div>
    </SurfaceCard>
  );
}
