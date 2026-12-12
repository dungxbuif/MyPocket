import { ChevronRight } from "lucide-react";
import { BaseButton } from "../atoms/BaseButton";
import { Progress } from "../atoms/Progress";
import { Text } from "../atoms/Text";
import { AnimatedAmount } from "../atoms/AnimatedAmount";

const CHART_SERIES_VARS = [
  "var(--color-chart-1)",
  "var(--color-chart-2)",
  "var(--color-chart-3)",
  "var(--color-chart-4)",
  "var(--color-chart-5)",
  "var(--color-chart-6)",
  "var(--color-chart-7)",
  "var(--color-chart-8)",
] as const;

export function ReportCategoryRow({
  name,
  amount,
  shareBps,
  transactionCount,
  colorIndex,
  masked,
  onSelect,
}: {
  name: string;
  amount: number;
  shareBps: number;
  transactionCount: number;
  colorIndex: number;
  masked: boolean;
  onSelect: () => void;
}) {
  const sharePercent = Math.max(0, Math.min(100, shareBps / 100));
  const color = CHART_SERIES_VARS[colorIndex % CHART_SERIES_VARS.length];
  return (
    <div className="space-y-1.5 border-b border-line pb-3 last:border-b-0 last:pb-0">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} />
          <div className="min-w-0 flex-1">
            <Text weight="semibold" className="truncate">{name}</Text>
            <Text size="xs" tone="secondary">
              Chi · {transactionCount} giao dịch · {sharePercent.toFixed(1)}%
            </Text>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <AnimatedAmount amount={amount} masked={masked} size="sm" weight="semibold" tone="danger" />
          <ChevronRight size={15} className="text-muted" aria-hidden />
        </div>
      </div>
      <div className="flex items-center gap-3">
        <div className="flex-1">
          <Progress value={sharePercent} label={`Tỷ trọng ${name}`} />
        </div>
        <BaseButton variant="ghost" size="sm" onClick={onSelect} aria-label={`Xem giao dịch nhóm ${name}`}>
          Xem giao dịch
        </BaseButton>
      </div>
    </div>
  );
}
