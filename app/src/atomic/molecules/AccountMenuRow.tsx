import type { LucideIcon } from "lucide-react";
import { ChevronRight } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { BaseButton } from "../atoms/BaseButton";
import { IconBadge } from "../atoms/IconBadge";

type AccountMenuRowProps = {
  icon: LucideIcon;
  label: string;
} & (
  | { to: "/account/wallets" | "/account/groups" | "/account/feedback" | "/account/budgets" | "/account/recurring" | "/account/obligations" | "/account/travel" | "/account/portfolio" | "/account/credit" | "/account/notifications" | "/account/bank-imports" | "/account/api-keys" | "/account/settings" | "/reports" | "/assistant"; onClick?: never }
  | { to?: never; onClick: () => void }
);

export function AccountMenuRow({ to, onClick, icon, label }: AccountMenuRowProps) {
  const inner = <><span className="flex items-center gap-3"><IconBadge icon={icon} size="sm" /><span className="text-sm font-semibold text-ink">{label}</span></span><ChevronRight size={17} className="text-secondary" /></>;
  if (to) return <Link to={to} className="flex min-h-12 w-full items-center justify-between px-4 py-3.5 text-left transition hover:bg-row">{inner}</Link>;
  return <BaseButton variant="row" size="row" className="justify-between px-4 py-3.5" onClick={onClick}>{inner}</BaseButton>;
}
