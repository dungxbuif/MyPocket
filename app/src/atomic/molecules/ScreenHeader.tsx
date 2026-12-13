import type { ReactNode } from "react";
import { Text } from "../atoms/Text";

export function ScreenHeader({ title, subtitle, leading, action }: { title?: string; subtitle?: string; leading?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      {leading ? (
        <div className="min-w-0 flex-1">{leading}</div>
      ) : (
        <div className="min-w-0">
          {title ? <Text as="h1" size="xl" weight="bold">{title}</Text> : null}
          {subtitle ? <Text size="xs" tone="secondary">{subtitle}</Text> : null}
        </div>
      )}
      {action ? <div className="flex shrink-0 items-center gap-1">{action}</div> : null}
    </div>
  );
}
