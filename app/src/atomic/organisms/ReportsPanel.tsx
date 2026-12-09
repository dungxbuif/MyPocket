import { useEffect, useRef, useState } from "react";
import { BaseBarChart, BaseDonutChart, BaseTrendChart } from "../molecules/BaseCharts";
import { SurfaceCard } from "../atoms/SurfaceCard";
import { Text } from "../atoms/Text";
import { SectionTitle } from "../atoms/SectionTitle";
import { BaseButton } from "../atoms/BaseButton";
import { StatusMessage } from "../atoms/StatusMessage";
import { useAccountTimezone } from "../../services/AccountTimezoneContext";
import { accountMonthKey } from "../../services/accountTime";
import { formatVND } from "../utils/format";
import { fetchMoneyInsider, type InsiderSummary } from "../../services/insider";
import { fetchMonthlyReport, type MonthlyReport } from "../../services/monthlyReports";
import { fetchWallets, type Wallet } from "../../services/wallets";
import { WalletScopeSelector } from "../molecules/WalletScopeSelector";
import { ReportPeriodPicker } from "../molecules/ReportPeriodPicker";
import { reportMonthLabel, resolveReportMonth } from "../../services/reportPeriod";

type ReportScope = { ownerID: string; month: string; walletID: string };
type ReportSnapshot = { scope: ReportScope; report: MonthlyReport; insider: InsiderSummary | null; wallets: Wallet[] };
type LoadState = { scopeKey: string; state: "loading" | "ready" | "error" };

function scopeKeyOf(scope: ReportScope) {
  return `${scope.ownerID}\u0000${scope.month}\u0000${scope.walletID}`;
}

