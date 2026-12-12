import NumberFlow from "@number-flow/react";
import { formatVND } from "../utils/format";

const SIZES = {
  xs: "text-xs",
  sm: "text-sm",
  base: "text-base",
  lg: "text-lg",
  xl: "text-xl",
  "2xl": "text-2xl",
  "3xl": "text-3xl",
} as const;

const WEIGHTS = {
  medium: "font-medium",
  semibold: "font-semibold",
  bold: "font-bold",
  extrabold: "font-extrabold",
} as const;

const TONES = {
  ink: "text-ink",
  heading: "text-heading",
  secondary: "text-secondary",
  action: "text-action",
  danger: "text-danger",
} as const;

export function AnimatedAmount({
  amount,
  masked,
  suffix = " đ",
  signed = false,
  size = "sm",
  weight = "bold",
  tone = "ink",
  className = "",
}: {
  amount: number;
  masked: boolean;
  suffix?: string;
  signed?: boolean;
  size?: keyof typeof SIZES;
  weight?: keyof typeof WEIGHTS;
  tone?: keyof typeof TONES;
  className?: string;
}) {
  const classes = `money inline-flex items-baseline ${SIZES[size]} ${WEIGHTS[weight]} ${TONES[tone]} ${className}`;
  if (masked) {
    return <span className={classes}>••••••</span>;
  }

  const safeValue = Number.isFinite(amount) ? Math.round(amount) : 0;
  const canonical = signed && safeValue > 0
    ? `+${formatVND(safeValue)}`
    : suffix === " đ"
      ? formatVND(safeValue)
      : `${safeValue.toLocaleString("vi-VN")}${suffix}`;

  return (
    <span className={classes}>
      <span className="sr-only">{canonical}</span>
      <span aria-hidden>
        <NumberFlow
          value={safeValue}
          locales="vi-VN"
          format={signed ? { signDisplay: "exceptZero" } : undefined}
          suffix={suffix}
          willChange
        />
      </span>
    </span>
  );
}
