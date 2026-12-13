import { ChevronLeft, ChevronRight } from "lucide-react";
import { BaseButton } from "../atoms/BaseButton";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { shiftMonthKey } from "../../services/monthJarLogic";
import { reportMonthLabel } from "../../services/reportPeriod";

export function ReportPeriodPicker({ month, currentMonth, onChange }: {
  month: string;
  currentMonth: string;
  onChange: (month: string) => void;
}) {
  const canMoveForward = month < currentMonth;
  return (
    <SurfaceCard radius="reference" padding="sm">
      <div role="group" aria-label="Chọn kỳ báo cáo" className="flex items-center justify-between gap-3">
        <BaseButton variant="chip" size="sm" aria-label="Tháng trước" onClick={() => onChange(shiftMonthKey(month, -1))}>
          <ChevronLeft size={18} aria-hidden="true" />
        </BaseButton>
        <div className="min-w-0 text-center" aria-live="polite">
          <Text size="xs" tone="secondary">Kỳ báo cáo</Text>
          <Text size="sm" weight="bold">{reportMonthLabel(month)}</Text>
        </div>
        <BaseButton variant="chip" size="sm" aria-label="Tháng sau" disabled={!canMoveForward} onClick={() => onChange(shiftMonthKey(month, 1))}>
          <ChevronRight size={18} aria-hidden="true" />
        </BaseButton>
      </div>
    </SurfaceCard>
  );
}