export function ReportsPanel({ ownerID, masked, requestedMonth, onMonthChange }: {
  ownerID: string;
  masked: boolean;
  requestedMonth?: string;
  onMonthChange?: (month: string) => void;
}) {
  const timezone = useAccountTimezone();
  const currentMonth = accountMonthKey(new Date(), timezone);
  // Direct mounts (the owner-switch harness) stay uncontrolled; the Reports
  // route passes the URL month and owns navigation. Both resolve invalid or
  // future values to the account-local current month.
  const [fallbackMonth, setFallbackMonth] = useState<string | null>(null);
  const month = resolveReportMonth(onMonthChange ? requestedMonth : fallbackMonth ?? undefined, currentMonth);
  const [snapshot, setSnapshot] = useState<ReportSnapshot | null>(null);
  // The selected wallet belongs to one authenticated owner. Keeping the owner
  // beside it means a prop-only owner switch reads an empty scope immediately,
  // before any effect can reset state or issue B's first request.
  const [walletScope, setWalletScope] = useState<{ ownerID: string; walletID: string }>({ ownerID, walletID: "" });
  const [loadState, setLoadState] = useState<LoadState>({ scopeKey: "", state: "loading" });
  const [retry, setRetry] = useState(0);
  const generationRef = useRef(0);
  const walletID = walletScope.ownerID === ownerID ? walletScope.walletID : "";
  const scope: ReportScope = { ownerID, month, walletID };
  const scopeKey = scopeKeyOf(scope);
  // Render only data that was loaded for this exact owner/month/wallet scope.
  // A prop-only owner switch therefore paints the loading state on its first
  // commit instead of the previous owner's report, Insider or wallet rows.
  const scoped = snapshot && scopeKeyOf(snapshot.scope) === scopeKey ? snapshot : null;
  const status = loadState.scopeKey === scopeKey ? loadState.state : "loading";
  const selectMonth = (next: string) => {
    if (next > currentMonth) return;
    if (onMonthChange) onMonthChange(next);
    else setFallbackMonth(next);
  };

  useEffect(() => {
    setWalletScope(current => current.ownerID === ownerID ? current : { ownerID, walletID: "" });
    setSnapshot(current => current && current.scope.ownerID === ownerID ? current : null);
  }, [ownerID]);

  useEffect(() => {
    const generation = ++generationRef.current;
    const requestScope: ReportScope = { ownerID, month, walletID };
    const requestKey = scopeKeyOf(requestScope);
    let cancelled = false;
    setLoadState({ scopeKey: requestKey, state: "loading" });
    Promise.allSettled([fetchMonthlyReport(month, { granularity: "day", walletID: walletID || undefined }), fetchMoneyInsider(month, { walletID: walletID || undefined }), fetchWallets()]).then(([reportResult, insiderResult, walletsResult]) => {
      if (cancelled || generationRef.current !== generation) return;
      const next = reportResult.status === "fulfilled" ? reportResult.value : null;
      if (!next) {
        // A failed scope never paints another scope's snapshot around the
        // error banner; the gate above already hides it, and this drops it.
        setSnapshot(current => current && scopeKeyOf(current.scope) === requestKey ? current : null);
        setLoadState({ scopeKey: requestKey, state: "error" });
        return;
      }
      setSnapshot({
        scope: requestScope,
        report: next,
        insider: insiderResult.status === "fulfilled" ? insiderResult.value : null,
        wallets: walletsResult.status === "fulfilled" ? walletsResult.value : [],
      });
      setLoadState({ scopeKey: requestKey, state: "ready" });
    });
    return () => { cancelled = true; };
  }, [ownerID, month, retry, walletID]);

  let content;
  if (status === "loading") content = <StatusMessage>Đang tải báo cáo tháng...</StatusMessage>;
  else if (status === "error" || !scoped || !scoped.report) content = <div className="space-y-2"><StatusMessage tone="danger">Không thể tải báo cáo từ dữ liệu thật.</StatusMessage><BaseButton variant="ghost" onClick={() => setRetry(value => value + 1)}>Thử lại</BaseButton></div>;
  else {
  const { report, insider, wallets } = scoped;
  const max = Math.max(report.totals.income, report.totals.expense, 1);
  const bars = [Math.round(report.totals.income / max * 100), Math.round(report.totals.expense / max * 100)];
  const trend = report.series.map(point => ({ day: point.from.slice(0, 10) || point.label, income: point.income, expense: point.expense }));
  content = <>
    <WalletScopeSelector wallets={wallets} selectedID={walletID || null} onSelect={id => setWalletScope({ ownerID, walletID: id ?? "" })} />
    <SurfaceCard padding="md">
      <SectionTitle title="Tổng quan báo cáo" action={reportMonthLabel(month)} />
      <BaseBarChart values={bars} dangerFrom={1} label="Thu và chi trong tháng" />
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        <Metric label="Chi tiêu" amount={report.totals.expense} tone="danger" masked={masked} />
        <Metric label="Thu nhập" amount={report.totals.income} tone="action" masked={masked} />
        <Metric label="Chênh lệch" amount={report.totals.net} tone="ink" masked={masked} />
      </div>
    </SurfaceCard>
    <SurfaceCard padding="md">
      <SectionTitle title="Xu hướng chi tiêu" action={reportMonthLabel(month)} />
      <BaseTrendChart points={trend} />
    </SurfaceCard>
    <SurfaceCard padding="md">
      <SectionTitle title="Theo nhóm" />
      {report.categories.length === 0 ? <StatusMessage variant="plain">Chưa có giao dịch được tính vào báo cáo.</StatusMessage> : <div className="mt-3 space-y-3">{report.categories.map(category => <div key={`${category.bucket}:${category.category_id ?? category.name}`} className="flex items-center justify-between gap-3"><div className="min-w-0"><Text>{category.name}</Text><Text size="xs" tone="secondary">Chi · {category.transaction_count} giao dịch</Text></div><Text numeric weight="semibold" tone="danger">{masked ? "••••••" : formatVND(category.amount)}</Text></div>)}</div>}
    </SurfaceCard>
    <SurfaceCard padding="md">
      <SectionTitle title="Hoạt động trong tháng" />
      <Text size="sm" tone="secondary">{report.totals.transaction_count} giao dịch được tính vào báo cáo. Chuyển ví và điều chỉnh số dư không làm tăng thu/chi.</Text>
      <Text size="xs" tone="secondary" className="mt-3">Số liệu được tính lại từ ledger theo múi giờ tài khoản; giao dịch chuyển ví và điều chỉnh số dư luôn bị loại khỏi tổng.</Text>
    </SurfaceCard>
    {insider ? <InsiderCard value={insider} masked={masked} /> : null}
  </>;
  }
  return <>
    <ReportPeriodPicker month={month} currentMonth={currentMonth} onChange={selectMonth} />
    {content}
  </>;
}

