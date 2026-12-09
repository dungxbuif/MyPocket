import type { ReactNode } from "react";
import { SurfaceCard } from "./SurfaceCard";
import { Text } from "./Text";

export function StatusMessage({ children, tone = "muted", variant = "card" }: { children: ReactNode; tone?: "muted" | "danger" | "success"; variant?: "card" | "plain" }) {
  const role = tone === "danger" ? "alert" : "status";
  const textTone = tone === "danger" ? "danger" : tone === "success" ? "action" : "secondary";
  if (variant === "plain") return <Text role={role} tone={textTone}>{children}</Text>;
  return <SurfaceCard padding="md" tone={tone === "danger" ? "danger" : "default"} role={role}><Text tone={textTone}>{children}</Text></SurfaceCard>;
}