function InsiderCard({ value, masked }: { value: InsiderSummary; masked: boolean }) {
  const change = value.expense_change_bps == null ? "chưa có kỳ gốc" : `${value.expense_change_bps >= 0 ? "+" : ""}${(value.expense_change_bps / 100).toFixed(1)}%`;
  const ratio = value.spending_income_ratio_bps == null ? "Chưa có thu nhập để tính tỷ lệ" : `Chi/thu ${(value.spending_income_ratio_bps / 100).toFixed(1)}%`;
  const changePercentage = value.expense_change_bps == null ? null : value.expense_change_bps / 100;
  const changeColor = value.expense_change_bps == null ? "var(--color-line)" : value.expense_change_bps > 0 ? "var(--color-danger)" : value.expense_change_bps < 0 ? "var(--color-action)" : "var(--color-secondary)";
  return <SurfaceCard padding="md"><SectionTitle title="Money Insider" action={value.estimated ? "Ước tính" : "Từ ledger thật"} /><Text size="sm" tone="secondary" className="mt-2">{value.expense_delta > 0 ? `Chi tiêu tăng ${change} so với kỳ trước.` : value.expense_delta < 0 ? `Chi tiêu giảm ${change.replace("+", "")} so với kỳ trước.` : "Chi tiêu không đổi so với kỳ trước."} Trung bình {masked ? "••••••" : formatVND(value.average_daily_expense)}/ngày trong {value.days_considered} ngày.</Text><div className="mt-3 flex items-start justify-between gap-4"><div className="min-w-0 flex-1"><Text size="xs" tone="secondary">So với kỳ trước</Text><Text size="sm" tone="secondary" className="mt-1">{ratio}</Text></div>{changePercentage == null ? null : <BaseDonutChart shares={[{ name: "So với kỳ trước", value: Math.min(100, Math.abs(changePercentage)), color: changeColor }]} center={`${changePercentage.toFixed(1)}%`} />}</div><div className="mt-3 space-y-2"><Text weight="semibold" size="sm">Top danh mục</Text>{value.top_categories.length === 0 ? <Text size="sm" tone="secondary">Chưa có khoản chi.</Text> : value.top_categories.map(category => <div key={`${category.category_id ?? "none"}:${category.name}`} className="flex items-center justify-between gap-3"><Text size="sm">{category.name}</Text><Text numeric size="sm" weight="semibold">{masked ? "••••••" : formatVND(category.amount)}</Text></div>)}</div><div className="mt-3 space-y-2"><Text weight="semibold" size="sm">Top khoản chi</Text>{value.top_expenses.length === 0 ? <Text size="sm" tone="secondary">Chưa có khoản chi.</Text> : value.top_expenses.map(row => <div key={row.id} className="flex items-center justify-between gap-3"><div className="min-w-0"><Text size="sm" className="truncate">{row.category_name || "Khoản chi"}</Text><Text size="xs" tone="secondary" className="truncate">{row.wallet_name || "Ví"}</Text></div><Text numeric size="sm" weight="semibold">{masked ? "••••••" : formatVND(row.amount)}</Text></div>)}</div></SurfaceCard>;
}

function Metric({ label, amount, tone, masked }: { label: string; amount: number; tone: "danger" | "action" | "ink"; masked: boolean }) {
  return <SurfaceCard padding="sm" tone="muted" elevation="flat"><Text size="xs" tone="secondary">{label}</Text><Text numeric size="sm" weight="bold" tone={tone} className="mt-1">{masked ? "••••••" : formatVND(amount)}</Text></SurfaceCard>;
}
